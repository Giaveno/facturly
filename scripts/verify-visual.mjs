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
  invoiceStatus: ["PENDING","REVIEWED","PENDING","EMITTED","REJECTED","QUEUED","EMIT_ERROR","PENDING","REVIEWED","REVIEWED","PENDING"][index], cuit: "30710145764", cuitSource: "manual",
  fields: { name: `Destinatario de prueba ${index + 1}`, date: "2026-10-28", amount: 18450000 },
  confidence: {}, manualFields: [], blocked: false, failed: index === 7, error: index === 7 ? "Fallo OCR sintético" : null, flagged: false,
}));
const batchFixtures = [
  { id: fixtureId(2, 0), name: "Lote visual", clientId: companies[0].id, company: companies[0].razonSocial, createdAt: "2026-10-28T12:00:00Z", closedAt: null, closed: false, ticketCount: 10, counts: { ready: 0, pending: 2, reviewed: 3, processing: 1, problems: 2, rejected: 1, history: 1 } },
  { id: fixtureId(2, 1), name: "Lote terminado", clientId: companies[0].id, company: companies[0].razonSocial, createdAt: "2026-10-27T12:00:00Z", closedAt: null, closed: false, ticketCount: 1, counts: { ready: 0, pending: 0, reviewed: 0, processing: 0, problems: 0, rejected: 1, history: 0 } },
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
  ["@/adapters/arca/emissions", 'export const readEmissionsEnabled = () => false; export function assertEmissionConfiguration() { throw new Error("Emissions are disabled in visual tests"); }'],
  ["@/lib/db/client", "export const getDb = () => ({transaction: run => run({})});"],
  ["@/lib/auth/session", "export const requireAccountantSession = async () => ({});"],
  ["@/lib/reports/ledger", `
    export const recentBatches = () => Object.assign(${JSON.stringify(batchFixtures)}, {limit(count) { return this.slice(0, count); }});
    export const salesLedger = async () => Array.from({length:26}, (_, index) => ({
      fiscalKey:String(index), date:"2026-10-22", currency:"PES", documentType:6, documentNumber:index+1,
      pointOfSale:3, signedTotalCentavos:12100, vat:2100, net:10000, issuerCuit:"30710145764",
      detail:{ name:"Destinatario de prueba", recipient:"20123456789", docType:80, rate:21, condition:1 },
    }));
  `],
  ["@/lib/dashboard/activity", 'export const getDashboardActivity = async () => ({ status:"ready", events:[] });'],
  ["@/lib/dashboard/service", `
    import {aggregateDashboard} from "/src/lib/dashboard/aggregate.ts";
    import {salesLedger} from "@/lib/reports/ledger";
    export const getPortfolioDashboard = async () => ({
      status:"ready", asOf:"2026-10-28", clients:[{client:${JSON.stringify(companies[0])},warnings:[],
      metrics:aggregateDashboard(await salesLedger(), [], "2026-10-28"), sources:null, imports:[]}]
    });
  `],
  ["@/lib/batch-pdf/candidates", `export const listBatchIdsWithPdfs = async () => ["${batchFixtures[0].id}"];`],
  ["@/lib/clients/clients", `export const listClients = async () => ${JSON.stringify(companies)};`],
  ["@/lib/credentials/service", "export const getCredentialInfo = async () => null;"],
  ["@/lib/review/read-model", `export const listReviewInvoices = async () => ${JSON.stringify(reviewRows)};`],
  ["@/lib/review/pagination", `
    import { reviewQueue } from "/src/app/(app)/review/workbench-state.ts";
    import { emptyReviewCounts } from "/src/lib/review/queue.ts";
    export async function countDashboardReview() { return {pending:2, reviewed:3, extractionFailed:1, approved:1}; }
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
  ["@/lib/invoices/read-model", `export const listIssuedInvoices = async () => []; export const countApprovedComprobantes = async () => 1; export const listComprobanteTickets = async () => (${JSON.stringify({[fixtureId(7,0)]:reviewRows[3].rowId})}); export const listComprobanteBatches = async () => (${JSON.stringify({[fixtureId(7,0)]:{id:batchFixtures[0].id,name:"Lote visual"}})});`],
  ["@/lib/invoices/reconciliation", "export const listReservedAttempts = async () => [];"],
  ["next/navigation", "export const usePathname = () => window.location.pathname; export const useSearchParams = () => new URLSearchParams(window.location.search); export const useRouter = () => ({ refresh() { void window.__render(); }, push(href) { history.pushState({}, '', href); void window.__render(); }, replace(href) { history.replaceState({}, '', href); void window.__render(); } });"],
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
  define: { "process.env": JSON.stringify({ ARCA_ENV: "homologacion", EMISSIONS_ENABLED: "false", NODE_ENV: "development" }) },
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
    if (request.method() === "POST" && url.pathname.endsWith("/approve") && request.postDataJSON().preview === true) {
      return route.fulfill({json:{recipientCondition:"ri"}});
    }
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
    const toolbar = page.getByRole("form", { name: "Controles de importación" });
    const previewButton = toolbar.getByRole("button", { name: /Generar vista previa|Validando Excel/ });
    const file = toolbar.getByLabel("Seleccionar Excel de ventas");
    const issuer = toolbar.getByRole("combobox", { name: "Empresa emisora" });
    const dialog = page.getByRole("dialog");
    const confirm = dialog.getByRole("button", { name: "Confirmar y aprobar" });
    const retry = dialog.getByRole("button", { name: "Reintentar validación" });
    const close = dialog.getByRole("button", { name: "Cerrar vista previa" });
    const summary = dialog.getByLabel("Resumen de la vista previa");
    await expect(previewButton).toBeDisabled();
    await expect(file).toBeDisabled();
    await expect(dialog).toHaveCount(0);
    await expect(page.locator("main aside").filter({hasText:"Ventas nuevas"})).toHaveCount(1);
    const rules = toolbar.locator("details").filter({hasText:"Reglas de la plantilla"});
    await expect(rules).not.toHaveAttribute("open", "");
    await rules.locator("summary").click();
    await expect(rules).toHaveAttribute("open", "");
    await expect(rules).toContainText("Vencimiento de pago");
    await rules.locator("summary").click();
    await choose(issuer, companies[0].razonSocial + " · CUIT " + companies[0].cuit);
    const template = toolbar.getByRole("link", { name: "Descargar plantilla XLSX" });
    await expect(template).toHaveAttribute("href", "/api/invoice-import/template?clientId=" + companies[0].id);
    const download = page.waitForEvent("download");
    await template.click();
    assert.equal((await download).suggestedFilename(), "synthetic-template.xlsx");
    const boxes = await Promise.all([issuer,template,toolbar.locator('label[for="invoice-file"]'),previewButton].map(control => control.boundingBox()));
    for (const [i,box] of boxes.entries()) {
      assert.ok(box && box.width >= 44 && box.height >= 36 && box.x >= 0 && box.x + box.width <= width + 1, JSON.stringify(box));
      if (i) assert.ok(box.y >= boxes[i-1].y + boxes[i-1].height - 1);
    }
    await template.focus();
    await page.keyboard.press("Tab");
    await page.keyboard.press("Shift+Tab");
    await expect(template).toBeFocused();
    await page.screenshot({ path: path.join(output, `import-empty-focus-${width}.png`), fullPage: true });
    const upload = { name: "synthetic.xlsx", mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", buffer: Buffer.from("synthetic workbook, never parsed on server") };
    const previewKey = "POST /api/invoice-import/preview";
    const confirmKey = "POST /api/invoice-import/confirm";
    const preview = data => actionResponses.set(previewKey, { status: 200, json: { ...syntheticPreview, selection:{version:1,excludedRows:[]}, expectedConditions:{}, registry:{}, ...data } });
    async function openPreview(data) {
      if (await dialog.isVisible()) await close.click();
      preview(data);
      await file.setInputFiles(upload);
      await previewButton.click();
      await expect(dialog).toBeVisible();
    }
    preview({ errors: [{ row: 3, header: "Referencia", message: "Referencia duplicada sintética" }] });
    await file.setInputFiles(upload);
    const releasePreview = holdResponse(previewKey);
    await previewButton.click();
    await expect(previewButton).toBeDisabled();
    await expect(previewButton).toHaveAttribute("aria-busy","true");
    await expect(issuer).toBeDisabled();
    await expect(file).toBeDisabled();
    await page.screenshot({path:path.join(output,`import-loading-${width}.png`),fullPage:true});
    releasePreview();
    const row = n => dialog.locator('[data-import-row="'+n+'"]');
    await expect(row(3)).toContainText("Referencia duplicada sintética");
    await expect(confirm).toBeDisabled();
    await dialog.locator("summary").filter({hasText:"1 problema"}).click();
    await expect(dialog.getByRole("region",{name:"Problemas de la importación"})).toContainText("Referencia duplicada sintética");
    await dialog.getByRole("button",{name:"Ir a fila 3"}).click();
    await page.screenshot({path:path.join(output,`import-error-${width}.png`),fullPage:true});
    await openPreview({rows:[{...syntheticRow,disposition:"conflict"}]});
    await expect(row(3)).toContainText("Referencia registrada con otros datos");
    await expect(confirm).toBeDisabled();
    const second = {...syntheticDraft,row:4,externalReference:"DEMO-002"};
    const both = {drafts:[syntheticDraft,second],originalDrafts:[syntheticDraft,second],rows:[syntheticRow,{...syntheticRow,row:4,externalReference:second.externalReference,disposition:"matched"}]};
    await openPreview(both);
    await expect(summary).toContainText("2 incluidas");
    await expect(summary).toContainText("Ya registradas");
    await expect(row(4)).toContainText("Ya registrada");
    await expect(row(4).getByRole("button",{name:/^Editar/})).toHaveCount(0);
    await expect(confirm).toBeEnabled();
    const invalid = {...second,description:"",total:"invalid"};
    const corrected = {...both,originalDrafts:[syntheticDraft,invalid],rows:[syntheticRow,{...both.rows[1],disposition:"new"}]};
    await openPreview({...corrected,rows:[syntheticRow],errors:[{row:4,field:"total",header:"Total",message:"Total inválido sintético"}]});
    const edit = (label,n=3) => row(n).getByRole("button",{name:"Editar "+label+" de fila "+n,exact:true});
    function multipart(write, field) {
      const part = write.body.split('name="'+field+'"\r\n\r\n')[1];
      assert.ok(part);
      return JSON.parse(part.split("\r\n")[0]);
    }
    const overrides = { version:1, rows:[{row:4,fields:{}}] };
    async function change(label,field,value,n=3,option=null) {
      await edit(label,n).click();
      await expect(page.locator('[role="dialog"] button').filter({hasText:"Confirmar y aprobar"})).toBeDisabled();
      if (!overrides.rows.some(r=>r.row===n)) overrides.rows.unshift({row:n,fields:{}});
      const fields = overrides.rows.find(r=>r.row===n).fields;
      fields[field]=value;
      if (field==="quantity") fields.total="85000.00";
      preview({...corrected,overrides});
      const response = page.waitForResponse(r=>r.url().includes("/api/invoice-import/preview"));
      if (option) await page.getByRole("option",{name:option,exact:true}).click();
      else {
        const input = dialog.getByLabel(label+" de fila "+n,{exact:true}).filter({visible:true});
        if (field==="total") await expect(input).toHaveValue("invalid");
        await input.fill(value);
        await input.press("Enter");
      }
      await response;
      await expect(edit(label,n)).toBeEnabled();
      assert.deepEqual(multipart(writes.at(-1),"overrides"),overrides);
    }
    await change("Total (pesos)","total","85000.00",4);
    await change("Descripción","description","Corrección original inválida",4);
    await edit("Descripción").click();
    const description = dialog.getByRole("textbox",{name:"Descripción de fila 3"});
    await description.fill("Cambio cancelado");
    await expect(description).toBeFocused();
    await page.screenshot({path:path.join(output,`import-editor-${width}.png`),fullPage:true});
    await description.press("Escape");
    await expect(edit("Descripción")).toHaveText(syntheticDraft.description);
    await change("Descripción","description","Servicio corregido");
    await change("Cantidad","quantity","");
    await change("Modo de destinatario","recipientMode","identified",3,"Identificado");
    await change("Nombre del destinatario","recipientName","Destinatario sintético");
    await change("CUIT del destinatario","recipientCuit","20123456786");
    await row(3).locator("summary").click();
    await change("Alícuota IVA","taxRate","21",3,"21%");
    await change("Concepto","concept","1",3,"Productos");
    await change("Servicio desde","serviceFrom","");
    await change("Servicio hasta","serviceTo","");
    await change("Vencimiento de pago","paymentDue","");
    await change("Concepto","concept","2",3,"Servicios");
    await change("Servicio desde","serviceFrom","2026-06-01");
    await change("Servicio hasta","serviceTo","2026-06-30");
    await change("Vencimiento de pago","paymentDue","2026-07-10");
    await row(3).locator("summary").click();
    actionResponses.set(confirmKey,{status:409,json:{error:"El archivo cambió. Genere una nueva vista previa."}});
    await confirm.click();
    await expect(confirm).toBeDisabled();
    assert.deepEqual(multipart(writes.at(-1),"overrides"),overrides);
    await dialog.locator("summary").filter({hasText:"1 problema"}).click();
    await expect(dialog.getByRole("region",{name:"Problemas de la importación"})).toContainText("El archivo cambió");
    actionResponses.set(previewKey,{status:503,json:{error:"Fallo transitorio sintético"}});
    await retry.click();
    await expect(dialog.getByText(/Fallo transitorio sintético/)).toContainText("Sus cambios se conservaron");
    await expect(edit("Descripción")).toHaveText("Servicio corregido");
    preview({...corrected,overrides});
    const releaseEdited=holdResponse(previewKey);
    await retry.click();
    await expect(confirm).toBeDisabled();
    await expect(edit("Descripción")).toBeDisabled();
    releaseEdited();
    await expect(confirm).toBeEnabled();
    const reviewHref="/review?batch=synthetic-import&status=ready";
    async function approve(approvedCount,repeated=false) {
      actionResponses.set(confirmKey,{status:200,json:{reviewHref,approvedCount,reviewedCount:0,repeated,receipt:{matchedCount:repeated?1:0}}});
      const before=writes.length;
      const release=holdResponse(confirmKey);
      await confirm.click();
      await expect(confirm).toBeDisabled();
      await expect(confirm).toHaveAttribute("aria-busy","true");
      await confirm.evaluate(element=>element.click());
      release();
      await expect(page.getByText(repeated ? /No se agregaron ventas/ : new RegExp(approvedCount+" aprobadas para emitir"))).toBeVisible();
      await expect(page.getByRole("link",{name:"Ver facturas pendientes de emisión"})).toHaveAttribute("href",reviewHref);
      assert.equal(writes.length,before+1);
      assert.equal(multipart(writes.at(-1),"confirmed"),true);
      assert.ok(writes.at(-1).body.includes("synthetic-binding"));
      await expect(previewButton).toBeDisabled();
    }
    await approve(2);
    assert.deepEqual(multipart(writes.at(-1),"overrides"),overrides);
    await openPreview({});
    await page.screenshot({path:path.join(output,`import-preview-${width}.png`),fullPage:true});
    const region=dialog.getByRole("region",{name:/Vista previa completa/});
    if (width===390) {
      await region.evaluate(el=>el.scrollLeft=0);
      await region.focus();
      await region.press("ArrowRight");
      await expect.poll(()=>region.evaluate(el=>el.scrollLeft)).toBeGreaterThan(0);
    }
    await close.click();
    await file.setInputFiles({...upload,name:"synthetic-changed.xlsx"});
    await expect(page.getByText("Reabrir vista previa")).toHaveCount(0);
    await previewButton.click();
    await expect(confirm).toBeEnabled();
    await close.click();
    await choose(issuer,companies[1].razonSocial+" · CUIT "+companies[1].cuit);
    await page.getByRole("button",{name:"Descartar y cambiar"}).click();
    await expect(previewButton).toBeDisabled();
    await expect(page.getByText("Reabrir vista previa")).toHaveCount(0);
    await file.setInputFiles({...upload,name:"synthetic-changed.xlsx"});
    await previewButton.click();
    await approve(1);
    assert.ok(writes.at(-1).body.includes('filename="synthetic-changed.xlsx"'));
    await page.screenshot({path:path.join(output,`import-success-${width}.png`),fullPage:true});
    await openPreview({});
    await approve(0,true);
    await page.goto("http://127.0.0.1:4179/invoices");
    async function checkReport(label, params) {
      const button = page.getByRole("button", {name:label,exact:true});
      const key = "GET /api/reports";
      actionResponses.set(key,{status:409,json:{error:"Invalid fiscal records"}});
      await button.click();
      await expect(page.getByRole("alert").filter({hasText:"datos fiscales inconsistentes"})).toBeVisible();
      actionResponses.set(key,{status:200,contentType:"application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",headers:{"content-disposition":'attachment; filename="reporte.xlsx"'},body:"synthetic workbook"});
      const request = page.waitForRequest(r=>new URL(r.url()).pathname==="/api/reports");
      const saved = page.waitForEvent("download");
      await button.click();
      assert.deepEqual(Object.fromEntries(new URL((await request).url()).searchParams),params);
      assert.equal((await saved).suggestedFilename(),"reporte.xlsx");
      await expect(button).toBeEnabled();
    }
    await page.getByLabel("Mes del informe").fill("2026-04");
    await checkReport("Resumen mensual",{companyId:companies[0].id,month:"2026-04"});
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
      assert.ok(box && box.height >= (width === 390 ? 44 : 35) && box.width >= 44);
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
    await page.goto("http://127.0.0.1:4179/batches");
    await checkReport("Excel del lote",{batchId:batchFixtures[0].id});
    console.log("PASS monthly and batch downloads, query scope and conflict recovery",width);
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
    assert.ok(consultBox && consultBox.height >= (width === 390 ? 44 : 35) && consultBox.width >= 44);
    actionResponses.set("POST /api/invoices/synthetic-eligible/consult", { status: 409, json: { code: "environment" } });
    await consult.first().click();
    await expect(page.getByRole("status").first()).toContainText("No se consultó ARCA");
    await expect(consult.first()).toBeDisabled();
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1), false);
    await page.screenshot({ path: path.join(output, `invoice-reservations-${width}.png`), fullPage: true });
    console.log(`PASS import form and inline dialog editing, collapsed rules, actual disposition/error summaries, focus, fake download, errors/conflict, file/client invalidation, 409, bound single confirmation and pending issuance; invoice links, eligibility, fake verify and consultation ${width}px`);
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

  const fiscalGet = "GET /api/control-fiscal";
  const fiscalPost = "POST /api/control-fiscal";
  const fiscal = {
    environment: "homologacion", checkedAt: "2026-12-10T13:30:00Z", expires: "2026-12-18T13:30:00Z",
    companies: companies.map(({ id, razonSocial }) => ({ id, name: razonSocial })),
    alerts: [
      { code: "pending", severity: "critical", message: "Hay comprobantes pendientes de verificación." },
      { code: "expiry", severity: "warning", message: "El certificado vence en 8 días." },
    ],
  };
  actionResponses.set(fiscalGet, { status: 503, json: { error: "Consulta no disponible" } });
  const releaseCheck = holdResponse(fiscalGet);
  await page.goto("http://127.0.0.1:4179/control-fiscal");
  const control = page.locator("main.page-content");
  await expect(control.getByRole("status")).toContainText("Consultando");
  releaseCheck();
  await expect(control.getByRole("alert")).toContainText("Consulta no disponible");
  actionResponses.set(fiscalGet, { status: 200, json: { ...fiscal, companies: [], alerts: [] } });
  await control.getByRole("button", { name: "Reintentar" }).click();
  await expect(control.getByText("Sin alertas locales pendientes")).toBeVisible();
  await expect(control.getByText("No hay empresas disponibles")).toBeVisible();
  await expect(control.locator("form")).toHaveCount(0);
  actionResponses.set(fiscalGet, { status: 200, json: fiscal });

  async function checkDebitPreview(width) {
    const previousWrites = writes.length;
    const form = control.locator("form");
    await form.getByRole("combobox", { name: "Empresa emisora" }).click();
    await page.getByRole("option", { name: companies[0].razonSocial }).click();
    await form.getByRole("combobox", { name: "Factura original" }).click();
    await page.getByRole("option", { name: "Factura A" }).click();
    const fields = { point: "3", number: "1842", eventDate: "2026-12-10", amount: "121", reason: "Diferencia de precio" };
    for (const [name, value] of Object.entries(fields)) await form.locator("[name=" + name + "]").fill(value);
    const submit = form.getByRole("button", { name: "Ver nota sin emitir" });
    actionResponses.set(fiscalPost, { status: 422, json: { error: "Factura no encontrada" } });
    const releasePreview = holdResponse(fiscalPost);
    await submit.click();
    await expect(form.getByRole("button", { name: "Validando…" })).toBeDisabled();
    releasePreview();
    await expect(control.getByRole("alert")).toContainText("Factura no encontrada");
    assert.deepEqual(JSON.parse(writes.at(-1).body), { ...fields, company: companies[0].id, type: 1, point: 3, number: 1842 });
    actionResponses.set(fiscalPost, { status: 200, json: {
      environment: fiscal.environment, issuer: companies[0].razonSocial, type: 2, original: { point: 3, number: 1842 },
      eventDate: fields.eventDate, date: fields.eventDate, reason: fields.reason, net: 10000, iva: 2100, total: 12100, rate: 21,
    } });
    await submit.click();
    await expect(control.getByRole("status")).toContainText("Sin validez fiscal");
    await expect(control.getByRole("status")).toContainText("121,00");
    assert.ok(await control.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
    assert.deepEqual(writes.splice(previousWrites).map(write => write.method + " " + write.path), [fiscalPost, fiscalPost]);
    await page.evaluate(() => window.scrollTo({ top: 0, behavior: "instant" }));
    await page.screenshot({ path: path.join(output, `debit-preview-${width}.png`), fullPage: true });
    if (width === 1920) {
      const refresh = control.getByRole("button", { name: "Actualizar" });
      actionResponses.set(fiscalGet, { status: 200, json: { ...fiscal, companies: [] } });
      await refresh.click();
      await expect(control.getByText("No hay empresas disponibles")).toBeVisible();
      actionResponses.set(fiscalGet, { status: 200, json: fiscal });
      await refresh.click();
      await expect(form.locator("[name=amount]")).toHaveValue("");
    } else {
      await form.locator("[name=amount]").fill("122");
    }
    await expect(control.getByText(/Sin validez fiscal/)).toHaveCount(0);
  }

  for (const [width,height] of [[1920,1080],[1440,900],[1366,768],[1280,720],[1024,768],[820,1180],[768,1024],[430,932],[390,844],[360,800]]) {
    await page.setViewportSize({ width, height });
    for (const route of ["/", "/batches", "/review", "/clients", "/invoices", "/credentials", "/cuit-lookup", "/emission", "/login", "/invoice-import", "/reports", "/dashboard", "/control-fiscal"]) {
      const scope = route === "/reports" || route === "/dashboard" ? "?company=" + companies[0].id : "";
      await page.goto(`http://127.0.0.1:4179${route}${scope}`);
      await page.locator("h1").waitFor();
      await page.keyboard.press("Tab");
      assert.ok(await page.evaluate(() => document.activeElement !== document.body && document.activeElement.matches(":focus-visible")), "Keyboard focus " + route);
      if (route === "/control-fiscal") {
        await expect(control.getByText("Prioridad alta")).toBeVisible();
        await expect(control.getByText("Aviso", { exact: true })).toBeVisible();
      }
      if (route === "/reports") {
        const table = page.getByRole("region", {name:"Historial de ventas"});
        await expect(table.locator("tbody tr")).toHaveCount(25);
        await expect(page.getByRole("region", {name:"Ventas", exact:true})).toContainText("3.146,00");
        await table.locator("summary").first().focus();
        await page.keyboard.press("Enter");
        await expect(table.getByText(/CUIT emisor/).first()).toBeVisible();
        await page.keyboard.press("Enter");
        await page.getByRole("link", {name:"Siguiente",exact:true}).click();
        await expect(table.locator("tbody tr")).toHaveCount(1);
        await page.getByRole("link", {name:"Anterior",exact:true}).click();
        await expect(table.locator("tbody tr")).toHaveCount(25);
      }
      if (route === "/dashboard") await expect(page.getByRole("region", {name:"Comparación mensual"})).toContainText("3.146,00");
      if (route === "/invoices") await page.getByText("Anular / Nota de crédito").waitFor();
      if (route === "/review") {
        await expect(page.locator(".review-original")).toBeVisible();
        await expect(page.getByRole("button", { name: "Ampliar imagen", exact: true })).toBeEnabled();
        await page.getByText("Imagen original · 100 % · 0°").waitFor();
        if (width <= 1120) {
          assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1), false, `Horizontal image-view overflow at ${width}px`);
          await page.screenshot({ path: path.join(output, `review-image-${width}.png`), fullPage: true });
          await page.locator(".review-details").scrollIntoViewIfNeeded();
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
      if (route === "/control-fiscal") await checkDebitPreview(width);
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
  await page.getByRole("heading", { name: "Empresas", exact: true }).waitFor();
  assert.equal(await page.getByRole("dialog").isVisible(), false);
  console.log("PASS mobile navigation, Escape, focus restoration and destination");

  await page.goto("http://127.0.0.1:4179/");
  const submit = page.getByRole("button", { name: "Guardar comprobantes", exact: true });
  assert.equal(await submit.isDisabled(), true);
  const issuer = page.getByRole("combobox", {name:"Empresa emisora"});
  await choose(issuer, `${companies[0].razonSocial} · CUIT ${companies[0].cuit}`);
  const input = page.getByLabel("Fotos de comprobantes", { exact: true });
  await input.setInputFiles([
    { name: "synthetic-one.png", mimeType: "image/png", buffer: Buffer.from("synthetic image one") },
    { name: "synthetic-two.webp", mimeType: "image/webp", buffer: Buffer.from("synthetic image two") },
  ]);
  await page.getByRole("button", { name: "Quitar synthetic-one.png", exact: true }).click();
  await page.getByRole("button", { name: "Vaciar selección", exact: true }).click();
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
  await expect(page.getByRole("link", { name: /Ver registros de Lote visual/ }).first()).toHaveAttribute("href", `/review?batch=${batchFixtures[0].id}`);
  await expect(page.getByRole("button", { name: "Cerrar lote", exact: true }).first()).toBeDisabled();
  page.once("dialog", dialog => dialog.accept("Nombre visual"));
  actionResponses.set("POST /api/batches", { status: 200, json: { ok: true } });
  await page.getByRole("button", { name: "Renombrar lote Lote visual", exact: true }).first().click();
  await expect(page.getByRole("status").filter({hasText:"Nombre actualizado"})).toHaveText("Nombre actualizado.");
  page.once("dialog", dialog => dialog.accept());
  await page.getByRole("button", { name: "Cerrar lote", exact: true }).last().click();
  await expect(page.getByRole("status").filter({hasText:"Lote cerrado"})).toContainText("Lote cerrado");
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
  await page.getByRole("dialog", { name: "Aprobar y dejar pendiente de facturar" }).waitFor();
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
  const approveButton = page.getByRole("button", { name: "Confirmar aprobación", exact: true });
  await expect(approveButton).toBeDisabled();
  await page.getByRole("button",{name:"Consultar condición del destinatario"}).click();
  await expect(approveButton).toBeEnabled();
  assert.equal(JSON.parse(writes.at(-1).body).preview, true);
  await approveButton.click();
  await expect(page.locator('.queue-item[aria-pressed="true"]')).toContainText("Destinatario de prueba 10");
  const approvals = writes.filter(write => write.path.endsWith("/approve")).map(write => JSON.parse(write.body));
  assert.equal(approvals.length, 2);
  assert.notEqual(approvals[1].preview, true);
  assert.equal(approvals[1].recipientCondition, "ri");
  assert.deepEqual(approvals[1].expected, approvals[0].expected);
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
  await expect(emission.getByRole("status")).toHaveAttribute("data-kind","error");
  await expect(emission.getByRole("status")).toHaveText("No action is executed by the isolated visual check");
  const emissionWrite = writes.findLast(write=>write.path==="/api/comprobantes"&&write.method==="POST");
  const fiscalPayload = JSON.parse(emissionWrite.body);
  assert.equal(fiscalPayload.empresaId,companies[1].id);
  assert.equal(fiscalPayload.cbteTipo,11);
  assert.equal(fiscalPayload.concepto,2);
  assert.equal(fiscalPayload.items[0].alicuota,10.5);
  assert.equal(fiscalPayload.importeIvaCentavos,1050);

  await page.goto("http://127.0.0.1:4179/clients");
  await page.getByRole("link",{name:"Agregar empresa",exact:true}).click();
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
  await expect(page.getByRole("combobox",{name:"Destino de la carga"})).toContainText("Crear un lote");
  await expect(page.locator('select[name="batchId"]')).toHaveCount(0);
  await choose(page.getByRole("combobox",{name:"Destino de la carga"}),"Agregar archivos a uno abierto");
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
