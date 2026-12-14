import assert from "node:assert/strict";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createServer } from "vite";
import { chromium, expect } from "@playwright/test";

const prepareOnly = process.argv.includes("--prepare-only");
const traceDirtyBack = process.argv.includes("--trace-dirty-back");
const dirtyBackOnly = process.argv.includes("--dirty-back-only");
const focalDirtyBack = traceDirtyBack || dirtyBackOnly;
const root = fileURLToPath(new URL("../", import.meta.url));
const artifactRoot = path.join(root, "test-results", "company-context");
await mkdir(artifactRoot, { recursive: true });
const artifacts = await mkdtemp(path.join(artifactRoot, "run-"));
const scratch = await mkdtemp(path.join(tmpdir(), "facturly-company-context-"));
const origin = "http://127.0.0.1:4193";
const a = "11111111-1111-4111-8111-111111111111";
const b = "22222222-2222-4222-8222-222222222222";
const companies = [{ id: a, razonSocial: "Empresa A sintética", cuit: "20123456786" }, { id: b, razonSocial: "Empresa B sintética", cuit: "20123456786" }];
const dependencies = ["react", "react-dom", "react-dom/client", "react/jsx-runtime", "react/jsx-dev-runtime", "lucide-react", "radix-ui", "class-variance-authority", "cn"];
const evidence = { phase: "preparation", outcome: "pending", casesStarted: 0, casesCompleted: 0, dependencies, runtimeExports: [], emittedRuntimeBinding: "", httpReadiness: [], modules: [], requests: [], blocked: [], errors: [], moduleFailures: [], screenshots: [] };
evidence.trace = { enabled: traceDirtyBack, mode: "synthetic-router-not-real-Next", markers: [], events: [] };
evidence.focalDirtyBack = focalDirtyBack;
evidence.dirtyBackSteps = [];
evidence.scratch = scratch;
const tracePrelude = `const fixtureTrace = (phase: string, detail: unknown) => globalThis.dispatchEvent(new CustomEvent('fixture:trace', { detail: { phase, detail } }));\n`;
function instrumentTrace(source, id) {
  const filename = id.split("?")[0].replaceAll("\\\\", "/");
  const patches = filename.endsWith("/src/app/(app)/company-context.tsx") ? [
    ['useEffect(() => register?.({ dirty, blocked, clear }), [register, dirty, blocked, clear]);', 'useEffect(() => { fixtureTrace("guard.effect", { dirty, blocked, registered: !!register }); const cleanup = register?.({ dirty, blocked, clear }); return () => { fixtureTrace("guard.effect.cleanup", { dirty, blocked }); cleanup?.(); }; }, [register, dirty, blocked, clear]);'],
    ['guard.current = value; return () => { if (guard.current === value) guard.current = null; };', 'fixtureTrace("guard.register", { dirty: value.dirty, blocked: value.blocked }); guard.current = value; return () => { fixtureTrace("guard.cleanup", { dirty: value.dirty, blocked: value.blocked, current: guard.current === value }); if (guard.current === value) guard.current = null; };'],
    ['const result = transitionCompanyNavigation(currentNavigation.current, event);', 'fixtureTrace("provider.dispatch", { event, current: currentNavigation.current, guard: guard.current && { dirty: guard.current.dirty, blocked: guard.current.blocked }, restoring: restoring.current, allowedTraversal: allowedTraversal.current, historyState: window.history.state }); const result = transitionCompanyNavigation(currentNavigation.current, event); fixtureTrace("provider.result", { event, result, unchanged: result.state === currentNavigation.current });'],
    ['if (result.clearTemporary) guard.current?.clear();', 'if (result.clearTemporary) { fixtureTrace("provider.clear", { hasGuard: !!guard.current }); guard.current?.clear(); }'],
    ['const effect = result.navigation;', 'const effect = result.navigation; fixtureTrace("provider.navigation.effect", { event, effect, restoring: restoring.current, allowedTraversal: allowedTraversal.current });'],
    ['function captureHistory(event: PopStateEvent) {', 'function captureHistory(event: PopStateEvent) { fixtureTrace("provider.captureHistory", { href: window.location.pathname + window.location.search, historyState: event.state, restoring: restoring.current, allowedTraversal: allowedTraversal.current, guard: guard.current && { dirty: guard.current.dirty, blocked: guard.current.blocked }, navigation: currentNavigation.current });'],
    ['if (restoring.current === href) {', 'if (restoring.current === href) { fixtureTrace("provider.history.restoring-consumed", { href });'],
    ['if (allowedTraversal.current === href) {', 'if (allowedTraversal.current === href) { fixtureTrace("provider.history.allowed-consumed", { href });'],
    ['if (!guard.current?.dirty && !guard.current?.blocked && !currentNavigation.current.pending && !restoring.current) return;', 'if (!guard.current?.dirty && !guard.current?.blocked && !currentNavigation.current.pending && !restoring.current) { fixtureTrace("provider.history.unguarded", { href }); return; }'],
    ['const validatedPreference: CompanyPreference', 'fixtureTrace("provider.render", { url, navigation, historyRestoring, selected, open: pending !== null, restoring: restoring.current, allowedTraversal: allowedTraversal.current }); const validatedPreference: CompanyPreference'],
    ['onOpenChange={open => { if (!open)', 'onOpenChange={open => { fixtureTrace("dialog.onOpenChange", { open, reason: "Radix callback provides boolean only; correlate native input events", pending: currentNavigation.current.pending }); if (!open)'],
    ['onCloseAutoFocus={event => {', 'onCloseAutoFocus={event => { fixtureTrace("dialog.closeAutoFocus", { type: event.type });'],
  ] : filename.endsWith("/src/lib/company-context.ts") ? [
    ['const unchanged = { state, clearTemporary: false };', 'fixtureTrace("lib.transition.enter", { state, event }); const unchanged = { state, clearTemporary: false };'],
  ] : filename.endsWith("/src/app/upload-form.tsx") ? [
    ['requestVersion.current++;', 'fixtureTrace("upload.clearTemporary", { files: files.length, clientId }); requestVersion.current++;'],
    ['useCompanyGuard({ dirty: files.length > 0, blocked: submitting, clear: clearTemporary });', 'fixtureTrace("upload.render", { files: files.length, clientId, desiredClientId, submitting, batchMode, batchId }); useCompanyGuard({ dirty: files.length > 0, blocked: submitting, clear: clearTemporary });'],
    ['function addFiles(incoming: File[]) {', 'function addFiles(incoming: File[]) { fixtureTrace("upload.addFiles", { count: incoming.length, names: incoming.map(file => file.name) });'],
  ] : [];
  if (!patches.length) return null;
  for (const [before, after] of patches) {
    assert.equal(source.split(before).length, 2, `Trace anchor must match exactly once: ${filename}: ${before}`);
    source = source.replace(before, after);
  }
  evidence.trace.markers.push({ filename: path.relative(root, filename), anchors: patches.length, phase: "synthetic-vite-transform" });
  return tracePrelude + `fixtureTrace("source.loaded", { source: ${JSON.stringify(path.relative(root, filename))} });\n` + source;
}
const syntheticDraft = { row: 3, externalReference: "synthetic-company-context-3", date: "2026-11-03", recipientMode: "consumer_final", recipientName: "", recipientCuit: "", description: "Servicio sintético", concept: "2", quantity: "1", unitPrice: "12.34", total: "12.34", taxRate: "", serviceFrom: "2026-11-01", serviceTo: "2026-11-03", paymentDue: "2026-11-10" };
function syntheticPreview(clientId, overrides = { version: 1, rows: [] }, selection = { version: 1, excludedRows: [] }) {
  assert.ok([a, b].includes(clientId));
  assert.equal(overrides.version, 1);
  assert.ok(Array.isArray(overrides.rows));
  for (const edit of overrides.rows) {
    assert.equal(edit.row, 3);
    assert.ok(Object.entries(edit.fields).every(([key, value]) => key === "description" && typeof value === "string"));
  }
  assert.deepEqual(selection, { version: 1, excludedRows: [] });
  const draft = { ...syntheticDraft, ...overrides.rows.find(edit => edit.row === 3)?.fields };
  return { originalDrafts: [syntheticDraft], drafts: [draft], rows: [{ ...draft, totalCentavos: 1234, disposition: "new" }], errors: [], overrides, selection, binding: `synthetic-binding-${clientId}` };
}
let held;
let holdPreview = false;
let clientFailure = false;
const routerModule = `import React, {useSyncExternalStore} from 'react';
const trace = ${traceDirtyBack ? "(phase, detail) => window.dispatchEvent(new CustomEvent('fixture:trace', {detail:{phase,detail}}))" : "() => {}"};
trace('source.loaded', {source:'synthetic-router'});
const readLocation = () => location.pathname + location.search;
let committedUrl = readLocation();
const subscribe = listener => { const commit = event => { trace('router.commit', {event:event.type, href:readLocation(), previous:committedUrl, historyState:history.state}); committedUrl = readLocation(); listener(); }; window.addEventListener('popstate', commit); window.addEventListener('fixture:navigate', commit); return () => { window.removeEventListener('popstate',commit); window.removeEventListener('fixture:navigate',commit); }; };
const snapshot = () => committedUrl;
function locationHook() { return useSyncExternalStore(subscribe,snapshot,snapshot); }
export function navigate(href,replace=false) { trace('router.navigate.before', {href,replace,committedUrl,historyState:history.state}); history[replace?'replaceState':'pushState']({},'',href); committedUrl = readLocation(); window.dispatchEvent(new Event('fixture:navigate')); trace('router.navigate.after', {href,replace,committedUrl,historyState:history.state}); }
const router = { push: href => navigate(href), replace: href => navigate(href,true), refresh: () => {} };
export function useRouter() { return router; }
export function usePathname() { return new URL(locationHook(),'http://fixture.invalid').pathname; }
export function useSearchParams() { return new URL(locationHook(),'http://fixture.invalid').searchParams; }
export default function Link({children,onClick,...props}) { return React.createElement('a',{...props,onClick:event=>{onClick?.(event); if(!event.defaultPrevented&&event.button===0&&!event.ctrlKey&&!event.metaKey&&!event.shiftKey&&!event.altKey&&!props.download&&(!props.target||props.target==='_self')&&new URL(props.href,location.href).origin===location.origin){event.preventDefault();navigate(props.href);}}},children); }`;
const server = await createServer({
  configFile: false, root, envDir: scratch, cacheDir: path.join(scratch, "cache"), publicDir: false, logLevel: "error",
  resolve: { alias: { "@": path.join(root, "src") }, dedupe: ["react", "react-dom"] }, esbuild: { jsx: "automatic" }, define: { "process.env": "{}" },
  optimizeDeps: { noDiscovery: true, include: dependencies, needsInterop: ["react", "react-dom", "react-dom/client", "react/jsx-runtime", "react/jsx-dev-runtime"] },
  server: { host: "127.0.0.1", port: 4193, strictPort: true, fs: { deny: ["**/.env*", "**/*.{pem,key,crt}", "**/.git/**"] } },
  plugins: [{
    name: "isolated-company-context", enforce: "pre",
    resolveId(id) {
      if (["next/navigation", "next/link"].includes(id)) return "\0company-context:router";
      if (id === "./logout-button") return "\0company-context:logout";
      if (/(?:\/lib\/(?:db|auth|credentials)\/|\/auth$|\/adapters\/arca\/|\/api\/)/.test(id)) throw new Error(`Server import forbidden: ${id}`);
      return null;
    },
    load(id) {
      if (id === "\0company-context:router") return routerModule;
      if (id === "\0company-context:logout") return 'export default function LogoutButton(){return null;}';
      return null;
    },
    transform(source, id) {
      return traceDirtyBack ? instrumentTrace(source, id) : null;
    },
    configureServer(vite) {
      vite.middlewares.use(async (request, response, next) => {
        if (request.url?.startsWith("/api/")) { response.statusCode = 403; response.end("API blocked"); return; }
        if (!request.headers.accept?.includes("text/html")) return next();
        response.setHeader("Content-Type", "text/html");
        response.end(await vite.transformIndexHtml("/", '<!doctype html><html lang="es"><head><meta name="viewport" content="width=device-width, initial-scale=1"><title>Company context fixture</title></head><body><div id="root"></div><script type="module" src="/scripts/company-context-fixture.tsx"></script></body></html>'));
      });
    },
  }],
});
async function prepareFixture() {
  await server.environments.client.init();
  await server.environments.client.depsOptimizer?.init();
  await server.pluginContainer.buildStart({});
  const queue = ["/scripts/company-context-fixture.tsx", "/@vite/client"];
  const seen = new Set();
  while (queue.length) {
    const url = queue.shift();
    if (seen.has(url)) continue;
    assert.ok(seen.size < 128, "Fixture graph exceeded the bounded preparation module budget");
    seen.add(url);
    const result = await server.transformRequest(url);
    assert.ok(result, `Fixture module did not compile: ${url}`);
    evidence.modules.push(url);
    if (/\.tsx(?:\?|$)/.test(url)) assert.ok(!/from\s+["'][^"']*\/node_modules\/\.pnpm\/react@[^"']*jsx-dev-runtime/.test(result.code), `Unoptimized React development runtime in ${url}`);
    if (url === "/scripts/company-context-fixture.tsx") {
      evidence.emittedRuntimeBinding = result.code.split("\n").filter(line => line.includes("jsxDEV") || line.includes("react_jsx-dev-runtime")).slice(0, 2).join("\n");
      assert.match(evidence.emittedRuntimeBinding, /import\s+\w+\s+from\s+["'][^"']*react_jsx-dev-runtime\.js/);
      assert.match(evidence.emittedRuntimeBinding, /\["jsxDEV"\]/);
    }
    const fixtureModule = await server.moduleGraph.getModuleByUrl(url);
    for (const dependency of fixtureModule?.importedModules ?? []) queue.push(dependency.url);
  }
  assert.ok(evidence.modules.some(url => url.includes("company-context.tsx")), "Real provider was not compiled");
  assert.ok(evidence.modules.some(url => url.includes("import-form.tsx")), "Real import form was not compiled");
  const optimizer = server.environments.client.depsOptimizer;
  for (const [id, binding] of [["react/jsx-dev-runtime", "jsxDEV"], ["react/jsx-runtime", "jsx"]]) {
    const artifact = optimizer?.metadata.optimized[id];
    assert.ok(artifact, `Missing optimized dependency artifact: ${id}`);
    await artifact.processing;
    const runtime = await import(pathToFileURL(artifact.file).href);
    assert.equal(typeof runtime.default?.[binding], "function", `${id} must expose ${binding} through the emitted Vite CommonJS interop binding`);
    const element = runtime.default[binding]("span", { children: "Synthetic runtime readiness" });
    assert.equal(element.type, "span");
    assert.equal(element.props.children, "Synthetic runtime readiness");
    evidence.runtimeExports.push({ id, artifact: artifact.file, binding, exportShape: "default CommonJS object with Vite named-binding interop", callable: true });
  }
  const payload = JSON.parse(JSON.stringify(syntheticPreview(a)));
  assert.equal(payload.rows[0].row, 3);
  assert.equal(payload.originalDrafts[0].externalReference, "synthetic-company-context-3");
  assert.equal(Number(payload.drafts[0].total) * 100, payload.rows[0].totalCentavos);
  assert.equal(payload.rows[0].disposition, "new");
  assert.equal(payload.binding, `synthetic-binding-${a}`);
  assert.deepEqual(payload.errors, []);
  await server.listen();
  for (const url of ["/", "/scripts/company-context-fixture.tsx", ...evidence.modules.filter(url => /react_jsx-dev-runtime\.js/.test(url))]) {
    const response = await fetch(origin + url, { headers: { accept: url === "/" ? "text/html" : "application/javascript" }, signal: AbortSignal.timeout(3000) });
    assert.equal(response.status, 200, `Fixture HTTP readiness failed: ${url}`);
    const body = await response.text();
    if (url === "/") assert.match(body, /id="root"/);
    else if (url.endsWith(".tsx")) assert.match(body, /\["jsxDEV"\]/);
    else assert.match(body, /export default/);
    evidence.httpReadiness.push({ url, status: response.status, bytes: body.length });
  }
  console.log(`PREPARED ${evidence.modules.length} fixture modules with ${dependencies.length} explicit dependencies; emitted jsxDEV/jsx interop bindings executed; synthetic payload checked; no browser probes`);
}
let browser;
try {
  let deadline;
  try {
    await Promise.race([prepareFixture(), new Promise((_, reject) => { deadline = setTimeout(() => reject(new Error("Fixture preparation exceeded 20000ms before browser launch")), 20000); })]);
  } finally { clearTimeout(deadline); }
  if (prepareOnly) {
    evidence.outcome = "prepared_only";
  } else {
  evidence.phase = "fixture_readiness";
  browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ serviceWorkers: "block" });
  if (traceDirtyBack) await context.addInitScript(() => {
    let sequence = 0;
    const record = (phase, detail) => console.debug("FACTURLY_TRACE " + JSON.stringify({ sequence: ++sequence, time: performance.now(), href: location.pathname + location.search, phase, detail }));
    const targetInfo = target => target instanceof Element ? { tag: target.tagName, id: target.id, role: target.getAttribute("role"), slot: target.getAttribute("data-slot"), text: target.textContent?.slice(0, 160) } : null;
    window.addEventListener("fixture:trace", event => record(event.detail.phase, event.detail.detail));
    for (const type of ["popstate", "pointerdown", "click", "keydown", "focusin", "change"]) window.addEventListener(type, event => record("browser." + type, { target: targetInfo(event.target), key: event.key, historyState: history.state, eventState: event.state, defaultPrevented: event.defaultPrevented }), true);
    record("browser.init", { historyState: history.state });
  });
  const page = await context.newPage();
  if (traceDirtyBack) page.on("console", message => {
    const text = message.text();
    if (text.startsWith("FACTURLY_TRACE ")) evidence.trace.events.push(JSON.parse(text.slice("FACTURLY_TRACE ".length)));
  });
  async function traceSnapshot(phase) {
    if (!traceDirtyBack) return;
    await page.evaluate(phase => window.dispatchEvent(new CustomEvent("fixture:trace", { detail: { phase, detail: { historyState: history.state, active: document.activeElement?.outerHTML, dom: document.getElementById("root")?.outerHTML, dialogs: Array.from(document.querySelectorAll('[role="alertdialog"]')).map(node => node.outerHTML) } } })), phase);
  }
  page.setDefaultTimeout(6000);
  page.on("pageerror", error => evidence.errors.push(error.message));
  page.on("requestfailed", request => evidence.moduleFailures.push({ url: request.url(), error: request.failure()?.errorText }));
  page.on("response", response => { if (response.status() >= 400 && !response.url().includes("/api/")) evidence.moduleFailures.push({ url: response.url(), status: response.status() }); });
  await context.route("**/*", async route => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin !== origin) { evidence.blocked.push(request.url()); return route.abort(); }
    if (!url.pathname.startsWith("/api/")) return route.continue();
    evidence.requests.push({ method: request.method(), path: url.pathname, search: url.search });
    if (url.pathname === "/api/clients" && request.method() === "GET") return route.fulfill({ status: clientFailure ? 503 : 200, json: clientFailure ? { error: "Synthetic failure" } : companies });
    if (url.pathname === "/api/invoice-import/preview" && request.method() === "POST") {
      const form = await new Response(request.postDataBuffer(), { headers: { "content-type": request.headers()["content-type"] } }).formData();
      assert.equal(await form.get("file").text(), "synthetic workbook");
      assert.deepEqual(JSON.parse(form.get("selection")), { version: 1, excludedRows: [] });
      const json = syntheticPreview(url.searchParams.get("clientId"), JSON.parse(form.get("overrides")), JSON.parse(form.get("selection")));
      if (holdPreview) { holdPreview = false; held = () => route.fulfill({ json }); return; }
      return route.fulfill({ json });
    }
    evidence.blocked.push(`${request.method()} ${request.url()}`);
    return route.abort();
  });
  async function openFixture(href) {
    evidence.phase = "fixture_readiness";
    await page.goto(href, { waitUntil: "domcontentloaded", timeout: 6000 });
    await page.locator('#root[data-fixture-ready="true"]').waitFor({ state: "attached", timeout: 6000 });
    evidence.phase = "cases";
    evidence.casesStarted++;
  }
  const globalSelect = () => page.getByRole("combobox", { name: "Empresa para navegar", exact: true });
  const localSelect = () => page.getByRole("combobox", { name: "Empresa emisora", exact: true });
  async function select(control, name) { await control.click(); await page.getByRole("option", { name: new RegExp(name) }).click(); }
  async function shot(name) { const filename = path.join(artifacts, `${name}.png`); await page.screenshot({ path: filename, fullPage: true }); evidence.screenshots.push(filename); }
  const cancel = () => page.getByRole("button", { name: "Seguir trabajando", exact: true });
  const accept = () => page.getByRole("button", { name: "Descartar y cambiar", exact: true });
  for (const width of focalDirtyBack ? [1440] : [1440, 390]) {
    await page.setViewportSize({ width, height: 1000 });
    await openFixture(`${origin}/?clientId=${a}`);
    await expect(globalSelect()).toContainText("Empresa A");
    await page.getByLabel("Fotos de comprobantes", { exact: true }).setInputFiles({ name: "synthetic.png", mimeType: "image/png", buffer: Buffer.from("synthetic receipt, not a real invoice") });
    await select(globalSelect(), "Empresa A");
    await expect(page.getByRole("alertdialog")).toHaveCount(0);
    await expect(page.getByText("synthetic.png", { exact: true })).toBeVisible();
    await select(page.getByRole("combobox", { name: "Destino de la carga", exact: true }), "Agregar archivos a uno abierto");
    await select(page.getByRole("combobox", { name: "Lote abierto", exact: true }), "Lote A");
    await select(globalSelect(), "Empresa B");
    await expect(page.getByRole("alertdialog")).toBeVisible();
    await expect(cancel()).toBeFocused();
    await shot(`upload-guard-${width}`);
    await cancel().click();
    await expect(globalSelect()).toBeFocused();
    await expect(page.getByText("synthetic.png", { exact: true })).toBeVisible();
    assert.equal(new URL(page.url()).searchParams.get("clientId"), a);
    await select(localSelect(), "Empresa B");
    await accept().click();
    await expect(globalSelect()).toContainText("Empresa B");
    await expect(page.getByText("synthetic.png", { exact: true })).toHaveCount(0);
    await expect(page.getByLabel("Fotos de comprobantes", { exact: true })).toHaveValue("");
    await expect(page.getByRole("combobox", { name: "Destino de la carga", exact: true })).toContainText("Crear un lote");
    await expect(page.getByRole("combobox", { name: "Lote abierto", exact: true })).toHaveCount(0);
    assert.equal(new URL(page.url()).searchParams.get("clientId"), b);
    await page.goBack();
    await expect(globalSelect()).toContainText("Empresa A");
    await page.goForward();
    await expect(globalSelect()).toContainText("Empresa B");
    await page.getByLabel("Fotos de comprobantes", { exact: true }).setInputFiles({ name: "synthetic-again.png", mimeType: "image/png", buffer: Buffer.from("synthetic unfinished receipt") });
    evidence.phase = "dirty_back_first";
    try {
      await page.goBack();
      await expect(page.getByRole("alertdialog")).toBeVisible();
      evidence.dirtyBackSteps.push({ width, step: "first_back_dialog_visible" });
      evidence.phase = "dirty_back_cancel";
      await cancel().click();
      await expect.poll(() => new URL(page.url()).searchParams.get("clientId")).toBe(b);
      await expect(page.getByText("synthetic-again.png", { exact: true })).toBeVisible();
      evidence.dirtyBackSteps.push({ width, step: "cancel_restored_b_file_preserved" });
      evidence.phase = "dirty_back_second";
      await page.goBack();
      await expect(page.getByRole("alertdialog")).toBeVisible();
      evidence.dirtyBackSteps.push({ width, step: "second_back_dialog_visible" });
    } finally {
      await traceSnapshot("script.post-repeated-dirty-back-assertion");
      if (focalDirtyBack) await shot("repeated-dirty-back-after-assertion");
    }
    evidence.phase = "dirty_back_accept";
    await accept().click();
    await expect(localSelect()).toContainText("Empresa A");
    await expect(page.getByText("synthetic-again.png", { exact: true })).toHaveCount(0);
    evidence.dirtyBackSteps.push({ width, step: "accepted_a_temporary_file_cleared" });
    if (focalDirtyBack) {
      evidence.casesCompleted++;
      evidence.outcome = traceDirtyBack ? "trace_dirty_back_cancel_repeat_passed" : "dirty_back_cancel_repeat_passed";
      break;
    }
    evidence.phase = "cases";
    await page.goForward();
    await expect(localSelect()).toContainText("Empresa B");
    await page.reload();
    await expect(localSelect()).toContainText("Empresa B");
    await page.getByLabel("Fotos de comprobantes", { exact: true }).setInputFiles({ name: "cross-screen.png", mimeType: "image/png", buffer: Buffer.from("synthetic route preservation") });
    if (width === 390) await page.getByRole("button", { name: "Abrir menú de navegación" }).click();
    let navigation = width === 390 ? page.getByRole("dialog") : page.locator(".sidebar");
    await expect(navigation.getByRole("link", { name: "Importar Excel", exact: true })).toHaveAttribute("href", `/invoice-import?clientId=${b}`);
    await expect(navigation.getByRole("link", { name: "Facturas", exact: true })).toHaveAttribute("href", "/invoices");
    await navigation.getByRole("link", { name: "Importar Excel", exact: true }).click();
    await expect(page.getByRole("alertdialog")).toBeVisible();
    await cancel().click();
    await expect(page.getByText("cross-screen.png", { exact: true })).toBeVisible();
    assert.equal(new URL(page.url()).pathname, "/");
    if (width === 390) {
      await expect(page.getByRole("button", { name: "Abrir menú de navegación" })).toBeFocused();
      await page.getByRole("button", { name: "Abrir menú de navegación" }).click();
      navigation = page.getByRole("dialog");
    }
    await navigation.getByRole("link", { name: "Importar Excel", exact: true }).click();
    await accept().click();
    await expect(localSelect()).toContainText("Empresa B");
    await page.getByLabel("Archivo de facturas", { exact: true }).setInputFiles({ name: "synthetic.xlsx", mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", buffer: Buffer.from("synthetic workbook") });
    await select(localSelect(), "Empresa A");
    await expect(page.getByRole("alertdialog")).toBeVisible();
    await cancel().click();
    await expect(page.getByLabel("Archivo de facturas", { exact: true })).not.toHaveValue("");
    await page.goBack();
    await expect(page.getByRole("alertdialog")).toBeVisible();
    await cancel().click();
    await expect.poll(() => new URL(page.url()).pathname).toBe("/invoice-import");
    await expect(page.getByLabel("Archivo de facturas", { exact: true })).not.toHaveValue("");
    await expect(localSelect()).toContainText("Empresa B");
    if (width === 1440) {
      await page.getByRole("link", { name: "Facturly, inicio", exact: true }).click();
      await expect(page.getByRole("alertdialog")).toBeVisible();
      await cancel().click();
      await expect(page.getByLabel("Archivo de facturas", { exact: true })).not.toHaveValue("");
    }
    holdPreview = true;
    await page.getByRole("button", { name: "Vista previa", exact: true }).click();
    await expect.poll(() => !!held).toBe(true);
    await select(globalSelect(), "Empresa A");
    await accept().click();
    await expect(localSelect()).toContainText("Empresa A");
    await expect(page.getByLabel("Archivo de facturas", { exact: true })).toHaveValue("");
    await held(); held = null;
    await expect(page.getByText("Vista previa validada.", { exact: false })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Vista previa", exact: true })).toBeDisabled();
    await shot(`excel-cleared-stale-${width}`);
    await page.getByLabel("Archivo de facturas", { exact: true }).setInputFiles({ name: "edited.xlsx", mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", buffer: Buffer.from("synthetic workbook") });
    await page.getByRole("button", { name: "Vista previa", exact: true }).click();
    const description = page.getByRole("button", { name: "Editar Descripción de fila 3", exact: true });
    await description.click();
    const editor = page.getByRole("textbox", { name: "Descripción de fila 3", exact: true });
    await editor.fill("Descripción sintética editada");
    await editor.press("Enter");
    await expect(description).toContainText("Descripción sintética editada");
    await expect(page.getByRole("button", { name: "Confirmar y aprobar", exact: true })).toBeEnabled();
    await page.getByRole("link", { name: "Volver a cargas", exact: true }).click();
    await expect(page.getByRole("alertdialog")).toBeVisible();
    await cancel().click();
    await expect(description).toContainText("Descripción sintética editada");
    await expect(page.getByLabel("Archivo de facturas", { exact: true })).not.toHaveValue("");
    await expect(localSelect()).toContainText("Empresa A");
    await expect(page.getByRole("button", { name: "Confirmar y aprobar", exact: true })).toBeEnabled();
    evidence.casesCompleted++;
    console.log(`PASS ${width}: navigation parity, upload cancel/accept, local Excel cancel, stale preview discard, focus and clean history`);
  }
  if (!focalDirtyBack) {
  for (const search of ["clientId=unknown", `clientId=${a}&clientId=${a}`, "clientId="]) {
    await openFixture(`${origin}/invoice-import?${search}`);
    await expect(globalSelect()).toBeEnabled();
    await expect(localSelect()).toContainText("Seleccione una empresa");
    evidence.casesCompleted++;
  }
  clientFailure = true;
  await openFixture(`${origin}/invoice-import?clientId=${a}`);
  await expect(globalSelect()).toBeDisabled();
  await expect(page.getByText(/No se pudo cargar la lista/)).toBeVisible();
  assert.equal(evidence.errors.length, 0, evidence.errors.join("\n"));
  assert.equal(evidence.blocked.length, 0, evidence.blocked.join("\n"));
  assert.ok(evidence.requests.every(request => request.path === "/api/clients" || request.path === "/api/invoice-import/preview"));
  evidence.casesCompleted++;
  evidence.outcome = "passed";
  console.log("PASS invalid/duplicate/unknown context and list failure; no fiscal mutations");
  }
  }
} catch (error) {
  evidence.outcome = evidence.casesStarted === 0 ? "setup_failure_zero_cases" : "case_failure";
  evidence.errors.push(error instanceof Error ? error.message : String(error));
  throw error;
} finally {
  await browser?.close();
  await server.close();
  const filename = path.join(artifacts, "company-context-evidence.json");
  await writeFile(filename, JSON.stringify(evidence, null, 2));
  console.log(JSON.stringify({ phase: evidence.phase, outcome: evidence.outcome, casesStarted: evidence.casesStarted, casesCompleted: evidence.casesCompleted, traceEnabled: traceDirtyBack, dirtyBackSteps: evidence.dirtyBackSteps, errors: evidence.errors, traceTail: evidence.trace.events.slice(-30) }));
  console.log(`Synthetic artifacts retained for review: ${filename}`);
  console.log(`Temporary runtime cache (not evidence): ${scratch}`);
  for (const filename of evidence.screenshots) console.log(filename);
}
