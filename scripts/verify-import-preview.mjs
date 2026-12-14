import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";
import { chromium, expect } from "@playwright/test";

const root = fileURLToPath(new URL("../", import.meta.url));
const scratch = await mkdtemp(path.join(tmpdir(), "facturly-import-preview-"));
const origin = "http://127.0.0.1:4187";
const bytes = "SYNTHETIC ORIGINAL XLSX BYTES - NEVER A REAL INVOICE";
const writes = [];
const errors = [];
const blocked = [];
const screenshots = [];
let held = null;
let holdNext = false;
let replay = false;
const base = { date: "2026-11-03", recipientMode: "consumer_final", recipientName: "", recipientCuit: "", description: "Servicio sintético", concept: "2", quantity: "", unitPrice: "12.34", total: "12.34", taxRate: "", serviceFrom: "2026-11-01", serviceTo: "2026-11-03", paymentDue: "2026-11-10" };
let compact = true;
let failNext = false;
const compactSource = [1250, 2500, 3750].map((amount, index) => ({ ...base, row: index + 3, externalReference: `synthetic-valid-${index + 3}`, unitPrice: `${amount}.00`, total: `${amount}.00` }));
const legacySource = [
  { ...base, row: 3, externalReference: "synthetic-3" },
  { ...base, row: 4, externalReference: "synthetic-existing", description: "Factura ya registrada" },
  { ...base, row: 5, externalReference: "synthetic-duplicate", total: "inválido" },
  { ...base, row: 6, externalReference: "synthetic-duplicate" },
  { ...base, row: 7, externalReference: "synthetic-conflict", description: "Factura en conflicto" },
];
function result(payload) {
  const source = compact ? compactSource : legacySource;
  const drafts = source.map(row => ({ ...row, ...payload.overrides.rows.find(edit => edit.row === row.row)?.fields }));
  const included = drafts.filter(row => !payload.selection.excludedRows.includes(row.row));
  const issues = included.flatMap(row => {
    const list = [];
    if (!/^\d+\.\d{2}$/.test(row.total)) list.push({ row: row.row, field: "total", header: "Total", message: "Total inválido", code: "INVALID_AMOUNT" });
    if (included.filter(other => other.externalReference === row.externalReference).length > 1) list.push({ row: row.row, header: "Referencia externa", message: "Referencia duplicada", code: "DUPLICATE_REFERENCE" });
    return list;
  });
  return { originalDrafts: source, drafts, originalRows: [], rows: included.filter(row => !issues.some(issue => issue.row === row.row)).map(row => ({ ...row, totalCentavos: Math.round(Number(row.total) * 100), disposition: replay || row.row === 4 ? "matched" : row.row === 7 ? "conflict" : "new" })), errors: issues, overrides: payload.overrides, selection: payload.selection, excludedCount: payload.selection.excludedRows.length, binding: JSON.stringify(payload) };
}
const server = await createServer({
  configFile: false, root, envDir: scratch, cacheDir: path.join(scratch, "cache"), publicDir: false, logLevel: "error",
  resolve: { alias: { "@": path.join(root, "src") } }, esbuild: { jsx: "automatic" }, define: { "process.env": "{}" },
  server: { host: "127.0.0.1", port: 4187, strictPort: true, fs: { deny: ["**/.env*", "**/*.{pem,key,crt}", "**/.git/**"] } },
  plugins: [{
    name: "isolated-import-preview", enforce: "pre",
    resolveId(id) {
      if (id === "next/link") return "\0import-preview:link";
      if (/(?:\/lib\/(?:db|auth|credentials)\/|\/auth$|\/adapters\/arca\/|\/api\/)/.test(id)) throw new Error(`Importación de servidor prohibida: ${id}`);
      return null;
    },
    load(id) { return id === "\0import-preview:link" ? 'import React from "react"; export default function Link({children,...props}) { return React.createElement("a",props,children); }' : null; },
    configureServer(vite) {
      vite.middlewares.use(async (request, response, next) => {
        if (request.url?.startsWith("/api/")) { response.statusCode = 403; response.end("API bloqueada"); return; }
        if (!request.headers.accept?.includes("text/html")) return next();
        response.setHeader("Content-Type", "text/html");
        response.end(await vite.transformIndexHtml("/", '<!doctype html><html lang="es"><head><meta name="viewport" content="width=device-width, initial-scale=1"><title>Importación sintética aislada</title></head><body><div id="root"></div><script type="module" src="/scripts/import-preview-fixture.tsx"></script></body></html>'));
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
  page.setDefaultTimeout(8000);
  page.on("pageerror", error => errors.push(error.message));
  await context.route("**/*", async route => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin !== origin) { blocked.push(request.url()); return route.abort(); }
    if (!url.pathname.startsWith("/api/")) return route.continue();
    assert.equal(request.method(), "POST");
    assert.ok(["/api/invoice-import/preview", "/api/invoice-import/confirm"].includes(url.pathname));
    const form = await new Response(request.postDataBuffer(), { headers: { "content-type": request.headers()["content-type"] } }).formData();
    const file = form.get("file");
    assert.equal(await file.text(), bytes);
    assert.equal(file.name, "synthetic.xlsx");
    const payload = { overrides: JSON.parse(form.get("overrides")), selection: JSON.parse(form.get("selection") ?? '{"version":1,"excludedRows":[]}') };
    writes.push({ path: url.pathname, payload, binding: form.get("binding"), confirmed: form.get("confirmed"), file: await file.text() });
    const json = result(payload);
    if (url.pathname.endsWith("/confirm")) {
      assert.equal(form.get("binding"), json.binding);
      assert.equal(form.get("confirmed"), "true");
      assert.equal(json.errors.length, 0);
      assert.ok(json.rows.length > 0);
      return route.fulfill({ json: { approvedCount: replay ? 0 : json.rows.filter(row => row.disposition === "new").length, repeated: replay, receipt: { matchedCount: json.rows.filter(row => row.disposition === "matched").length }, readyHref: "/review?batch=synthetic&status=ready" } });
    }
    if (failNext) { failNext = false; return route.fulfill({ status: 503, json: { error: "Validación no disponible." } }); }
    if (holdNext) { holdNext = false; held = () => route.fulfill({ json }); return; }
    return route.fulfill({ json });
  });
  const confirm = page.getByRole("button", { name: "Confirmar y aprobar", exact: true });
  const validate = page.getByRole("button", { name: "Reintentar validación", exact: true });
  const cell = (row, label) => page.getByRole("button", { name: `Editar ${label} de fila ${row}`, exact: true });
  const input = (row, label) => page.getByRole("textbox", { name: `${label} de fila ${row}`, exact: true });
  const trash = row => page.getByRole("button", { name: `Excluir fila ${row} de esta importación`, exact: true });
  async function upload() {
    await page.getByLabel("Archivo de facturas", { exact: true }).setInputFiles({ name: "synthetic.xlsx", mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", buffer: Buffer.from(bytes) });
    await page.getByRole("button", { name: "Vista previa", exact: true }).click();
    await expect(trash(3)).toBeVisible();
  }
  async function shot(name) { const filename = path.join(scratch, `${name}.png`); await page.screenshot({ path: filename, fullPage: true }); screenshots.push(filename); }
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 1000 });
    await page.goto(origin);
    await upload();
    await expect(confirm).toBeEnabled();
    await shot(`before-exclusion-${width}`);
    const before = writes.length;
    holdNext = true;
    await trash(4).click();
    await expect.poll(() => !!held).toBe(true);
    await expect(page.getByText("Validando cambios… La confirmación está deshabilitada.")).toBeVisible();
    await expect(page.getByRole("button", { name: "Procesando…", exact: true }).last()).toBeDisabled();
    await expect(trash(3)).toBeDisabled();
    await page.getByRole("button", { name: "Procesando…", exact: true }).last().dispatchEvent("click");
    await trash(3).dispatchEvent("click");
    assert.equal(writes.length, before + 1);
    await held(); held = null;
    await expect.poll(() => writes.length).toBe(before + 1);
    assert.deepEqual(writes.at(-1).payload.selection, { version: 1, excludedRows: [4] });
    await expect(confirm).toBeEnabled();
    await expect(page.getByLabel("Resumen de la vista previa")).toContainText("5.000,00");
    await shot(`after-exclusion-${width}`);
    await cell(3, "Descripción").click();
    await input(3, "Descripción").fill("Servicio editado");
    await shot(`compact-editing-${width}`);
    await input(3, "Descripción").press("Escape");
    await expect(confirm).toBeEnabled();
    failNext = true;
    await trash(5).click();
    await expect(page.getByText(/Validación no disponible/)).toBeVisible();
    await expect(confirm).toBeDisabled();
    const failedPayload = writes.at(-1).payload;
    await page.getByRole("button", { name: "Reintentar validación" }).click();
    await expect(confirm).toBeEnabled();
    assert.deepEqual(writes.at(-1).payload, failedPayload);
    const lastCount = writes.length;
    await trash(3).click();
    await expect(confirm).toBeDisabled();
    await expect(page.getByText("No hay filas incluidas. El archivo original se conserva.")).toBeVisible();
    assert.equal(writes.length, lastCount);
    console.log(`PASS automatic ${width}: excludedRows=[4], rows=3+5, total=5000, confirm enabled without manual validation`);
  }
  compact = false;
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 1000 });
    await page.goto(origin);
    await upload();
    await expect(confirm).toBeDisabled();
    await expect(cell(4, "Descripción")).toHaveCount(0);
    await expect(cell(7, "Descripción")).toHaveCount(0);
    await expect(page.getByText("Ya registrada", { exact: true })).toBeVisible();
    await page.getByText("Datos fiscales y destinatario", { exact: true }).first().click();
    await cell(3, "Descripción").click();
    await expect(input(3, "Descripción")).toBeFocused();
    await input(3, "Descripción").fill("Cancelar"); await input(3, "Descripción").press("Escape");
    await expect(cell(3, "Descripción")).toHaveText("Servicio sintético");
    await cell(3, "Descripción").focus(); await page.keyboard.press("Enter");
    await input(3, "Descripción").fill("Servicio corregido"); await shot(`editing-${width}`); await input(3, "Descripción").press("Enter");
    await expect(confirm).toBeDisabled();
    await cell(3, "Precio unitario (pesos)").click(); await input(3, "Precio unitario (pesos)").fill("24.68"); await input(3, "Precio unitario (pesos)").press("Tab");
    await cell(3, "Total (pesos)").click(); await input(3, "Total (pesos)").fill("24.68"); await input(3, "Total (pesos)").press("Enter");
    const unchangedCount = writes.length;
    await cell(3, "Cantidad").click(); await input(3, "Cantidad").fill(""); await input(3, "Cantidad").press("Enter");
    assert.equal(writes.length, unchangedCount);
    await cell(3, "Modo de destinatario").click();
    await expect(page.getByRole("option", { name: "Identificado", exact: true })).toBeVisible();
    await page.keyboard.press("Escape");
    await cell(3, "Modo de destinatario").click();
    await page.getByRole("option", { name: "Identificado", exact: true }).click();
    await expect(cell(3, "Modo de destinatario")).toBeEnabled();
    await cell(3, "Modo de destinatario").click();
    await page.getByRole("option", { name: "Consumidor final", exact: true }).click();
    await expect(cell(3, "Modo de destinatario")).toBeEnabled();
    await expect(cell(3, "Modo de destinatario")).toHaveText("Consumidor final");
    for (const label of ["Fecha fiscal", "Nombre del destinatario", "CUIT del destinatario", "Concepto", "Alícuota IVA", "Servicio desde", "Servicio hasta", "Vencimiento de pago"]) {
      await cell(3, label).click(); await page.keyboard.press("Escape");
    }
    await cell(5, "Total (pesos)").click(); await expect(input(5, "Total (pesos)")).toHaveValue("inválido"); await input(5, "Total (pesos)").fill("12.34"); await input(5, "Total (pesos)").press("Enter");
    await trash(5).click(); await expect(trash(5)).toHaveCount(0);
    await expect(page.getByRole("alert")).toHaveCount(0);
    await trash(7).click(); await trash(4).click();
    await expect(page.getByLabel("Resumen de la vista previa")).toContainText("2 incluidas · 3 excluidas");
    await expect(confirm).toBeEnabled();
    const expected = { overrides: { version: 1, rows: [{ row: 3, fields: { description: "Servicio corregido", unitPrice: "24.68", total: "24.68", recipientMode: "consumer_final" } }, { row: 5, fields: { total: "12.34" } }] }, selection: { version: 1, excludedRows: [4, 5, 7] } };
    assert.deepEqual(writes.at(-1).payload, expected);
    await expect(page.getByText("Total incluido validado: $ 37,02", { exact: true })).toBeVisible();
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1), false);
    await shot(`inline-${width}`);
    holdNext = true;
    await page.getByRole("button", { name: "Vista previa", exact: true }).click();
    await expect.poll(() => !!held).toBe(true);
    await expect(trash(3)).toBeDisabled(); await expect(cell(3, "Descripción")).toBeDisabled();
    await expect(page.getByRole("button", { name: "Procesando…", exact: true })).toHaveCount(2);
    for (const button of await page.getByRole("button", { name: "Procesando…", exact: true }).all()) await expect(button).toBeDisabled();
    const before = writes.length;
    await page.getByRole("button", { name: "Procesando…", exact: true }).first().dispatchEvent("click");
    assert.equal(writes.length, before);
    await held(); held = null; await expect(confirm).toBeEnabled();
    const confirmedBefore = writes.filter(write => write.path.endsWith("/confirm")).length;
    await confirm.evaluate(element => { element.dispatchEvent(new MouseEvent("click", { bubbles: true })); element.dispatchEvent(new MouseEvent("click", { bubbles: true })); });
    await expect(page.getByText(/Importación confirmada: 2 factura/)).toBeVisible();
    assert.equal(writes.filter(write => write.path.endsWith("/confirm")).length, confirmedBefore + 1);
    assert.deepEqual(writes.at(-1).payload, expected);
    assert.equal(writes.at(-1).binding, JSON.stringify(expected));
    assert.equal(writes.at(-1).confirmed, "true");
    console.log(`PASS ${width}: inline 13 fields, click/keyboard Enter/Escape/blur, immutable matches/conflicts with trash, invalid/duplicate exclusion, counts/totals, pending guard, original bytes, exact preview/confirm ${JSON.stringify(expected)}`);
  }
  await upload();
  holdNext = true;
  await trash(5).click();
  await expect.poll(() => !!held).toBe(true);
  await page.evaluate(originalBytes => {
    const element = document.getElementById("invoice-file");
    const transfer = new DataTransfer();
    transfer.items.add(new File([originalBytes], "synthetic.xlsx", { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }));
    element.files = transfer.files;
    element.dispatchEvent(new Event("change", { bubbles: true }));
  }, bytes);
  const staleResponse = page.waitForResponse(response => response.url().includes("/api/invoice-import/preview"));
  await held(); held = null;
  await (await staleResponse).finished();
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  await expect(page.getByRole("table")).toHaveCount(0); await expect(confirm).toHaveCount(0);
  console.log("PASS stale preview response after source reset cannot restore a binding or confirmation");
  await upload();
  for (const row of [3, 4, 5, 6, 7]) await trash(row).click();
  await expect(page.getByText("No hay filas incluidas. El archivo original se conserva.", { exact: true })).toBeVisible();
  await expect(confirm).toBeDisabled(); await expect(validate).toHaveCount(0);
  assert.deepEqual(writes.at(-1).payload.selection, { version: 1, excludedRows: [3, 4, 5, 6] });
  await shot("empty-390");
  await upload(); await trash(5).click(); await trash(7).click(); await expect(confirm).toBeEnabled();
  await cell(3, "Descripción").click(); await input(3, "Descripción").fill("Solo local"); await expect(confirm).toBeDisabled(); await input(3, "Descripción").press("Escape"); await expect(confirm).toBeEnabled();
  await page.getByLabel("Archivo de facturas", { exact: true }).setInputFiles({ name: "synthetic.xlsx", mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", buffer: Buffer.from(bytes) });
  await expect(confirm).toHaveCount(0);
  await page.getByRole("button", { name: "Vista previa", exact: true }).click(); await trash(5).click(); await trash(7).click();
  await expect(confirm).toBeEnabled();
  await page.getByRole("combobox").click(); await page.getByRole("option", { name: /Otra empresa sintética/ }).click();
  await expect(page.getByRole("table")).toHaveCount(0); await expect(confirm).toHaveCount(0);
  await page.getByRole("combobox").click(); await page.getByRole("option", { name: /^Empresa sintética/ }).click();
  replay = true; await page.getByRole("button", { name: "Vista previa", exact: true }).click();
  await expect(trash(3)).toBeVisible();
  assert.deepEqual(writes.at(-1).payload, { overrides: { version: 1, rows: [] }, selection: { version: 1, excludedRows: [] } });
  await trash(5).click(); await trash(7).click(); await expect(confirm).toBeEnabled();
  await confirm.click(); await expect(page.getByText(/Importación confirmada: 0 factura/)).toBeVisible();
  await expect(page.getByText(/Importación repetida: 0 nuevas aprobaciones/)).toBeVisible();
  await page.getByRole("combobox").click(); await page.getByRole("option", { name: /Otra empresa sintética/ }).click();
  await expect(confirm).toHaveCount(0);
  assert.equal(writes.filter(write => write.path.endsWith("/confirm")).length, 3);
  assert.deepEqual(blocked, []); assert.deepEqual(errors, []);
  console.log("PASS empty disables, file/client reset, cancelled local edits preserve validation, honest all-matched replay, zero DELETE/autoapprove/emission/external requests/browser errors");
  console.log(JSON.stringify({ screenshots, runtimeScratch: scratch, requests: writes.length }, null, 2));
} catch (error) {
  console.error(error); console.error(JSON.stringify({ screenshots, runtimeScratch: scratch, errors, blocked }, null, 2)); process.exitCode = 1;
} finally {
  await browser?.close(); await server.close();
  await rm(path.join(scratch, "cache"), { recursive: true, force: true });
}
