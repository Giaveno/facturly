import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";
import { chromium, expect } from "@playwright/test";

if (!process.env.TMPDIR) throw new Error("Se requiere TMPDIR del runtime propietario; no usar temp global.");
process.env.TEMP = process.env.TMPDIR;
process.env.TMP = process.env.TMPDIR;
const scratch = await mkdtemp(path.join(tmpdir(), "facturly-ready-workspace-"));
const root = fileURLToPath(new URL("../", import.meta.url));
const origin = "http://127.0.0.1:4191";
const invoice1 = "00000000-0000-4000-8000-000000000021";
const invoice2 = "00000000-0000-4000-8000-000000000022";
const batch = "00000000-0000-4000-8000-000000000010";
const writes = [];
const errors = [];
const blocked = [];
const nativeDialogs = [];
const screenshots = [];
const stored = new Map();
let holdPost = false;
let heldPost;
let holdGet = false;
let heldGet;
let failPost = false;
const server = await createServer({
  configFile: false, root, envDir: scratch, cacheDir: path.join(scratch, "cache"), publicDir: false, logLevel: "error",
  resolve: { alias: { "@": path.join(root, "src") } }, esbuild: { jsx: "automatic" }, define: { "process.env": "{}" },
  server: { host: "127.0.0.1", port: 4191, strictPort: true, fs: { deny: ["**/.env*", "**/*.{pem,key,crt}", "**/.git/**"] } },
  plugins: [{
    name: "isolated-ready-workspace", enforce: "pre",
    resolveId(id) {
      if (["next/link", "next/navigation", "next/image"].includes(id)) return `\0ready:${id}`;
      if (/(?:\/lib\/(?:db|auth|credentials)\/|\/auth$|\/adapters\/arca\/|\/api\/)/.test(id)) throw new Error(`Importación de servidor prohibida: ${id}`);
      return null;
    },
    load(id) {
      if (id === "\0ready:next/navigation") return 'export function useRouter(){ return {refresh(){},push(){},replace(){}} }';
      if (id === "\0ready:next/link") return 'import React from "react"; export default function Link({children,scroll,...props}){return React.createElement("a",props,children)}';
      if (id === "\0ready:next/image") return 'import React from "react"; export default function Image(props){return React.createElement("img",props)}';
      return null;
    },
    configureServer(vite) {
      vite.middlewares.use(async (request, response, next) => {
        if (request.url?.startsWith("/api/")) { response.statusCode = 403; response.end("API bloqueada"); return; }
        if (!request.headers.accept?.includes("text/html")) return next();
        response.setHeader("Content-Type", "text/html");
        response.end(await vite.transformIndexHtml("/", '<!doctype html><html lang="es"><head><meta name="viewport" content="width=device-width, initial-scale=1"><title>Facturas sintéticas aisladas</title></head><body><div id="root"></div><script type="module" src="/scripts/ready-workspace-fixture.tsx"></script></body></html>'));
      });
    },
  }],
});
let browser;
try {
  await server.listen();
  browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ serviceWorkers: "block" });
  const page = await context.newPage();
  page.setDefaultTimeout(10000);
  page.on("pageerror", error => errors.push(error.message));
  page.on("dialog", async dialog => { nativeDialogs.push(dialog.message()); await dialog.dismiss(); });
  await context.route("**/*", async route => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin !== origin) { blocked.push(request.url()); return route.abort(); }
    if (!url.pathname.startsWith("/api/")) return route.continue();
    if (url.pathname.endsWith("/image")) return route.fulfill({ contentType: "image/svg+xml", body: '<svg xmlns="http://www.w3.org/2000/svg" width="200" height="200"><text x="10" y="30">Ticket sintético</text></svg>' });
    assert.match(url.pathname, /^\/api\/(?:invoices|batches)\/[\da-f-]+\/emit$/);
    if (request.method() === "GET") {
      const json = { requests: stored.get(url.pathname) ?? [] };
      if (holdGet) { holdGet = false; heldGet = () => route.fulfill({ json }); return; }
      return route.fulfill({ json });
    }
    assert.equal(request.method(), "POST");
    const body = request.postDataJSON();
    assert.equal(body.confirmed, true);
    assert.equal(body.confirmedEnvironment, "homologacion");
    assert.match(body.requestId, /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i);
    writes.push({ path: url.pathname, body });
    const scope = `${url.pathname.includes("/batches/") ? "batch" : "invoice"}:${url.pathname.split("/")[3]}`;
    if (failPost) { failPost = false; return route.abort("failed"); }
    const ids = scope.startsWith("batch:") ? [invoice1, invoice2] : [scope.split(":")[1]];
    stored.set(url.pathname, [{ id: body.requestId, attempt: "00000000-0000-4000-8000-000000000099", scope, invoiceIds: ids, confirmedEnvironment: body.confirmedEnvironment, dispatchedAt: null, items: ids.map(invoiceId => ({ invoiceId, state: "queued", result: null })) }]);
    if (holdPost) { holdPost = false; heldPost = () => route.fulfill({ status: 202, json: { message: "Solicitud encolada" } }); return; }
    return route.fulfill({ status: 202, json: { message: "Solicitud encolada" } });
  });
  const single = page.getByRole("button", { name: "Emitir factura", exact: true });
  const wholeBatch = page.getByRole("button", { name: "Emitir lote", exact: true });
  const dialog = page.getByRole("alertdialog");
  const confirm = page.getByRole("button", { name: "Confirmar solicitud", exact: true });
  const cancel = page.getByRole("button", { name: "Cancelar", exact: true });
  async function shot(name) { const filename = path.join(scratch, `${name}.png`); await page.screenshot({ path: filename, fullPage: true }); screenshots.push(filename); }
  for (const width of [1440, 390]) {
    stored.clear();
    await page.setViewportSize({ width, height: 1000 });
    await page.goto(origin);
    await expect(page.getByRole("heading", { name: "Facturas listas para emitir" })).toBeVisible();
    await expect(page.getByRole("table").getByRole("row")).toHaveCount(3);
    await expect(page.locator(".receipt-viewer")).toHaveCount(0);
    await expect(page.getByRole("button", { name: /Editar datos|Confirmar revisión|Aprobar|Eliminar|Quitar fila/ })).toHaveCount(0);
    await expect(single).toHaveCount(1); await expect(wholeBatch).toHaveCount(1);
    await expect(page.getByRole("button", { name: "Actualizar emisión", exact: true })).toHaveCount(1);
    await expect(single).toBeEnabled();
    await expect(page.getByLabel("Factura seleccionada")).toContainText("2026-11-10");
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1), false);
    await shot(`ready-${width}`);
    const before = writes.length;
    await single.click(); await expect(dialog).toBeVisible(); await expect(cancel).toBeFocused();
    for (const text of ["PRUEBA sin validez fiscal", "Emisor sintético", "20123456786", "0003", "Destinatario sintético 1", "1.250,00"]) await expect(dialog).toContainText(text);
    await page.keyboard.press("Shift+Tab"); await expect(confirm).toBeFocused();
    await page.keyboard.press("Tab"); await expect(cancel).toBeFocused();
    await shot(`dialog-${width}`);
    await cancel.click(); await expect(dialog).toHaveCount(0); await expect(single).toBeFocused();
    assert.equal(writes.length, before);
    await single.click(); await page.keyboard.press("Escape"); await expect(dialog).toHaveCount(0); await expect(single).toBeFocused();
    assert.equal(writes.length, before);
    await wholeBatch.click(); await expect(dialog).toContainText("incluidos los que no están visibles");
    await expect(dialog).not.toContainText("2 comprobante(s)"); await expect(dialog).not.toContainText("3.750,00");
    await cancel.click(); assert.equal(writes.length, before);
    await single.click(); holdPost = true;
    await confirm.evaluate(element => { element.click(); element.click(); });
    await expect.poll(() => !!heldPost).toBe(true);
    assert.equal(writes.length, before + 1); assert.equal(writes.at(-1).path, `/api/invoices/${invoice1}/emit`);
    assert.deepEqual(Object.keys(writes.at(-1).body).sort(), ["confirmed", "confirmedEnvironment", "requestId", "retry"]);
    assert.equal(writes.at(-1).body.retry, false);
    await single.dispatchEvent("click"); assert.equal(writes.length, before + 1);
    await heldPost(); heldPost = null;
    await expect(page.getByText("Solicitud encolada.", { exact: false })).toBeVisible();
    await expect(page.getByText(/Comprobante .*En cola/)).toBeVisible();
    await wholeBatch.click(); await confirm.click();
    await expect.poll(() => writes.length).toBe(before + 2);
    assert.equal(writes.at(-1).path, `/api/batches/${batch}/emit`);
    await expect(page.getByLabel("Emisión del lote")).toContainText("En cola");
    console.log(`PASS ${width}: ready 2 visible / 30 filtered, read-only, one individual + batch + refresh; cancel+Escape=0 POST; focus trap+restore; doubleconfirm held POST=1; explicit batch=1`);
  }
  stored.clear();
  await page.goto(`${origin}/?environment=production`);
  await expect(single).toBeEnabled(); await single.click();
  await expect(dialog).toContainText("comprobantes fiscales reales en ARCA"); await expect(dialog).not.toContainText("sin validez fiscal");
  await cancel.click();
  const beforeUnknown = writes.length;
  await page.goto(`${origin}/?environment=unknown`);
  await expect(single).toBeDisabled(); await expect(page.getByText(/Entorno fiscal no disponible/)).toBeVisible();
  await single.dispatchEvent("click"); assert.equal(writes.length, beforeUnknown); await expect(dialog).toHaveCount(0);
  console.log("PASS production real-fiscal warning / unknown fail closed, zero POST");
  stored.clear();
  await page.goto(`${origin}/?mode=controls`); await expect(single).toBeEnabled();
  const beforeEnvironmentChange = writes.length;
  await single.click(); await expect(dialog).toContainText("PRUEBA sin validez fiscal");
  await page.getByRole("button", { name: "Cambiar entorno sintético", includeHidden: true }).dispatchEvent("click");
  await expect(dialog).toContainText("PRUEBA sin validez fiscal");
  await confirm.click();
  await expect(page.getByRole("status")).toContainText("El entorno fiscal cambió");
  assert.equal(writes.length, beforeEnvironmentChange);
  console.log("PASS changes in the rendered environment cannot relabel or submit an open confirmation");
  await page.goto(`${origin}/?mode=controls`); await expect(single).toBeEnabled();
  const initial = writes.length;
  failPost = true; await single.click(); await confirm.click();
  await expect(page.getByText(/No se pudo confirmar el resultado/)).toBeVisible();
  const original = writes.at(-1);
  await single.click(); await confirm.click();
  await expect.poll(() => writes.length).toBe(initial + 2);
  assert.deepEqual(writes.at(-1), original);
  await expect(page.getByRole("button", { name: "Reintentar solicitud original" })).toBeVisible();
  await page.getByRole("button", { name: "Cambiar factura sintética" }).click();
  await expect(single).toBeEnabled(); await single.click(); await expect(dialog).toContainText("Destinatario sintético 2");
  await page.getByRole("button", { name: "Cambiar factura sintética", includeHidden: true }).dispatchEvent("click");
  await expect(dialog).toHaveCount(0);
  const retry = page.getByRole("button", { name: "Reintentar solicitud original" });
  await expect(retry).toBeEnabled(); await retry.click();
  await expect(dialog).toContainText("Comprobante original");
  await expect(dialog).toContainText(invoice1);
  await expect(dialog).not.toContainText("Destinatario sintético");
  await expect(dialog).toContainText("00000000-0000-4000-8000-000000000099");
  await confirm.click(); await expect.poll(() => writes.length).toBe(initial + 3);
  assert.equal(writes.at(-1).path, original.path);
  assert.deepEqual(writes.at(-1).body, { confirmed: true, confirmedEnvironment: "homologacion", requestId: original.body.requestId, retry: true, attempt: "00000000-0000-4000-8000-000000000099" });
  console.log("PASS uncertain response retains UUID; scope-change closes dialog; retry identifies the original invoice/request/attempt without borrowing recipient data");
  stored.clear(); holdGet = true;
  await page.goto(`${origin}/?mode=controls`); await expect.poll(() => !!heldGet).toBe(true);
  await page.getByRole("button", { name: "Cambiar factura sintética" }).click(); await expect(single).toBeEnabled();
  const stale = page.waitForResponse(response => response.url().endsWith(`/invoices/${invoice1}/emit`));
  await heldGet(); heldGet = null; await (await stale).finished();
  await single.click(); await expect(dialog).toContainText("Destinatario sintético 2"); await cancel.click();
  assert.equal(await page.getByRole("button", { name: "Reintentar solicitud original" }).count(), 0);
  console.log("PASS stale GET for prior scope cannot replace current scope");
  const beforeTicket = writes.length;
  await page.goto(`${origin}/?mode=ticket`);
  await expect(page.getByRole("heading", { name: "Revisión de comprobantes" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Confirmar revisión", exact: true })).toBeEnabled();
  await expect(page.getByRole("button", { name: "Aprobar", exact: true })).toBeDisabled();
  await page.getByRole("button", { name: "Editar datos", exact: true }).click();
  await expect(page.getByLabel("Nombre o razón social", { exact: true })).toBeEditable();
  assert.equal(writes.length, beforeTicket);
  assert.deepEqual(errors, []); assert.deepEqual(blocked, []); assert.deepEqual(nativeDialogs, []);
  console.log("PASS manual ticket edit/review preserved; no automatic issuance, native dialogs=0, external requests=0, browser errors=0");
  console.log(JSON.stringify({ mockPosts: writes.length, writes, nativeDialogs: nativeDialogs.length, externalRequests: blocked.length, screenshots, runtimeScratch: scratch }, null, 2));
} catch (error) {
  console.error(error); console.error(JSON.stringify({ errors, blocked, nativeDialogs, writes, screenshots, runtimeScratch: scratch }, null, 2)); process.exitCode = 1;
} finally {
  await browser?.close(); await server.close();
  await rm(path.join(scratch, "cache"), { recursive: true, force: true });
}
