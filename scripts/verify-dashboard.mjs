import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";
import { chromium, expect } from "@playwright/test";

const root = fileURLToPath(new URL("../", import.meta.url));
const scratch = await mkdtemp(path.join(tmpdir(), "facturly-dashboard-vite-"));
const output = await mkdtemp(path.join(tmpdir(), "facturly-dashboard-screenshots-"));
const origin = "http://127.0.0.1:4183";
const clientId = "00000000-0000-4000-8000-000000000001";
const apiBase = `/api/clients/${clientId}/history-import/`;
const writes = [];
const blocked = [];
const errors = [];
const screenshots = [];
let previewMode = "ready";
let confirmMode = "ready";
let profileMode = "ready";
let refreshes = 0;
const preview = {
  fileHash: "b".repeat(64), counts: { new: 1, matched: 1, conflict: 0 },
  monthTotals: [{ month: "2026-11", currency: "PES", totalCentavos: 3000000, documentCount: 2 }],
  rows: [
    { status: "new", pointOfSale: 1, documentType: 11, documentNumber: 51, date: "2026-11-01", currency: "PES", totalCentavos: 2000000 },
    { status: "matched", pointOfSale: 2, documentType: 11, documentNumber: 1, date: "2026-11-03", currency: "PES", totalCentavos: 1000000 },
  ],
};
const report = {
  status: "found", condition: "monotributista", reason: "explicit_tax", cuit: "30710145764", environment: "production", source: "ws_sr_constancia_inscripcion", fingerprint: "a".repeat(64), checkedAt: "2026-11-03T14:00:00Z", authentication: "authenticated", dataResponse: "received",
  fiscalProfile: { monotributoCategory: { category: "A", description: "A Servicios sintéticos", id: 1, period: "202408" }, activities: [{ id: 620100, description: "Servicios sintéticos", period: "201904" }] },
};
const server = await createServer({
  configFile: false, root, envDir: scratch, cacheDir: path.join(scratch, "cache"), publicDir: false, logLevel: "error",
  resolve: { alias: { "@": path.join(root, "src") } }, esbuild: { jsx: "automatic" },
  define: { "process.env": "{}" },
  server: { host: "127.0.0.1", port: 4183, strictPort: true, fs: { deny: ["**/.env*", "**/*.{pem,key}", "**/.git/**"] } },
  plugins: [{
    name: "isolated-dashboard-only", enforce: "pre",
    resolveId(id) {
      if (id === "next/link" || id === "next/navigation") return `\0dashboard:${id}`;
      if (/(?:\/lib\/(?:db|auth|credentials)\/|\/auth$|\/adapters\/arca\/|\/api\/)/.test(id)) throw new Error(`Server import forbidden in browser fixture: ${id}`);
      return null;
    },
    load(id) {
      if (id === "\0dashboard:next/link") return 'import React from "react"; export default function Link({children, ...props}) { return React.createElement("a", props, children); }';
      if (id === "\0dashboard:next/navigation") return 'export function useRouter() { return {refresh() { window.dispatchEvent(new Event("dashboard-fixture-refresh")); }}; }';
      return null;
    },
    configureServer(vite) {
      vite.middlewares.use(async (request, response, next) => {
        if (request.url?.startsWith("/api/")) { response.statusCode = 403; response.end("API forbidden in fixture server"); return; }
        if (!request.headers.accept?.includes("text/html")) return next();
        const html = await vite.transformIndexHtml(request.url ?? "/", '<!doctype html><html lang="es"><head><meta name="viewport" content="width=device-width, initial-scale=1"><title>Dashboard sintético aislado</title></head><body><div id="root"></div><script type="module" src="/scripts/dashboard-visual-fixture.tsx"></script></body></html>');
        response.setHeader("Content-Type", "text/html"); response.end(html);
      });
    },
  }],
});
let browser;
const deadline = setTimeout(() => { console.error("FAIL bounded dashboard verification exceeded 180 seconds"); process.exitCode = 1; void browser?.close(); void server.close(); }, 180000);
try {
  await server.listen();
  try { browser = await chromium.launch({ headless: true }); }
  catch (error) { console.error(`UNAVAILABLE browser: ${error.message}`); process.exitCode = 2; }
  if (browser) {
    const context = await browser.newContext({ serviceWorkers: "block" });
    const page = await context.newPage();
    page.setDefaultTimeout(8000);
    await page.exposeFunction("dashboardFixtureRefresh", () => { refreshes++; });
    await page.addInitScript(() => { window.addEventListener("dashboard-fixture-refresh", () => { window.dashboardFixtureRefresh(); }); });
    page.on("pageerror", error => errors.push(error.message));
    await context.route("**/*", async route => {
      const request = route.request();
      const url = new URL(request.url());
      if (url.origin !== origin) { blocked.push(request.url()); return route.abort(); }
      if (!url.pathname.startsWith("/api/")) return route.continue();
      writes.push({ path: url.pathname, method: request.method(), body: request.postDataBuffer()?.toString("utf8") ?? "" });
      if (url.pathname === `${apiBase}preview`) {
        if (previewMode === "error") return route.fulfill({ status: 422, json: { code: "ISSUER_MISMATCH" } });
        return route.fulfill({ json: previewMode === "conflict" ? { ...preview, counts: { new: 0, matched: 1, conflict: 1 }, rows: preview.rows.map((row, index) => index === 0 ? { ...row, status: "conflict" } : row) } : preview });
      }
      if (url.pathname === `${apiBase}confirm`) return route.fulfill(confirmMode === "error" ? { status: 409, json: { code: "EVIDENCE_CONFLICT" } } : { json: { receiptId: "00000000-0000-4000-8000-000000000002", repeated: false, documentCount: 2, newCount: 1, matchedCount: 1 } });
      if (url.pathname === "/api/padron/lookup") return route.fulfill(profileMode === "error" ? { status: 503, json: { code: "UNAVAILABLE" } } : { json: report });
      return route.fulfill({ status: 403, json: { error: "Unexpected API forbidden" } });
    });
    async function shot(name) {
      const filename = path.join(output, `${name}.png`);
      await page.screenshot({ path: filename, fullPage: true }); screenshots.push(filename);
    }
    async function noOverflow() {
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1), false, `Overflow ${page.url()}`);
    }
    async function visit(route) {
      await page.goto(`${origin}${route}`); await expect(page.locator("h1")).toBeVisible();
    }
    const clientRoute = `/clients/${clientId}`;
    for (const width of [1440, 390]) {
      await page.setViewportSize({ width, height: 1000 });
      for (const scenario of ["populated", "empty", "setup"]) {
        await visit(`/dashboard?scenario=${scenario}`);
        if (scenario === "populated") {
          await expect(page.getByRole("link", { name: "Empresa sintética del dashboard" })).toHaveAttribute("href", clientRoute);
          await expect(page.getByRole("link", { name: "Importar historial XLSX" })).toHaveAttribute("href", `${clientRoute}#history-import`);
          await expect(page.getByText("PES 2.546.500,00", { exact: true })).toBeVisible();
          await expect(page.getByText("DOL -125,00", { exact: true }).first()).toBeVisible();
        } else if (scenario === "empty") await expect(page.getByText("No hay clientes registrados.", { exact: false })).toBeVisible();
        else await expect(page.getByRole("status")).toContainText("Esta pantalla no ejecuta migraciones.");
        await noOverflow(); await shot(`portfolio-${scenario}-${width}`);
      }
      for (const scenario of ["populated", "empty", "conflict"]) {
        await visit(`${clientRoute}?scenario=${scenario}`);
        if (scenario === "conflict") {
          await expect(page.getByRole("status").filter({ hasText: "Métricas no disponibles" })).toContainText("CONFLICTING_IDENTITY");
          await expect(page.getByRole("table")).toHaveCount(0);
        } else {
          const table = page.getByRole("table", { name: "Datos mensuales y cobertura (intervalos inclusivos)" });
          await expect(table.locator("tbody tr")).toHaveCount(12);
          if (scenario === "populated") {
            const emptyMonth = table.getByRole("row").filter({ hasText: "2026-10-01 a 2026-10-31" });
            await expect(emptyMonth).toContainText("PES 0,00"); await expect(emptyMonth).toContainText("Cobertura declarada del intervalo");
            await expect(page.getByRole("img", { name: /Totales mensuales DOL/ })).toBeVisible();
            await expect(page.getByText(/Locales: 1 · Importados: 9 · En ambas fuentes: 1/)).toBeVisible();
          } else {
            await expect(table).toContainText("Sin evidencia monetaria"); await expect(table).toContainText("Cobertura desconocida");
            await expect(page.getByText("Sin importaciones confirmadas.")).toBeVisible();
          }
        }
        await expect(page.getByText("Escalas oficiales no configuradas").first()).toBeVisible();
        await noOverflow(); await shot(`client-${scenario}-${width}`);
      }
    }
    assert.deepEqual(writes, [], "Mounting presentation/forms must not load profile, autosave or emit");
    console.log("PASS portfolio populated/empty/setup, client currencies/coverage/12-row table/conflict, desktop1440/mobile390 no page overflow; zero mount API requests");
    await visit(clientRoute);
    const file = page.getByLabel("Archivo XLSX", { exact: true });
    const from = page.getByLabel("Desde", { exact: true });
    const to = page.getByLabel("Hasta", { exact: true });
    const coverage = page.getByRole("checkbox");
    const previsualize = page.getByRole("button", { name: "1. Previsualizar sin guardar", exact: true });
    const confirm = page.getByRole("button", { name: "2. Confirmar importación", exact: true });
    async function upload(name = "synthetic.xlsx") { await file.setInputFiles({ name, mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", buffer: Buffer.from("SYNTHETIC BYTES ONLY - NOT A REAL WORKBOOK") }); }
    async function getPreview() { await previsualize.click(); await expect(page.getByRole("heading", { name: "Vista previa · Producción" })).toBeVisible(); }
    await expect(previsualize).toBeDisabled();
    await upload(); await from.fill("2026-11-01"); await to.fill("2026-11-03");
    await expect(previsualize).toBeDisabled(); await coverage.check(); await expect(previsualize).toBeEnabled();
    assert.equal(writes.length, 0);
    await getPreview(); assert.equal(writes.length, 1); await expect(confirm).toBeEnabled();
    await expect(page.getByRole("table", { name: "Identidades fiscales conciliadas, sin datos de receptores" })).toContainText("Coincidente");
    await noOverflow(); await shot("import-preview-390");
    for (const field of ["from", "to", "coverage", "file"]) {
      const before = writes.length;
      if (field === "from") await from.fill("2026-10-31");
      if (field === "to") await to.fill("2026-11-04");
      if (field === "coverage") await coverage.uncheck();
      if (field === "file") await upload("synthetic-replacement.xlsx");
      await expect(confirm).toHaveCount(0); assert.equal(writes.length, before, `${field} must invalidate without autosave`);
      if (field === "coverage") await coverage.check();
      await getPreview();
    }
    assert.equal(writes.filter(write => write.path.endsWith("/confirm")).length, 0);
    const lastPreview = writes.at(-1).body;
    for (const token of ['name="file"', 'filename="synthetic-replacement.xlsx"', 'name="from"', 'name="to"', 'name="coverageDeclared"', "SYNTHETIC BYTES ONLY"]) assert.ok(lastPreview.includes(token), token);
    assert.equal(lastPreview.includes('name="confirm"'), false);
    await confirm.click(); await expect(page.getByRole("status").filter({ hasText: "Importación confirmada" })).toBeVisible();
    await expect(confirm).toHaveCount(0); await expect.poll(() => refreshes).toBe(1);
    const confirmation = writes.find(write => write.path.endsWith("/confirm")).body;
    for (const token of ['name="confirm"', 'name="expectedFileHash"', preview.fileHash, "SYNTHETIC BYTES ONLY", 'filename="synthetic-replacement.xlsx"']) assert.ok(confirmation.includes(token), token);
    console.log("PASS synthetic multipart preview; explicit-only confirm with original bytes/hash; date/file/coverage invalidation, no autosave, router refresh");
    previewMode = "conflict"; await getPreview(); await expect(confirm).toBeDisabled();
    await expect(page.getByRole("alert")).toHaveText("Hay conflictos. No se puede confirmar ni sobrescribir evidencia.");
    await noOverflow(); await shot("import-conflict-390");
    previewMode = "error"; await previsualize.click(); await expect(page.getByRole("status").filter({ hasText: "ISSUER_MISMATCH" })).toBeVisible(); await expect(confirm).toHaveCount(0);
    await shot("import-error-390");
    previewMode = "ready"; confirmMode = "error"; await getPreview(); await confirm.click();
    await expect(page.getByRole("status").filter({ hasText: "EVIDENCE_CONFLICT" })).toBeVisible(); await expect(confirm).toHaveCount(0);
    assert.equal(refreshes, 1);
    const refresh = page.getByRole("button", { name: "Actualizar categoría y actividades", exact: true });
    assert.equal(writes.filter(write => write.path === "/api/padron/lookup").length, 0);
    await refresh.click(); await expect(page.getByRole("heading", { name: "Resultado de producción" })).toBeVisible();
    await expect(page.getByText(/Categoría actual de monotributo:/)).toContainText("A Servicios sintéticos");
    await expect(page.getByText(/620100 — Servicios sintéticos/)).toBeVisible();
    await expect(page.getByText(/Fuente: ws_sr_constancia_inscripcion/)).toBeVisible();
    await expect(page.getByText(/Fecha de consulta: 2026-11-03T14:00:00Z/)).toBeVisible();
    const profileWrites = writes.filter(write => write.path === "/api/padron/lookup");
    assert.equal(profileWrites.length, 1); assert.deepEqual(JSON.parse(profileWrites[0].body), { cuit: report.cuit, fingerprint: report.fingerprint });
    await noOverflow(); await shot("fiscal-profile-production-390");
    profileMode = "error"; await refresh.click();
    await expect(page.getByRole("status").filter({ hasText: "No se pudo actualizar el perfil fiscal" })).toBeVisible();
    await expect(page.getByRole("heading", { name: "Resultado de producción" })).toHaveCount(0);
    await expect(page.getByText("Categoría y actividades: no disponibles hasta una consulta satisfactoria.")).toBeVisible();
    await expect(previsualize).toBeEnabled();
    await shot("fiscal-profile-error-390");
    console.log("PASS conflict blocks confirm; preview422/confirm409 discard stale preview; explicit profile success provenance/failure clears category and permits import");
    assert.ok(writes.every(write => write.method === "POST" && [apiBase + "preview", apiBase + "confirm", "/api/padron/lookup"].includes(write.path)), "No emission or unexpected API requests");
    assert.deepEqual(blocked, []); assert.deepEqual(errors, []);
    console.log(`PASS zero external requests, zero emission requests, zero browser errors; ${writes.length} synthetic API requests`);
    console.log(JSON.stringify({ screenshots, scratchRemovedOnExit: scratch, checks: "passed" }, null, 2));
  }
} catch (error) {
  console.error(error); console.error(JSON.stringify({ screenshots, output, errors, blocked }, null, 2)); process.exitCode = 1;
} finally {
  clearTimeout(deadline); await browser?.close(); await server.close(); await rm(scratch, { recursive: true, force: true });
}
