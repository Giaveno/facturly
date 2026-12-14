import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createServer, transformWithEsbuild } from "vite";
import { chromium, expect } from "@playwright/test";

const root = fileURLToPath(new URL("../", import.meta.url));
if (process.argv.includes("--help")) {
  console.log("Usage: node scripts/verify-visual.mjs [--ui-only]\nDefault: run UI checks and the existing cross-feature suite.\n--ui-only: check Excel import and invoice presentation using synthetic APIs only.");
  process.exit(0);
}
const output = await mkdtemp(path.join(tmpdir(), "facturly-select-visual-"));
const scratch = await mkdtemp(path.join(tmpdir(), "facturly-select-vite-"));
console.log(`Browser artifacts: ${output}`);
console.log(`Temporary Vite cache: ${scratch}`);
const fullSuite = !process.argv.includes("--ui-only");
const fixtureId = (group, index) => `00000000-0000-4000-8000-${String(group * 1000 + index).padStart(12, "0")}`;
const companies = [
  { id: fixtureId(1, 0), razonSocial: "Empresa de prueba visual", cuit: "30710145764", ptoVta: 3, condicionIva: "ri", delegationEnabled: true },
  { id: fixtureId(1, 1), razonSocial: "Servicios del Sur", cuit: "30710145764", ptoVta: 1, condicionIva: "monotributista", delegationEnabled: false },
  { id: fixtureId(1, 2), razonSocial: "Empresa con una razón social extensa para revisar el diseño", cuit: "30710145764", ptoVta: 2, condicionIva: "exento", delegationEnabled: true },
];
const reviewRows = Array.from({ length: 11 }, (_, index) => ({
  batchId: fixtureId(2, 0), batchName: "Lote visual", rowId: fixtureId(3, index), clientId: companies[0].id, razonSocial: companies[0].razonSocial,
  issuerCuit: companies[0].cuit, ptoVta: 3, recipientMode: "identified", recipientModeSource: "manual",
  issuerCondition: "ri", taxRate: 21, status: index === 10 ? "PENDING" : index === 7 ? "FAILED" : "CONFIDENT",
  possibleDuplicate: index === 0, ocrScheduling: index === 10 ? "unscheduled" : "scheduled", invoiceId: fixtureId(4, index),
  invoiceStatus: ["PENDING","REVIEWED","PENDING","EMITTED","REJECTED","APPROVED","EMIT_ERROR","PENDING","REVIEWED","REVIEWED","PENDING"][index], cuit: "30710145764", cuitSource: "manual",
  fields: { name: `Destinatario de prueba ${index + 1}`, date: "2026-10-28", amount: 18450000 },
  confidence: {}, manualFields: [], blocked: false, failed: index === 7, error: index === 7 ? "Fallo OCR sintético" : null, flagged: false,
}));
const batchFixtures = [
  { id: fixtureId(2, 0), name: "Lote visual", clientId: companies[0].id, company: companies[0].razonSocial, createdAt: "2026-10-28T12:00:00Z", closedAt: null, closed: false, ticketCount: 10, counts: { pending: 2, reviewed: 3, processing: 1, problems: 2, rejected: 1, history: 1 } },
  { id: fixtureId(2, 1), name: "Lote terminado", clientId: companies[0].id, company: companies[0].razonSocial, createdAt: "2026-10-27T12:00:00Z", closedAt: null, closed: false, ticketCount: 1, counts: { pending: 0, reviewed: 0, processing: 0, problems: 0, rejected: 1, history: 0 } },
];
const volumeRows = Array.from({length:62}, (_,index) => ({...reviewRows[0],rowId:fixtureId(5,index),invoiceId:fixtureId(6,index),invoiceStatus:index===61?"EMITTED":index===60?"REVIEWED":"PENDING",fields:{...reviewRows[0].fields,name:`Volumen ${index}`}}));
const mocks = new Map([
  ["virtual:select-check.tsx", `import React, {useState} from "react";
    import {AppSelect} from "/src/components/ui/app-select.tsx";
    export default function SelectCheck() {
      const [value,setValue]=useState("");
      const [changes,setChanges]=useState(0);
      const [submitted,setSubmitted]=useState("");
      return <main style={{padding:24,maxWidth:400}}><h1>Select checks</h1><form onChange={()=>setChanges(n=>n+1)} onSubmit={event=>{event.preventDefault();setSubmitted(JSON.stringify([...new FormData(event.currentTarget)]));}}>
        <label>Required company<AppSelect name="company" required value={value} onValueChange={setValue} placeholder="Choose company" options={[{value:"one",label:"One"},{value:"two",label:"Two"}]} /></label>
        <label>Default tax<AppSelect name="tax" options={[{value:"ri",label:"Registered"},{value:"exento",label:"Exempt"}]} /></label>
        <label>All batches<AppSelect name="batch" options={[{value:"",label:"All"},{value:"batch-one",label:"Batch one"}]} /></label>
        <label>Disabled<AppSelect name="disabled" disabled defaultValue="one" options={[{value:"one",label:"One"}]} /></label>
        <label>Long options<AppSelect options={Array.from({length:45},(_,i)=>({value:String(i),label:i===44?"Última empresa con una razón social extraordinariamente extensa que debe ajustarse al ancho disponible":"Empresa "+i}))} /></label>
        <button type="submit">Submit fixture</button><button type="reset">Reset fixture</button>
      </form><output aria-label="changes">{changes}</output><output aria-label="submitted">{submitted}</output></main>;
    }`],
  ["@/lib/batches/batches", `export const listBatches = async () => ${JSON.stringify(batchFixtures)}; export const selectUploadBatch = async () => { throw new Error("Server batch mutations are forbidden in the visual fixture"); };`],
  ["@/lib/invoice-import/http", 'export const isInvoiceImportSetupRequired = () => false;'],
  ["@/auth", 'export const auth = async () => ({ user: { email: "visual@example.test" } });'],
  ["@/lib/db/client", "export const getDb = () => ({});"],
  ["@/lib/clients/clients", `export const listClients = async () => ${JSON.stringify(companies)};`],
  ["@/lib/credentials/service", "export const getCredentialInfo = async () => null;"],
  ["@/lib/review/read-model", `export const listReviewInvoices = async () => ${JSON.stringify(reviewRows)};`],
  ["@/lib/review/pagination", `
    import { reviewQueue } from "/src/app/(app)/review/workbench-state.ts";
    import { emptyReviewCounts } from "/src/lib/review/queue.ts";
    export async function listReviewPage(db, input) {
      const all = window.__reviewRows ??= ${JSON.stringify(reviewRows)};
      let query = {...input};
      if (query.invalid) return {rows:[],counts:emptyReviewCounts(),total:0,page:1,pageCount:1,query,selectedRowId:query.selected||undefined,missingTicket:false,companies:[],batches:[]};
      const original = query.ticket ? all.find(row => row.rowId === query.ticket) : null;
      if (original) query = {...query, status: reviewQueue(original), q:"", company:"", batch:"", from:"", to:""};
      const matches = all.filter(row => (!query.company || row.clientId===query.company) && (!query.batch || row.batchId===query.batch) && (!query.q || row.fields.name.toLowerCase().includes(query.q.toLowerCase())) && (!query.from || row.fields.date>=query.from) && (!query.to || row.fields.date<=query.to));
      const counts = emptyReviewCounts();
      for (const row of matches) counts[reviewQueue(row)]++;
      const filtered = matches.filter(row => reviewQueue(row)===query.status);
      const pageCount = Math.max(1,Math.ceil(filtered.length/25));
      const page = original ? Math.floor(filtered.findIndex(row=>row.rowId===original.rowId)/25)+1 : Math.min(query.page,pageCount);
      return {rows:filtered.slice((page-1)*25,page*25),counts,total:filtered.length,page,pageCount,query:{...query,page},selectedRowId:query.ticket||query.selected||undefined,missingTicket:!!query.ticket&&!original,companies:${JSON.stringify(companies.map(company => ({ id: company.id, name: company.razonSocial })))},batches:${JSON.stringify(batchFixtures.map(batch => ({id:batch.id,name:batch.name,clientId:batch.clientId})))}};
    }`],
  ["@/app/(app)/review/prepare-invoice", `const invoices = new Map(${JSON.stringify([...reviewRows,...volumeRows].map(row => [row.rowId,row.invoiceId]))}); export const prepareReviewInvoice = async rowId => { const invoiceId = invoices.get(rowId); if (!invoiceId) throw new Error("Unknown fixture row"); return invoiceId; };`],
  ["@/lib/emission/environment", 'export const resolveArcaEnvironment = () => "homologacion";'],
  ["@/lib/invoices/read-model", `export const listIssuedInvoices = async () => []; export const countApprovedComprobantes = async () => 1; export const listComprobanteTickets = async () => (${JSON.stringify({[fixtureId(7,0)]:reviewRows[3].rowId})}); export const listComprobanteBatches = async () => (${JSON.stringify({[fixtureId(7,0)]:{id:batchFixtures[0].id,name:"Lote visual"}})});`],
  ["@/lib/invoices/reconciliation", "export const listReservedAttempts = async () => [];"],
  ["next/navigation", "export const usePathname = () => window.location.pathname; export const useRouter = () => ({ refresh() { void window.__render(); }, push(href) { history.pushState({}, '', href); void window.__render(); }, replace(href) { history.replaceState({}, '', href); void window.__render(); } });"],
  ["next/link", 'import React from "react"; export default function Link({ children, prefetch, scroll, ...props }) { return React.createElement("a", {...props,onClick(event) { if(new URL(props.href,location.href).pathname === "/review" && location.pathname === "/review") { event.preventDefault(); history.pushState({}, "", props.href); void window.__render(); } }}, children); }'],
  ["next-auth/react", 'export const signIn = async () => ({error:"preview"}); export const signOut = async () => {};'],
]);
const server = await createServer({
  configFile: false,
  root,
  envDir: scratch,
  cacheDir: path.join(scratch, "vite"),
  publicDir: false,
  logLevel: "error",
  resolve: { alias: { "@": path.join(root, "src") } },
  esbuild: { jsx: "automatic" },
  define: { "process.env": JSON.stringify({ ARCA_ENV: "homologacion", NODE_ENV: "development" }) },
  server: { host: "127.0.0.1", port: 4179, strictPort: true },
  plugins: [{
    name: "isolated-visual-fixtures",
    enforce: "pre",
    resolveId(id, importer) {
      const resolved = id.startsWith(".") && importer ? path.resolve(path.dirname(importer), id) : path.normalize(id);
      const exact = mocks.has(id) ? id : [...mocks.keys()].find(key => key.startsWith("@/") && resolved.replace(/\.tsx?$/, "") === path.join(root, "src", key.slice(2)));
      if (exact) return `\0visual:${exact}`;
      if (/\/(?:lib\/(?:db\/client|invoice-import\/(?:http|service))|adapters\/arca\/arca-gateway)/.test(resolved.replaceAll(String.fromCharCode(92), "/"))) throw new Error(`Unmocked server dependency is forbidden: ${id}`);
      return null;
    },
    async load(id) {
      if (!id.startsWith("\0visual:")) return null;
      const code = mocks.get(id.slice(8));
      return id.endsWith(".tsx") ? (await transformWithEsbuild(code, "select-check.tsx", {loader:"tsx",jsx:"automatic",tsconfigRaw:{compilerOptions:{jsx:"react-jsx"}}})).code : code;
    },
    transform(code, id) {
      if (id.replaceAll(String.fromCharCode(92), "/").endsWith("/scripts/visual-fixture.tsx")) {
        return code.replace('import React from "react";', 'import React from "react";\nimport SelectCheck from "virtual:select-check.tsx";').replace('const route = pages[window.location.pathname];', 'if(window.location.pathname === "/select-check") { (reactRoot ??= createRoot(element)).render(<SelectCheck />); return; }\nconst route = pages[window.location.pathname];').replace('import Home from', 'import BatchesPage from "../src/app/(app)/batches/page";\nimport Home from').replace('"/": Home,', '"/": Home, "/batches": BatchesPage,')
          .replace('async function render()', 'let reactRoot;\nasync function render()')
          .replace('await (route ?? Home)()', 'await (route ?? Home)({searchParams:Promise.resolve(Object.fromEntries(new URLSearchParams(window.location.search)))})')
          .replace('createRoot(element).render(content);', '(reactRoot ??= createRoot(element)).render(content);')
          .replace('void render();', 'window.__render=render;\nwindow.addEventListener("popstate",render);\nvoid render();');
      }
      return null;
    },
    configureServer(vite) {
      vite.middlewares.use(async (request, response, next) => {
        if (!request.headers.accept?.includes("text/html")) return next();
        const html = await vite.transformIndexHtml(request.url ?? "/", '<!doctype html><html lang="es"><head><meta name="viewport" content="width=device-width, initial-scale=1"><title>Facturly — isolated visual check</title></head><body><div id="root"></div><script type="module" src="/scripts/visual-fixture.tsx"></script></body></html>');
        response.setHeader("Content-Type", "text/html");
        response.end(html);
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
  page.setDefaultNavigationTimeout(15000);
  const browserErrors = [];
  const externalRequests = [];
  const writes = [];
  let uploadResponse = 200;
  let lastUpload = "";
  const actionResponses = new Map();
  const heldResponses = new Map();
  function holdResponse(key) {
    let release;
    heldResponses.set(key, new Promise(resolve => { release = resolve; }));
    return () => { heldResponses.delete(key); release(); };
  }
  page.on("pageerror", error => { browserErrors.push(error.message); console.error(`Browser error: ${error.message}`); });
  await context.route("**/*", async route => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin !== "http://127.0.0.1:4179") {
      externalRequests.push(url.origin);
      return route.abort();
    }
    if (!url.pathname.startsWith("/api/")) return route.continue();
    if (request.method() !== "GET") writes.push({ path: url.pathname, method: request.method(), body: request.postData() });
    if (url.pathname === "/api/clients") return route.fulfill({ json: companies });
    if (url.pathname === "/api/comprobantes" && request.method() === "GET") return route.fulfill({ json: [
      { id: fixtureId(7,0), empresaId: companies[0].id, estado: "aprobado", cbteTipo: 1, cbteNro: 1842, cae: "12345678901234", caeVto: "20261030" },
      { id: fixtureId(7,1), empresaId: companies[0].id, estado: "incierto", errores: "Tiempo de espera agotado; verificar antes de emitir" },
    ] });
    if (url.pathname.endsWith("/image")) return route.fulfill({ contentType: "image/svg+xml", body: '<svg xmlns="http://www.w3.org/2000/svg" width="280" height="440"><rect width="280" height="440" fill="white"/><text x="20" y="40" font-family="Arial" font-size="16">COMPROBANTE SINTÉTICO</text><path d="M20 80h240M20 120h200M20 160h220M20 300h240" stroke="#d4d7dc"/><text x="20" y="340" font-size="18">TOTAL $184.500,00</text></svg>' });
    if (url.pathname === "/api/upload") {
      lastUpload = request.postDataBuffer()?.toString("utf8") ?? "";
      return route.fulfill({ status: uploadResponse, json: uploadResponse === 200 ? { rows: [{ id: "synthetic-only" }] } : uploadResponse === 503 ? { saved:true,batchId:batchFixtures[0].id,rows:[{id:"synthetic-only"}],error:"Upload was saved, but processing could not be fully scheduled." } : { error: "Error sintético de carga" } });
    }
    const actionKey = `${request.method()} ${url.pathname}`;
    if (heldResponses.has(actionKey)) await heldResponses.get(actionKey);
    const action=actionResponses.get(actionKey);
    if (action) {
      if (action.status === 200 && (url.pathname.startsWith("/api/invoices/") || url.pathname.endsWith("/retry") || request.method() === "DELETE")) {
        await page.evaluate(({pathname,method}) => {
          const rows=window.__reviewRows??[];
          if(method==="DELETE")window.__reviewRows=rows.filter(row=>`/api/rows/${row.rowId}`!==pathname);
          else if(pathname.endsWith("/retry")) { for(const row of rows)if(pathname===`/api/rows/${row.rowId}/retry`){row.status="PENDING";row.failed=false;row.error=null;row.ocrScheduling="scheduled";} }
          else for(const row of rows)if(pathname.startsWith(`/api/invoices/${row.invoiceId}/`))row.invoiceStatus=pathname.endsWith("/review")?"REVIEWED":pathname.endsWith("/reject")?"REJECTED":"APPROVED";
        },{pathname:url.pathname,method:request.method()});
      }
      return route.fulfill(action);
    }
    return route.fulfill({ status: 409, json: { error: "No action is executed by the isolated visual check" } });
  });

  async function choose(control, label) {
    await control.click();
    await page.getByRole("option", { name: label, exact: true }).click();
  }
  const syntheticRow = { row: 3, externalReference: "DEMO-001", date: "2026-06-10", recipientMode: "consumer_final", description: "Asesoría mensual", concept: 2, quantity: 1, unitPriceCentavos: 8500000, totalCentavos: 8500000, serviceFrom: "2026-06-01", serviceTo: "2026-06-30", paymentDue: "2026-07-10", disposition: "new" };
  const syntheticDraft = { row: 3, externalReference: "DEMO-001", date: "2026-06-10", recipientMode: "consumer_final", recipientName: "", recipientCuit: "", description: "Asesoría mensual", concept: "2", quantity: "1", unitPrice: "85000.00", total: "85000.00", taxRate: "", serviceFrom: "2026-06-01", serviceTo: "2026-06-30", paymentDue: "2026-07-10" };
  const syntheticPreview = { binding: "synthetic-binding", rows: [syntheticRow], drafts: [syntheticDraft], originalDrafts: [syntheticDraft], overrides: { version: 1, rows: [] }, errors: [] };
  actionResponses.set("GET /api/invoice-import/template", { status: 200, contentType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", headers: { "content-disposition": 'attachment; filename="synthetic-template.xlsx"' }, body: "synthetic template only" });
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 1000 });
    await page.goto("http://127.0.0.1:4179/invoice-import");
    const previewButton = page.getByRole("form", { name: "Controles de importación" }).getByRole("button", { name: /Vista previa|Validar cambios|Procesando/ });
    const file = page.getByLabel("Archivo de facturas", { exact: true });
    const issuer = page.getByRole("combobox", { name: "Empresa emisora" });
    await expect(previewButton).toBeDisabled();
    await expect(file).toBeDisabled();
    const toolbar = page.getByRole("form", { name: "Controles de importación" });
    await expect(toolbar).toBeVisible();
    await expect(page.getByRole("heading", { name: "Todavía no hay filas para revisar" })).toBeVisible();
    await expect(page.locator("main aside")).toHaveCount(0);
    const rules = page.locator("details").filter({ has: page.locator("summary", { hasText: "Reglas de la plantilla" }) });
    await expect(rules).not.toHaveAttribute("open", "");
    await rules.locator("summary").click();
    await expect(rules).toHaveAttribute("open", "");
    await expect(rules).toContainText("Vencimiento de pago");
    await rules.locator("summary").click();
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1), false);
    await choose(issuer, "Empresa de demostración · CUIT 20123456786");
    const template = page.getByRole("link", { name: "Descargar plantilla XLSX" });
    await expect(template).toHaveAttribute("href", "/api/invoice-import/template?clientId=visual-issuer-one");
    const download = page.waitForEvent("download");
    await template.click();
    assert.equal((await download).suggestedFilename(), "synthetic-template.xlsx");
    const issuerBox = await issuer.boundingBox();
    const fileBox = await file.boundingBox();
    const previewBox = await previewButton.boundingBox();
    assert.ok(issuerBox && fileBox && previewBox);
    if (width === 1440) {
      assert.ok(Math.abs(issuerBox.y - fileBox.y) < 4 && Math.abs(fileBox.y - previewBox.y) < 4, "Desktop controls must share a compact inline row");
    } else {
      assert.ok(issuerBox.y + issuerBox.height <= fileBox.y && fileBox.y + fileBox.height <= previewBox.y, "Mobile controls must stack");
    }
    await template.focus();
    await page.keyboard.press("Tab");
    await page.keyboard.press("Shift+Tab");
    await expect(template).toBeFocused();
    assert.equal(await template.evaluate(element => getComputedStyle(element).outlineStyle), "solid");
    await page.screenshot({ path: path.join(output, `import-empty-focus-${width}.png`), fullPage: true });
    const upload = { name: "synthetic.xlsx", mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", buffer: Buffer.from("synthetic workbook, never parsed on server") };
    await file.setInputFiles(upload);
    const previewKey = "POST /api/invoice-import/preview";
    const confirmKey = "POST /api/invoice-import/confirm";
    const confirm = page.getByRole("region", { name: "Vista previa de facturas", exact: true }).getByRole("button", { name: /^(Confirmar y aprobar|Procesando…)$/ }).last();
    actionResponses.set(previewKey, { status: 200, json: { ...syntheticPreview, errors: [{ row: 3, column: "Referencia", header: "Referencia", message: "Referencia duplicada sintética" }] } });
    await expect(previewButton).toBeEnabled();
    const releasePreview = holdResponse(previewKey);
    await previewButton.click();
    await expect(page.getByRole("button", { name: "Procesando…", exact: true })).toBeDisabled();
    await expect(page.getByRole("button", { name: "Procesando…", exact: true })).toHaveAttribute("aria-busy", "true");
    await expect(issuer).toBeDisabled();
    await expect(file).toBeDisabled();
    await page.screenshot({ path: path.join(output, `import-loading-${width}.png`), fullPage: true });
    releasePreview();
    await expect(page.getByRole("alert")).toContainText("Referencia duplicada sintética");
    await expect(confirm).toBeDisabled();
    await expect(page.getByLabel("Resumen de la vista previa")).toContainText("1 error(es)");
    await page.screenshot({ path: path.join(output, `import-error-${width}.png`), fullPage: true });
    actionResponses.set(previewKey, { status: 200, json: { ...syntheticPreview, rows: [{ ...syntheticRow, disposition: "conflict" }] } });
    await previewButton.click();
    await expect(page.getByRole("cell", { name: "Conflicto: referencia con otros datos" })).toBeVisible();
    await expect(confirm).toBeDisabled();
    await expect(page.getByLabel("Resumen de la vista previa")).toContainText("1 conflicto(s)");
    actionResponses.set(previewKey, { status: 200, json: { ...syntheticPreview, drafts: [syntheticDraft, { ...syntheticDraft, row: 4, externalReference: "DEMO-002" }], originalDrafts: [syntheticDraft, { ...syntheticDraft, row: 4, externalReference: "DEMO-002" }], rows: [syntheticRow, { ...syntheticRow, row: 4, externalReference: "DEMO-002", disposition: "matched" }] } });
    await previewButton.click();
    await expect(page.getByLabel("Resumen de la vista previa")).toHaveText("2 fila(s) en la vista previa · 1 nueva(s) para aprobar · 1 ya registrada(s), sin duplicar · 0 conflicto(s) · 0 error(es).Revisá los datos antes de confirmar.");
    await expect(confirm).toBeEnabled();
    await expect(page.getByRole("button", { name: "Editar fila 4", exact: true })).toBeDisabled();
    const invalidDraft = { ...syntheticDraft, row: 4, externalReference: "INVALID-ORIGINAL", description: "", total: "invalid" };
    const invalidIssue = { row: 4, column: "J", field: "total", header: "Total", code: "INVALID_VALUE", message: "Total inválido sintético" };
    actionResponses.set(previewKey, { status: 200, json: { ...syntheticPreview, drafts: [syntheticDraft, invalidDraft], originalDrafts: [syntheticDraft, invalidDraft], errors: [invalidIssue] } });
    await previewButton.click();
    await page.getByRole("button", { name: "Editar fila 4", exact: true }).click();
    await expect(page.getByLabel("Total (pesos)", { exact: true })).toHaveValue("invalid");
    await page.getByLabel("Total (pesos)", { exact: true }).fill("85000.00");
    await page.getByLabel("Descripción", { exact: true }).fill("Corrección original inválida");
    await expect(confirm).toBeDisabled();
    await page.getByRole("button", { name: "Aplicar cambios", exact: true }).click();
    await page.getByRole("button", { name: "Editar fila 3", exact: true }).click();
    await page.getByLabel("Descripción", { exact: true }).fill("Cambio cancelado");
    await page.getByRole("button", { name: "Cancelar edición", exact: true }).click();
    await page.getByRole("button", { name: "Editar fila 3", exact: true }).click();
    await expect(page.getByLabel("Descripción", { exact: true })).toHaveValue(syntheticDraft.description);
    await page.getByLabel("Descripción", { exact: true }).fill("Servicio corregido");
    await page.getByLabel("Cantidad", { exact: true }).fill("");
    await choose(page.getByRole("combobox", { name: "Modo de destinatario", exact: true }), "Identificado");
    await page.getByLabel("Nombre del destinatario", { exact: true }).fill("Destinatario sintético");
    await page.getByLabel("CUIT del destinatario", { exact: true }).fill("20123456786");
    await choose(page.getByRole("combobox", { name: "Alícuota IVA", exact: true }), "21%");
    await choose(page.getByRole("combobox", { name: "Concepto", exact: true }), "Productos");
    await page.getByLabel("Servicio desde", { exact: true }).fill("");
    await page.getByLabel("Servicio hasta", { exact: true }).fill("");
    await page.getByLabel("Vencimiento de pago", { exact: true }).fill("");
    await expect(page.getByLabel("Servicio desde", { exact: true })).toHaveCount(0);
    await choose(page.getByRole("combobox", { name: "Concepto", exact: true }), "Servicios");
    await page.getByLabel("Servicio desde", { exact: true }).fill("2026-06-01");
    await page.getByLabel("Servicio hasta", { exact: true }).fill("2026-06-30");
    await page.getByLabel("Vencimiento de pago", { exact: true }).fill("2026-07-10");
    for (const input of await page.locator('section[aria-label="Editar fila 3"] input').all()) {
      const box = await input.boundingBox(); assert.ok(box && box.height >= 44);
    }
    const description = page.getByLabel("Descripción", { exact: true });
    await description.focus();
    assert.equal(await description.evaluate(element => getComputedStyle(element).outlineStyle), "solid");
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1), false);
    await page.screenshot({ path: path.join(output, `import-editor-${width}.png`), fullPage: true });
    await page.getByRole("button", { name: "Aplicar cambios", exact: true }).click();
    await expect(confirm).toBeDisabled();
    await expect(previewButton).toHaveText("Validar cambios");
    const exactOverrides = { version: 1, rows: [
      { row: 3, fields: { description: "Servicio corregido", quantity: "", recipientMode: "identified", recipientName: "Destinatario sintético", recipientCuit: "20123456786", taxRate: "21", concept: "2", serviceFrom: "2026-06-01", serviceTo: "2026-06-30", paymentDue: "2026-07-10" } },
      { row: 4, fields: { total: "85000.00", description: "Corrección original inválida" } },
    ] };
    const correctedPreview = { ...syntheticPreview, originalDrafts: [syntheticDraft, invalidDraft], drafts: [syntheticDraft, invalidDraft], rows: [syntheticRow, { ...syntheticRow, row: 4, externalReference: "INVALID-ORIGINAL" }], overrides: exactOverrides };
    actionResponses.set(previewKey, { status: 503, json: { error: "Fallo transitorio sintético" } });
    await previewButton.click();
    await expect(page.getByRole("status").first()).toContainText("Sus cambios se conservaron");
    await expect(page.getByRole("cell", { name: "Servicio corregido", exact: true })).toBeVisible();
    actionResponses.set(previewKey, { status: 200, json: correctedPreview });
    const releaseEdited = holdResponse(previewKey);
    await previewButton.click();
    await expect(confirm).toBeDisabled();
    await expect(page.getByRole("button", { name: "Editar fila 3", exact: true })).toBeDisabled();
    await expect(issuer).toBeDisabled(); await expect(file).toBeDisabled();
    releaseEdited();
    await expect(confirm).toBeEnabled();
    function overrideBody(write) {
      const match = write.body.match(/name="overrides"\r\n\r\n([^\r]+)/);
      assert.ok(match); return JSON.parse(match[1]);
    }
    assert.deepEqual(overrideBody(writes.findLast(write => write.path === "/api/invoice-import/preview")), exactOverrides);
    actionResponses.set(confirmKey, { status: 409, json: { error: "Revalidación requerida sintética" } });
    await confirm.click();
    await expect(confirm).toBeDisabled();
    await expect(page.getByRole("cell", { name: "Servicio corregido", exact: true })).toBeVisible();
    assert.deepEqual(overrideBody(writes.findLast(write => write.path === "/api/invoice-import/confirm")), exactOverrides);
    await previewButton.click();
    await expect(confirm).toBeEnabled();
    actionResponses.set(confirmKey, { status: 200, json: { approvedCount: 2, readyHref: "/review?batch=corrected&status=ready", repeated: false, receipt: { matchedCount: 0 } } });
    const correctedBefore = writes.filter(write => write.path === "/api/invoice-import/confirm").length;
    await confirm.click();
    await expect(page.getByRole("status")).toContainText("2 factura(s) aprobada(s) para emitir");
    assert.equal(writes.filter(write => write.path === "/api/invoice-import/confirm").length, correctedBefore + 1);
    assert.deepEqual(overrideBody(writes.findLast(write => write.path === "/api/invoice-import/confirm")), exactOverrides);
    actionResponses.set(previewKey, { status: 200, json: syntheticPreview });
    await previewButton.click();
    await expect(confirm).toBeEnabled();
    await page.screenshot({ path: path.join(output, `import-preview-${width}.png`), fullPage: true });
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1), false);
    const region = page.getByRole("region", { name: "Vista previa completa; desplazamiento horizontal" });
    assert.equal(await region.evaluate(element => element.scrollWidth > element.clientWidth), true);
    await region.focus();
    await region.press("ArrowRight");
    await expect.poll(() => region.evaluate(element => element.scrollLeft)).toBeGreaterThan(0);
    for (const control of [previewButton, confirm, template]) {
      const box = await control.boundingBox();
      assert.ok(box && box.height >= 44 && box.width >= 44, `Import target below 44px at ${width}px`);
    }
    await file.setInputFiles({ ...upload, name: "synthetic-changed.xlsx" });
    await expect(confirm).toHaveCount(0);
    await previewButton.click();
    await expect(confirm).toBeEnabled();
    await choose(issuer, "Otra empresa de demostración · CUIT 20123456786");
    await expect(confirm).toHaveCount(0);
    await expect(previewButton).toBeEnabled();
    await previewButton.click();
    await expect(confirm).toBeEnabled();
    actionResponses.set(confirmKey, { status: 409, json: { error: "El archivo cambió. Genere una nueva vista previa." } });
    await confirm.click();
    await expect(page.getByRole("status").filter({ hasText: "El archivo cambió" })).toContainText("El archivo cambió");
    await expect(confirm).toBeDisabled();
    await expect(page.getByRole("button", { name: "Editar fila 3", exact: true })).toBeEnabled();
    await previewButton.click();
    await expect(confirm).toBeEnabled();
    actionResponses.set(confirmKey, { status: 200, json: { readyHref: "/review?batch=synthetic-import&status=ready", approvedCount: 1, repeated: false, receipt: { newCount: 1, matchedCount: 0 } } });
    const before = writes.filter(write => write.path === "/api/invoice-import/confirm").length;
    const releaseConfirm = holdResponse(confirmKey);
    await confirm.click();
    const confirmationLoading = page.getByRole("button", { name: "Procesando…", exact: true }).last();
    await expect(confirmationLoading).toBeDisabled();
    await expect(confirmationLoading).toHaveAttribute("aria-busy", "true");
    await confirmationLoading.evaluate(element => element.click());
    releaseConfirm();
    await expect(page.getByRole("status")).toContainText("1 factura(s) aprobada(s) para emitir");
    await expect(page.getByRole("link", { name: "Ver facturas pendientes de emisión" })).toHaveAttribute("href", "/review?batch=synthetic-import&status=ready");
    assert.equal(writes.filter(write => write.path === "/api/invoice-import/confirm").length, before + 1);
    const body = writes.findLast(write => write.path === "/api/invoice-import/confirm").body;
    assert.ok(body.includes("synthetic-binding") && body.includes('name="confirmed"') && body.includes("true") && body.includes('filename="synthetic-changed.xlsx"'));
    await page.screenshot({ path: path.join(output, `import-success-${width}.png`), fullPage: true });
    await previewButton.click();
    await expect(confirm).toBeEnabled();
    actionResponses.set(confirmKey, { status: 200, json: { readyHref: "/review?batch=synthetic-import&status=ready", approvedCount: 0, repeated: true, receipt: { matchedCount: 1 } } });
    await confirm.click();
    await expect(page.getByRole("status")).toContainText("0 nuevas aprobaciones");
    await expect(page.getByRole("status")).toContainText("0 factura(s) aprobada(s) para emitir");
    await expect(page.getByRole("link", { name: "Ver facturas pendientes de emisión" })).toHaveAttribute("href", "/review?batch=synthetic-import&status=ready");
    await page.goto("http://127.0.0.1:4179/invoices");
    const pdf = page.getByRole("link", { name: "Descargar PDF", exact: true });
    await expect(pdf).toHaveCount(1);
    await expect(pdf).toHaveAttribute("href", `/api/comprobantes/${fixtureId(7,0)}/pdf?empresaId=${companies[0].id}`);
    await expect(page.getByRole("link", { name: "Ver ticket original" })).toHaveAttribute("href", `/review?ticket=${reviewRows[3].rowId}`);
    await expect(page.getByRole("link", { name: "Lote visual", exact: true })).toHaveAttribute("href", `/review?batch=${batchFixtures[0].id}`);
    await expect(page.getByRole("button", { name: "Anular / Nota de crédito" })).toHaveCount(1);
    const verify = page.getByRole("button", { name: "Verificar en ARCA", exact: true });
    await expect(verify).toBeEnabled();
    const approvedStatus = page.getByRole("cell", { name: "Aprobado", exact: true }).locator("span");
    const statusBox = await approvedStatus.boundingBox();
    assert.ok(statusBox && statusBox.height <= 32, `Approved status must not split into multiple lines at ${width}px`);
    await page.screenshot({ path: path.join(output, `invoice-ready-${width}.png`), fullPage: true });
    for (const control of [pdf, verify, page.getByRole("button", { name: "Anular / Nota de crédito" })]) {
      const box = await control.boundingBox();
      assert.ok(box && box.height >= 44 && box.width >= 44);
    }
    actionResponses.set(`POST /api/comprobantes/${fixtureId(7,1)}/verify`, { status: 409, json: { error: "Verificación sintética sin cambios" } });
    await verify.click();
    await expect(page.getByRole("alert")).toContainText("Verificación sintética sin cambios");
    await expect(verify).toBeEnabled();
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1), false);
    await pdf.focus();
    await page.keyboard.press("Tab");
    await page.keyboard.press("Shift+Tab");
    await expect(pdf).toBeFocused();
    assert.equal(await pdf.evaluate(element => getComputedStyle(element).outlineStyle), "solid");
    const actions = page.getByRole("region", { name: "Comprobantes de la empresa emisora" });
    const wrapping = await actions.locator("tbody tr").first().locator("td").nth(5).evaluate(cell => {
      const controls = [...cell.querySelectorAll("a")];
      const container = cell.getBoundingClientRect();
      return controls.every(control => { const rect = control.getBoundingClientRect(); return rect.left >= container.left && rect.right <= container.right; });
    });
    assert.equal(wrapping, true, `Documentation actions overflow their cell at ${width}px`);
    if (width === 390) {
      assert.equal(await actions.evaluate(element => element.scrollWidth > element.clientWidth), true);
      await actions.focus();
      await actions.press("ArrowRight");
      await expect.poll(() => actions.evaluate(element => element.scrollLeft)).toBeGreaterThan(0);
    }
    await page.screenshot({ path: path.join(output, `invoice-actions-${width}.png`), fullPage: true });
    await page.goto("http://127.0.0.1:4179/invoice-actions");
    const consult = page.getByRole("button", { name: "Consultar estado en ARCA (homologación)", exact: true });
    await expect(consult.first()).toBeEnabled();
    await expect(consult.last()).toBeDisabled();
    await consult.first().focus();
    await page.keyboard.press("Tab");
    await page.keyboard.press("Shift+Tab");
    await expect(consult.first()).toBeFocused();
    assert.equal(await consult.first().evaluate(element => getComputedStyle(element).outlineStyle), "solid");
    const consultBox = await consult.first().boundingBox();
    assert.ok(consultBox && consultBox.height >= 44 && consultBox.width >= 44);
    actionResponses.set("POST /api/invoices/synthetic-eligible/consult", { status: 409, json: { code: "environment" } });
    await consult.first().click();
    await expect(page.getByRole("status").first()).toContainText("No se consultó ARCA");
    await expect(consult.first()).toBeDisabled();
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1), false);
    await page.screenshot({ path: path.join(output, `invoice-reservations-${width}.png`), fullPage: true });
    console.log(`PASS import compact inline toolbar/mobile stack, collapsed rules, actual disposition/error summaries, focus, fake download, errors/conflict, file/client invalidation, 409, bound single confirmation and pending issuance; invoice links, eligibility, fake verify and consultation ${width}px`);
  }
  assert.equal(writes.some(write => /credit-note|approve|emit$/.test(write.path)), false);
  assert.deepEqual(externalRequests, []);
  assert.deepEqual(browserErrors, []);
  console.log(`PASS task UI browser proof; screenshots: ${output}`);
  if (!fullSuite) console.log("Focused UI checks only (--ui-only); existing cross-feature checks remain enabled by default.");
  if (fullSuite) {
  writes.length = 0;
  await page.goto("http://127.0.0.1:4179/select-check");
  const requiredCompany = page.getByRole("combobox", {name:"Required company"});
  await page.getByRole("button", {name:"Submit fixture"}).click();
  await expect(page.getByLabel("submitted")).toHaveText("");
  await expect(requiredCompany).toBeFocused();
  await requiredCompany.press("ArrowDown");
  await page.getByRole("listbox").waitFor();
  await page.keyboard.press("Enter");
  await expect(requiredCompany).toContainText("One");
  await expect(requiredCompany).toBeFocused();
  await choose(page.getByRole("combobox", {name:"Default tax"}), "Exempt");
  await expect(page.getByLabel("changes")).toHaveText("2");
  await page.getByRole("button", {name:"Submit fixture"}).click();
  await expect(page.getByLabel("submitted")).toHaveText(JSON.stringify([["company","one"],["tax","exento"],["batch",""]]));
  await choose(page.getByRole("combobox", {name:"All batches"}), "Batch one");
  await choose(page.getByRole("combobox", {name:"All batches"}), "All");
  await expect(page.locator('select[name="batch"]')).toHaveValue("");
  await page.getByRole("button", {name:"Reset fixture"}).click();
  await expect(requiredCompany).toContainText("Choose company");
  await expect(page.getByRole("combobox", {name:"Default tax"})).toContainText("Registered");
  await expect(page.getByRole("combobox", {name:"Disabled"})).toBeDisabled();
  await requiredCompany.click();
  await page.keyboard.press("Escape");
  await expect(requiredCompany).toBeFocused();
  await expect(page.getByRole("listbox")).toHaveCount(0);
  for(const width of [1440,390]) {
    await page.setViewportSize({width,height:640});
    const long = page.getByRole("combobox", {name:"Long options"});
    await long.click();
    await page.keyboard.press("End");
    const last = page.getByRole("option", {name:/Última empresa/});
    await expect(last).toBeVisible();
    const box = await page.getByRole("listbox").boundingBox();
    assert.ok(box && box.x>=0 && box.x+box.width<=width && box.y>=0 && box.y+box.height<=640);
    await page.screenshot({path:path.join(output,`select-open-${width}.png`),fullPage:true});
    await page.keyboard.press("Enter");
    await expect(long).toContainText("Última empresa");
  }
  console.log("PASS custom listbox, keyboard, focus, required validation, FormData, empty option, change propagation, reset, disabled and scroll/clipping");

  for (const width of [1440, 1024, 390]) {
    await page.setViewportSize({ width, height: 1000 });
    for (const route of ["/", "/batches", "/review", "/clients", "/invoices", "/credentials", "/cuit-lookup", "/emission", "/login"]) {
      await page.goto(`http://127.0.0.1:4179${route}`);
      await page.locator("h1").waitFor();
      if (route === "/invoices") await page.getByText("Anular / Nota de crédito").waitFor();
      if (route === "/review") {
        if (width <= 1120) await page.getByRole("button", { name: "Imagen", exact: true }).click();
        await expect(page.getByRole("button", { name: "Ampliar imagen", exact: true })).toBeEnabled();
        await page.getByText("Imagen original · 100 % · 0°").waitFor();
        if (width <= 1120) {
          assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1), false, `Horizontal image-view overflow at ${width}px`);
          await page.screenshot({ path: path.join(output, `review-image-${width}.png`), fullPage: true });
          await page.getByRole("button", { name: "Datos", exact: true }).click();
          assert.equal(await page.getByRole("region", { name: "Datos extraídos", exact: true }).isVisible(), true);
        }
      }
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
      assert.equal(overflow, false, `Horizontal page overflow at ${route} ${width}px`);
      await page.screenshot({ path: path.join(output, `${route.replaceAll("/", "") || "upload"}-${width}.png`), fullPage: true });
      assert.equal(await page.locator('select:not([aria-hidden="true"])').count(),0);
      const visibleSelect = page.getByRole("combobox").first();
      if(await visibleSelect.count()) {
        await visibleSelect.click();
        await expect(page.getByRole("listbox")).toBeVisible();
        await page.screenshot({path:path.join(output,`${route.replaceAll("/", "") || "upload"}-select-open-${width}.png`),fullPage:false});
        await expect(page.getByRole("listbox")).toBeVisible();
        await page.keyboard.press("Escape");
        await expect(visibleSelect).toBeFocused();
      }
      console.log(`PASS layout ${route} ${width}px`);
    }
  }

  await page.goto("http://127.0.0.1:4179/");
  const openMenu = page.getByRole("button", { name: "Abrir menú de navegación" });
  await openMenu.click();
  assert.equal(await page.getByRole("dialog").isVisible(), true);
  await page.keyboard.press("Escape");
  assert.equal(await page.getByRole("dialog").isVisible(), false);
  assert.equal(await openMenu.evaluate(element => element === document.activeElement), true);
  await openMenu.click();
  await page.getByRole("dialog").getByRole("link", { name: "Clientes", exact: true }).click();
  await page.getByRole("heading", { name: "Clientes", exact: true }).waitFor();
  assert.equal(await page.getByRole("dialog").isVisible(), false);
  console.log("PASS mobile navigation, Escape, focus restoration and destination");

  await page.goto("http://127.0.0.1:4179/");
  const submit = page.getByRole("button", { name: "Cargar comprobantes", exact: true });
  assert.equal(await submit.isDisabled(), true);
  const issuer = page.getByRole("combobox", {name:"Empresa emisora"});
  await choose(issuer, `${companies[0].razonSocial} · CUIT ${companies[0].cuit}`);
  const input = page.getByLabel("Fotos de comprobantes", { exact: true });
  await input.setInputFiles([
    { name: "synthetic-one.png", mimeType: "image/png", buffer: Buffer.from("synthetic image one") },
    { name: "synthetic-two.webp", mimeType: "image/webp", buffer: Buffer.from("synthetic image two") },
  ]);
  await page.getByRole("button", { name: "Quitar synthetic-one.png", exact: true }).click();
  await page.getByRole("button", { name: "Quitar todos", exact: true }).click();
  assert.equal(await submit.isDisabled(), true);
  await page.locator(".dropzone").evaluate(element => {
    const transfer = new DataTransfer();
    transfer.items.add(new File(["synthetic drag image"], "synthetic-drag.png", { type: "image/png" }));
    element.dispatchEvent(new DragEvent("drop", { bubbles: true, dataTransfer: transfer }));
  });
  await page.getByText("synthetic-drag.png", { exact: true }).waitFor();
  uploadResponse = 400;
  await submit.click();
  await page.getByRole("status").filter({ hasText: "Error sintético de carga" }).waitFor();
  assert.equal(await page.getByText("synthetic-drag.png", { exact: true }).isVisible(), true);
  assert.ok(lastUpload.includes('name="clientId"') && lastUpload.includes(companies[0].id));
  assert.ok(lastUpload.includes('filename="synthetic-drag.png"') && !lastUpload.includes("synthetic-one.png"));
  uploadResponse = 200;
  await submit.click();
  await page.getByRole("status").filter({ hasText: "Se registraron 1 comprobante(s)" }).waitFor();
  assert.equal(await page.locator(".file-row").count(), 0);
  assert.equal(await submit.isDisabled(), true);
  await expect(issuer).toContainText(companies[0].razonSocial);
  console.log("PASS file selection, removal, drag/drop, multipart contract, rejected upload retention and success reset");

  await input.setInputFiles({name:"synthetic-partial.jpg",mimeType:"image/jpeg",buffer:Buffer.from("synthetic partial")});
  uploadResponse=503;
  await submit.click();
  await expect(page.getByRole("status")).toContainText("La carga quedó guardada");
  await expect(page.getByRole("link",{name:"Revisar este lote",exact:true})).toHaveAttribute("href",`/review?batch=${batchFixtures[0].id}&status=processing`);
  assert.equal(await page.locator(".file-row").count(),0);
  assert.equal(await submit.isDisabled(),true);
  uploadResponse=200;
  console.log("PASS saved partial upload clears selection and links to processing recovery instead of reupload");
  await choose(page.getByRole("combobox", {name:"Destino de la carga"}), "Agregar archivos a uno abierto");
  await choose(page.getByRole("combobox", {name:"Lote abierto"}), batchFixtures[0].name);
  await input.setInputFiles({ name: "synthetic-append.jpg", mimeType: "image/jpeg", buffer: Buffer.from("synthetic append") });
  await submit.click();
  await page.getByRole("status").filter({ hasText: "Se registraron 1 comprobante(s)" }).waitFor();
  assert.ok(lastUpload.includes('name="batchId"') && lastUpload.includes(batchFixtures[0].id));
  assert.equal(lastUpload.includes('name="batchName"'), false);
  await page.goto("http://127.0.0.1:4179/batches");
  await expect(page.getByRole("link", { name: "Revisar lote" }).first()).toHaveAttribute("href", `/review?batch=${batchFixtures[0].id}`);
  await expect(page.getByRole("button", { name: "Cerrar lote", exact: true }).first()).toBeDisabled();
  page.once("dialog", dialog => dialog.accept("Nombre visual"));
  actionResponses.set("POST /api/batches", { status: 200, json: { ok: true } });
  await page.getByRole("button", { name: "Renombrar", exact: true }).first().click();
  await expect(page.getByRole("status")).toHaveText("Nombre actualizado.");
  page.once("dialog", dialog => dialog.accept());
  await page.getByRole("button", { name: "Cerrar lote", exact: true }).last().click();
  await expect(page.getByRole("status")).toContainText("Lote cerrado");
  console.log("PASS append multipart, scoped batch links, incomplete close guard, rename and non-destructive close interactions");

  await page.goto("http://127.0.0.1:4179/review");
  await page.getByRole("button", { name: "Editar datos", exact: true }).waitFor();
  assert.equal(await page.getByRole("button", { name: "Aprobar", exact: true }).isDisabled(), true);
  await expect(page.getByText("Posible ticket repetido · no es un archivo idéntico",{exact:true})).toBeVisible();
  await expect(page.getByRole("button", {name:"Confirmar revisión",exact:true})).toBeEnabled();
  await page.getByRole("button", { name: "Editar datos", exact: true }).click();
  await page.getByLabel("Nombre o razón social", { exact: true }).fill("Borrador visual sintético");
  await page.getByRole("button", { name: /Destinatario de prueba 3/ }).click();
  await page.getByRole("button", { name: "Revisados", exact: true }).click();
  await page.getByRole("button", { name: "Por revisar", exact: true }).click();
  await page.getByRole("button", { name: /Destinatario de prueba 1/ }).click();
  assert.equal(await page.getByLabel("Nombre o razón social", { exact: true }).inputValue(), "Borrador visual sintético");
  page.once("dialog", async dialog => { assert.ok(dialog.message().includes("Descartar")); await dialog.accept(); });
  await page.getByRole("button", { name: "Cancelar", exact: true }).click();
  let confirmation = "";
  page.once("dialog", async dialog => { confirmation = dialog.message(); await dialog.dismiss(); });
  await page.getByRole("button", { name: "Eliminar definitivamente", exact: true }).click();
  assert.ok(confirmation.includes("Esta acción es irreversible") && confirmation.includes("¿Desea continuar?"));
  assert.equal(writes.filter(write => write.method === "DELETE").length, 0);
  await page.getByRole("button", { name: "Revisados", exact: true }).click();
  await page.getByRole("button", { name: /Destinatario de prueba 2/ }).click();
  await page.getByRole("button", { name: "Aprobar", exact: true }).click();
  await page.getByRole("dialog", { name: "Aprobar para emisión" }).waitFor();
  await page.getByRole("dialog").getByRole("button", { name: "Cancelar", exact: true }).click();
  assert.equal(writes.some(write => write.path.endsWith("/approve")), false);
  assert.equal(writes.filter(write => !["/api/upload", "/api/batches"].includes(write.path)).length, 0);
  for (const [view, name] of [["Historial", "Destinatario de prueba 4"], ["Rechazados", "Destinatario de prueba 5"], ["Procesando", "Destinatario de prueba 6"], ["Con problemas", "Destinatario de prueba 7"]]) {
    await page.getByRole("button", { name: view, exact: true }).click();
    await page.getByRole("button", { name: new RegExp(name) }).click();
    assert.equal(await page.getByRole("button", { name: "Editar datos", exact: true }).count(), 0);
    assert.equal(await page.getByRole("button", { name: "Aprobar", exact: true }).count(), 0);
  }
  await expect(page.getByText(/Primero hay que conciliarlo/)).toBeVisible();
  await page.getByRole("button", { name: "Por revisar", exact: true }).click();
  await page.getByRole("button", { name: /Destinatario de prueba 1/ }).click();
  await page.getByRole("button", { name: "Editar datos", exact: true }).click();
  await page.getByLabel("Nombre o razón social", { exact: true }).fill("Corrección sintética");
  await page.getByRole("button", { name: "Guardar correcciones", exact: true }).click();
  await expect(page.getByText("No action is executed by the isolated visual check", { exact: true })).toBeVisible();
  assert.equal(await page.getByLabel("Nombre o razón social", { exact: true }).inputValue(), "Corrección sintética");
  actionResponses.set(`POST /api/rows/${reviewRows[0].rowId}/corrections`, { status: 200, json: {} });
  await page.getByRole("button", { name: "Guardar correcciones", exact: true }).click();
  await expect(page.getByRole("button", { name: "Editar datos", exact: true })).toBeVisible();
  await expect(page.locator('.queue-item[aria-pressed="true"]')).toContainText("Destinatario de prueba 1");
  assert.equal(await page.getByRole("button", { name: "Aprobar", exact: true }).isDisabled(), true);
  await page.getByRole("button", { name: "Confirmar revisión", exact: true }).click();
  await expect(page.getByText("No action is executed by the isolated visual check", { exact: true })).toBeVisible();
  assert.equal(await page.locator(".queue-item").count(), 2);
  actionResponses.set(`POST /api/invoices/${reviewRows[0].invoiceId}/review`, { status: 200, json: {} });
  await page.getByRole("button", { name: "Confirmar revisión", exact: true }).click();
  await expect(page.locator('.queue-item[aria-pressed="true"]')).toContainText("Destinatario de prueba 3");
  assert.equal(writes.some(write => write.path.endsWith("/approve")), false);
  page.once("dialog", dialog => dialog.accept("Rechazo sintético"));
  actionResponses.set(`POST /api/invoices/${reviewRows[2].invoiceId}/reject`, { status: 200, json: {} });
  await page.getByRole("button", { name: "Rechazar", exact: true }).click();
  await expect(page.getByText("No hay comprobantes para este filtro.")).toBeVisible();
  await page.getByRole("button", { name: "Rechazados", exact: true }).click();
  await expect(page.getByRole("button", { name: /Destinatario de prueba 3/ })).toBeVisible();
  await page.getByRole("button", { name: "Revisados", exact: true }).click();
  await page.getByRole("button", { name: /Destinatario de prueba 9/ }).click();
  actionResponses.set(`POST /api/invoices/${reviewRows[8].invoiceId}/approve`, { status: 200, json: {} });
  await page.getByRole("button", { name: "Aprobar", exact: true }).click();
  await page.getByRole("button", { name: "Confirmar aprobación", exact: true }).click();
  await expect(page.locator('.queue-item[aria-pressed="true"]')).toContainText("Destinatario de prueba 10");
  assert.equal(writes.filter(write => write.path.endsWith("/approve")).length, 1);
  actionResponses.set(`DELETE /api/rows/${reviewRows[9].rowId}`, { status: 200, json: {cleanup:"complete"} });
  page.once("dialog", dialog => dialog.accept());
  await page.getByRole("button", { name: "Eliminar definitivamente", exact: true }).click();
  await expect(page.getByRole("button", { name: /Destinatario de prueba 10/ })).toHaveCount(0);
  await expect(page.locator('.queue-item[aria-pressed="true"]')).toContainText("Destinatario de prueba 1");
  assert.equal(writes.filter(write => write.method === "DELETE").length, 1);
  await page.goto("http://127.0.0.1:4179/invoices");
  await expect(page.getByRole("link", { name: "Ver ticket original", exact: true })).toHaveAttribute("href", `/review?ticket=${reviewRows[3].rowId}`);
  await page.goto(`http://127.0.0.1:4179/review?status=problems&selected=${reviewRows[7].rowId}`);
  await expect(page.getByText("Motivo: Fallo OCR sintético",{exact:true})).toBeVisible();
  const fiscalWritesBeforeRetry=writes.filter(write=>write.path.endsWith("/approve")).length;
  actionResponses.set(`POST /api/rows/${reviewRows[7].rowId}/retry`,{status:200,json:{rowId:reviewRows[7].rowId,status:"PENDING"}});
  await page.getByRole("button",{name:"Reintentar extracción",exact:true}).click();
  await expect(page.getByRole("button",{name:"Reintentar extracción",exact:true})).toHaveCount(0);
  await page.goto(`http://127.0.0.1:4179/review?status=processing&selected=${reviewRows[10].rowId}&batch=${batchFixtures[0].id}`);
  await expect(page.getByText(/su programación OCR está pendiente/)).toBeVisible();
  actionResponses.set(`POST /api/rows/${reviewRows[10].rowId}/retry`,{status:200,json:{rowId:reviewRows[10].rowId,status:"PENDING"}});
  await page.getByRole("button",{name:"Recuperar procesamiento",exact:true}).click();
  await expect(page.getByRole("button",{name:"Recuperar procesamiento",exact:true})).toHaveCount(0);
  assert.ok(page.url().includes("status=processing")&&page.url().includes(`batch=${batchFixtures[0].id}`));
  assert.equal(writes.filter(write=>write.path.endsWith("/approve")).length,fiscalWritesBeforeRetry);
  assert.equal(writes.filter(write=>write.path.endsWith("/retry")).length,2);
  console.log("PASS nonblocking duplicate warning, OCR failure reason, exact stored-image retry, pending scheduling recovery, preserved filters and no implicit issuance");
  await page.goto("http://127.0.0.1:4179/review");
  await page.getByRole("button", { name: "Editar datos", exact: true }).waitFor();
  await page.evaluate(async rows => {
    window.__reviewRows=rows;
    await window.__render();
  }, volumeRows);
  await expect(page.getByText("60 resultados · Página 1 de 3")).toBeVisible();
  await expect(page.locator(".queue-item")).toHaveCount(25);
  await page.getByRole("link", {name:"Siguiente",exact:true}).click();
  await expect(page.getByText("60 resultados · Página 2 de 3")).toBeVisible();
  await page.getByRole("button", {name:/Volumen 30/}).click();
  await page.getByRole("button", {name:"Editar datos",exact:true}).click();
  await page.getByLabel("Nombre o razón social", {exact:true}).fill("Borrador de página dos");
  await page.getByRole("button", {name:"Revisados",exact:true}).click();
  await expect(page.getByText("1 resultados · Página 1 de 1")).toBeVisible();
  await page.goBack();
  await expect(page.getByText("60 resultados · Página 2 de 3")).toBeVisible();
  await expect(page.getByLabel("Nombre o razón social", {exact:true})).toHaveValue("Borrador de página dos");
  actionResponses.set(`POST /api/rows/${volumeRows[30].rowId}/corrections`, {status:200,json:{}});
  await page.getByRole("button", {name:"Guardar correcciones",exact:true}).click();
  await expect(page.locator('.queue-item[aria-pressed="true"]')).toContainText("Volumen 30");
  await expect(page.getByText("60 resultados · Página 2 de 3")).toBeVisible();
  assert.ok(page.url().includes("page=2") && page.url().includes(`selected=${volumeRows[30].rowId}`));
  await page.getByRole("searchbox", {name:"Buscar comprobante"}).fill("Volumen 59");
  await page.getByRole("searchbox", {name:"Buscar comprobante"}).press("Enter");
  await expect(page.getByText("1 resultados · Página 1 de 1")).toBeVisible();
  await expect(page.locator(".queue-item")).toHaveCount(1);
  assert.ok(page.url().includes("q=Volumen+59"));
  await page.evaluate(async rowId=>{history.pushState({},"",`/review?ticket=${rowId}`);await window.__render();},volumeRows[61].rowId);
  await expect(page.getByText("Ticket original · solo lectura")).toBeVisible();
  await expect(page.locator('.queue-item[aria-pressed="true"]')).toContainText("Volumen 61");
  await expect(page.getByRole("button", {name:"Editar datos",exact:true})).toHaveCount(0);
  console.log("PASS bounded 25-row pages, complete 60-result counts, URL search, Back restoring page/selection/draft, correction refresh and exact history lookup");
  await page.goto("http://127.0.0.1:4179/emission");
  const emission = page.getByRole("form", {name:"Formulario de emisión"});
  await choose(emission.getByRole("combobox", {name:"Empresa emisora"}), `${companies[1].razonSocial} · CUIT ${companies[1].cuit}`);
  await choose(emission.getByRole("combobox", {name:"Tipo",exact:true}), "Factura C");
  await choose(emission.getByRole("combobox", {name:"Concepto",exact:true}), "Servicios");
  await choose(emission.getByRole("combobox", {name:"Alícuota IVA"}), "10,5%");
  const emissionData = await emission.evaluate(form=>Object.fromEntries(new FormData(form)));
  assert.equal(emissionData.empresaId,companies[1].id);
  assert.equal(emissionData.cbteTipo,"11");
  assert.equal(emissionData.concepto,"2");
  await emission.getByRole("textbox",{name:"Descripción",exact:true}).fill("Producto sintético");
  await emission.getByRole("spinbutton",{name:"Neto (pesos)",exact:true}).fill("100");
  await emission.getByRole("button",{name:"Emitir comprobante",exact:true}).click();
  await expect(emission.getByRole("alert")).toBeVisible();
  const emissionWrite = writes.findLast(write=>write.path==="/api/comprobantes"&&write.method==="POST");
  const fiscalPayload = JSON.parse(emissionWrite.body);
  assert.equal(fiscalPayload.empresaId,companies[1].id);
  assert.equal(fiscalPayload.cbteTipo,11);
  assert.equal(fiscalPayload.concepto,2);
  assert.equal(fiscalPayload.items[0].alicuota,10.5);
  assert.equal(fiscalPayload.importeIvaCentavos,1050);

  await page.goto("http://127.0.0.1:4179/clients");
  await page.getByText("Registrar nueva empresa",{exact:true}).click();
  const create = page.locator(".client-create-form");
  await create.getByRole("textbox",{name:"Razón social",exact:true}).fill("Cliente sintético");
  await create.getByRole("textbox",{name:"CUIT",exact:true}).fill("30710145764");
  await create.getByRole("spinbutton",{name:"Punto de venta",exact:true}).fill("3");
  await choose(create.getByRole("combobox"),"Exento");
  await create.getByRole("button",{name:"Crear cliente",exact:true}).click();
  await expect(create.getByRole("status")).toHaveText("Cliente creado.");
  assert.equal(JSON.parse(writes.findLast(write=>write.path==="/api/clients"&&write.method==="POST").body).condicionIva,"exento");
  await expect(create.getByRole("combobox")).toContainText("Responsable Inscripto");
  const edit = page.locator(".client-card").first();
  await edit.locator("summary").click();
  await edit.getByRole("button",{name:"Editar",exact:true}).click();
  await expect(edit.getByRole("combobox")).toContainText("Responsable Inscripto");
  await edit.locator(".points-of-sale-action").evaluate(element=>element.dataset.beforeSelect="true");
  await choose(edit.getByRole("combobox"),"Monotributista");
  await expect(edit.locator(".points-of-sale-action")).not.toHaveAttribute("data-before-select");
  const editData = await edit.locator("form").evaluate(form=>Object.fromEntries(new FormData(form)));
  assert.equal(editData.condicionIva,"monotributista");
  await edit.getByRole("button",{name:"Guardar cambios",exact:true}).click();
  await expect(edit.getByRole("status")).toBeVisible();
  assert.equal(JSON.parse(writes.findLast(write=>write.method==="PATCH").body).condicionIva,"monotributista");

  await page.goto("http://127.0.0.1:4179/invoices");
  const invoiceCompany = page.getByRole("combobox",{name:"Empresa emisora"});
  await expect(invoiceCompany).toContainText(companies[0].razonSocial);
  const changedFetch = page.waitForRequest(request=>request.url().includes(`/api/comprobantes?empresaId=${companies[1].id}`));
  await choose(invoiceCompany,companies[1].razonSocial);
  await changedFetch;

  await page.goto("http://127.0.0.1:4179/review");
  await choose(page.getByRole("combobox",{name:"Filtrar por lote"}),"Lote visual");
  assert.ok(page.url().includes(`batch=${batchFixtures[0].id}`));
  await choose(page.getByRole("combobox",{name:"Filtrar por lote"}),"Todos los lotes");
  assert.equal(new URL(page.url()).searchParams.has("batch"),false);
  await choose(page.getByRole("combobox",{name:"Empresa emisora"}),companies[1].razonSocial);
  assert.ok(page.url().includes(`company=${companies[1].id}`));
  await page.goto("http://127.0.0.1:4179/review");
  await page.getByRole("button",{name:"Editar datos",exact:true}).click();
  await choose(page.getByRole("combobox",{name:"Modo de destinatario"}),"Consumidor Final");
  await expect(page.getByRole("textbox",{name:"CUIT del destinatario"})).toHaveCount(0);
  await choose(page.getByRole("combobox",{name:"Modo de destinatario"}),"Facturar a un CUIT");
  await expect(page.getByRole("textbox",{name:"CUIT del destinatario"})).toHaveValue("");
  await choose(page.getByRole("combobox",{name:"IVA de venta (productos gravados)"}),"Seleccione la alícuota");
  await page.getByRole("button",{name:"Guardar correcciones",exact:true}).click();
  await expect(page.getByRole("button",{name:"Editar datos",exact:true})).toBeVisible();
  const correction = JSON.parse(writes.findLast(write=>write.path.endsWith("/corrections")).body);
  assert.equal(correction.taxRate,null);
  assert.equal(correction.cuit,"");
  await page.goto("http://127.0.0.1:4179/");
  await choose(page.getByRole("combobox",{name:"Empresa emisora"}),`${companies[0].razonSocial} · CUIT ${companies[0].cuit}`);
  await choose(page.getByRole("combobox",{name:"Destino de la carga"}),"Agregar archivos a uno abierto");
  await choose(page.getByRole("combobox",{name:"Lote abierto"}),"Lote visual");
  await choose(page.getByRole("combobox",{name:"Empresa emisora"}),`${companies[1].razonSocial} · CUIT ${companies[1].cuit}`);
  await expect(page.getByRole("combobox",{name:"Lote abierto"})).toContainText("Seleccioná un lote");
  await expect(page.locator('select[name="batchId"]')).toHaveValue("");
  console.log("PASS all 14 select consumers: upload, review filters and editable mode/tax, emission conversions, client create/reset/edit and invoices async selection");
  assert.equal(externalRequests.length, 0);
  assert.deepEqual(browserErrors, []);
  console.log("PASS queue classification, fiscal locks, failed-action retention, save without approval, review/reject/approve advancement, deletion navigation and original-ticket link");
  console.log("PASS review draft retention, separate approval, readable deletion dialog, cancellation and zero live fiscal writes");
  console.log(`PASS isolated browser checks; screenshots: ${output}`);
  }
} finally {
  await browser?.close();
  await server.close();
  await rm(scratch, {recursive:true,force:true});
}
