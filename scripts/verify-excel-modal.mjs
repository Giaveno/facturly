import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { access, lstat, mkdir, mkdtemp, readFile, realpath, readdir, writeFile } from "node:fs/promises";
import { createServer as createHttpServer } from "node:http";
import { tmpdir } from "node:os";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const usage = `Focused synthetic Excel modal proof (no real backend or fiscal services).
  node scripts/verify-excel-modal.mjs --help
  node scripts/verify-excel-modal.mjs --prepare-only
  node scripts/verify-excel-modal.mjs --run-dir <owned prepared dir>
  node scripts/verify-excel-modal.mjs
Preparation requires installed Vite; execution lazily uses installed Playwright/Chromium.
Set FACTURLY_MODAL_VERIFY_ROOT to the explicitly authorized facturly-excel-modal-verify directory.
Set TEMP, TMP and TMPDIR to that same directory. No browser downloads or installations.
Expected synthetic 503 resource errors are recorded separately; all other console errors fail.
Closed Select-editor coverage is incomplete when the public editor has no closed state.
Synthetic approval counters are not backend persistence evidence.
Bootstrap B -> A uses the existing public issuer selector, not a clean fixture link.
Passive navigation events, traversal returns and public UI snapshots are retained;
failures capture URL/focus, DOM and a screenshot in a fresh owned failure-* child.
No history position is inferred from URL equality or a null goBack/goForward response.
Each preparation creates one owned run-* child. --run-dir validates and serves the SAME
frozen payload without Vite/rebuild. Evidence, stdout/stderr and cache stay in that child.
Preparation/browser duration is unknown: parent runs these modes in the foreground of
its background runner. This helper does not spawn background jobs or clean old entries.`;
const args = process.argv.slice(2);
if (args.length === 1 && args[0] === "--help") {
  console.log(usage);
} else {
  assert.ok(args.length === 0 || (args.length === 1 && args[0] === "--prepare-only") || (args.length === 2 && args[0] === "--run-dir" && args[1]), "Unsupported arguments; use --help");
}

const a = "11111111-1111-4111-8111-111111111111";
const b = "22222222-2222-4222-8222-222222222222";
const companies = [{ id: a, razonSocial: "Empresa A sintética", cuit: "20123456786" }, { id: b, razonSocial: "Empresa B sintética", cuit: "20123456786" }];
const project = fileURLToPath(new URL("../", import.meta.url));
const require = createRequire(import.meta.url);
const hash = value => createHash("sha256").update(value).digest("hex");
const markerName = "facturly-excel-modal-payload-v1";
const dependencies = ["react", "react-dom", "react-dom/client", "react/jsx-runtime", "react/jsx-dev-runtime", "lucide-react", "radix-ui", "class-variance-authority", "cn"];
const sourcePaths = [
  "scripts/excel-modal-fixture.tsx", "src/app/globals.css", "src/app/(app)/company-context.tsx", "src/app/(app)/company-context.module.css", "src/lib/company-context.ts", "src/lib/utils.ts", "src/lib/uuid.ts", "src/lib/review/query.ts", "src/lib/review/queue.ts",
  ...["import-form.tsx", "import-form.module.css", "sales-preview-dialog.tsx", "preview-state.ts", "row-editor.tsx", "inline-cell.tsx"].map(name => `src/app/(app)/invoice-import/${name}`),
  ...["dialog.tsx", "dialog.module.css", "alert-dialog.tsx", "alert-dialog.module.css", "app-select.tsx", "select.tsx", "select.css", "button.tsx", "input.tsx", "table.tsx", "ui-primitives.module.css"].map(name => `src/components/ui/${name}`),
];
const routerModule = `import React, {useSyncExternalStore} from 'react';
const readLocation = () => location.pathname + location.search;
let committedUrl = readLocation();
const subscribe = listener => { const commit = () => { committedUrl = readLocation(); listener(); }; window.addEventListener('popstate',commit); window.addEventListener('fixture:navigate',commit); return () => { window.removeEventListener('popstate',commit); window.removeEventListener('fixture:navigate',commit); }; };
function locationHook() { return useSyncExternalStore(subscribe,()=>committedUrl,()=>committedUrl); }
function navigate(href,replace=false) { history[replace?'replaceState':'pushState']({},'',href); committedUrl=readLocation(); window.dispatchEvent(new Event('fixture:navigate')); }
const router={push:href=>navigate(href),replace:href=>navigate(href,true),refresh:()=>{}};
export function useRouter(){return router;}
export function usePathname(){return new URL(locationHook(),'http://fixture.invalid').pathname;}
export function useSearchParams(){return new URL(locationHook(),'http://fixture.invalid').searchParams;}
export default function Link({children,onClick,...props}){return React.createElement('a',{...props,onClick:event=>{onClick?.(event);if(!event.defaultPrevented&&event.button===0&&!event.ctrlKey&&!event.metaKey&&!event.shiftKey&&!event.altKey&&!props.download&&(!props.target||props.target==='_self')&&new URL(props.href,location.href).origin===location.origin){event.preventDefault();navigate(props.href);}}},children);}`;

async function main() {
  const approved = process.env.FACTURLY_MODAL_VERIFY_ROOT;
  assert.ok(approved && path.isAbsolute(approved), "Explicit absolute FACTURLY_MODAL_VERIFY_ROOT required");
  const requestedRoot = path.resolve(approved);
  assert.equal(path.basename(requestedRoot), "facturly-excel-modal-verify");
  for (const name of ["TEMP", "TMP", "TMPDIR"]) assert.equal(path.resolve(process.env[name] ?? ""), requestedRoot, `${name} must match approved root`);
  assert.equal(path.resolve(tmpdir()), requestedRoot, "os.tmpdir() must match approved root");
  await mkdir(requestedRoot, { recursive: true });
  assert.equal((await lstat(requestedRoot)).isSymbolicLink(), false);
  const root = await realpath(requestedRoot);
  const runOnly = args[0] === "--run-dir";
  const directory = runOnly ? await realpath(path.resolve(args[1])) : await mkdtemp(path.join(root, "run-"));
  assert.equal(path.dirname(directory), root, "Run directory must be a direct owned child");
  assert.match(path.basename(directory), /^run-[\w-]+$/);
  assert.equal((await lstat(directory)).isSymbolicLink(), false);
  const frozen = runOnly ? await validate(directory, root) : null;
  const evidence = { phase: runOnly ? "validation" : "preparation", outcome: "pending", directory, stdout: [], stderr: [], pageErrors: [], console: [], expectedConsoleErrors: [], unexpectedConsoleErrors: [], expectedResponses: [], observedResponses: [], coverageGaps: [], counterScope: "Synthetic fixture counters only; no backend persistence proof", navigation: [], failure: null, failureArtifacts: [], captureErrors: [], blocked: [], requests: [], casesStarted: 0, cases: [], counters: { preview: 0, confirm: 0, storedApprovals: 0 }, sourceHashes: {}, modules: [], runtimeReadiness: [], httpReadiness: [] };
  const log = text => { evidence.stdout.push(text); console.log(text); };
  let failure;
  try {
    if (!runOnly) await prepare(directory, evidence, log);
    const manifest = frozen ?? await validate(directory, root);
    evidence.sourceHashes = manifest.sourceHashes;
    evidence.payloadDigest = manifest.payloadDigest;
    log(`RUN_DIR=${directory}`);
    if (args[0] === "--prepare-only") {
      evidence.outcome = "prepared_not_browser_verified";
      log("PREPARED: frozen payload, source presence, JSX runtime roundtrip and installed browser metadata checked; zero browser launches/cases");
    } else {
      await probe(directory, manifest, evidence, log);
      evidence.outcome = evidence.coverageGaps.length ? "passed_with_incomplete_coverage" : "passed";
    }
  } catch (error) {
    failure = error;
    evidence.outcome = evidence.casesStarted ? "probe_failed" : "setup_failed_zero_completed_cases";
    evidence.stderr.push(error instanceof Error ? error.stack ?? error.message : String(error));
    console.error(evidence.stderr.at(-1));
  } finally {
    const prefix = runOnly ? `execution-${Date.now()}` : "preparation";
    await writeFile(path.join(directory, `${prefix}-evidence.json`), JSON.stringify(evidence, null, 2));
    await writeFile(path.join(directory, `${prefix}-stdout.log`), evidence.stdout.join("\n") + "\n");
    await writeFile(path.join(directory, `${prefix}-stderr.log`), evidence.stderr.join("\n") + "\n");
    console.log(`EVIDENCE=${path.join(directory, `${prefix}-evidence.json`)}`);
  }
  if (failure) process.exitCode = 1;
}

async function sourceHashes() {
  const hashes = {};
  for (const filename of [...sourcePaths, "package.json", "pnpm-lock.yaml", "components.json", "src/app/(app)/invoice-import/page.tsx"]) hashes[filename] = hash(await readFile(path.join(project, filename)));
  const baseline = JSON.parse(await readFile(path.join(project, "test-results/excel-import-parity/tool-cache/dialog-cli-kALx3u/baseline.json"), "utf8"));
  const modified = new Set(["src/components/ui/dialog.tsx", "src/components/ui/dialog.module.css", "src/app/(app)/invoice-import/import-form.tsx", "src/app/(app)/invoice-import/import-form.module.css"]);
  for (const item of baseline) if (!modified.has(item.path)) assert.equal(hashes[item.path], item.sha256, `Protected baseline changed: ${item.path}`);
  const form = await readFile(path.join(project, "src/app/(app)/invoice-import/import-form.tsx"), "utf8");
  hashes.controller = hash(form.slice(form.indexOf("  const company = useCompanyContext();"), form.indexOf("  return <main")));
  assert.equal(hashes.controller, "8f957943861c651b3fcc15dd5e006b10a91b7eacaf5666e9d5c4dc4240d89201");
  return hashes;
}

async function prepare(directory, evidence, log) {
  const { build, createServer } = await import("vite");
  const { chromium } = await import("@playwright/test");
  await access(chromium.executablePath());
  evidence.browserExecutable = chromium.executablePath();
  evidence.dependencies = [];
  for (const name of ["vite", "@playwright/test", "react", "react-dom", "radix-ui"]) {
    const filename = require.resolve(`${name}/package.json`);
    const metadata = JSON.parse(await readFile(filename, "utf8"));
    evidence.dependencies.push({ name, version: metadata.version, metadataHash: hash(await readFile(filename)) });
  }
  evidence.sourceHashes = await sourceHashes();
  const sample = JSON.parse(JSON.stringify(syntheticPreview(a, { version: 1, rows: [{ row: 3, fields: { description: "Synthetic readiness" } }] }, { version: 1, excludedRows: [4] })));
  assert.equal(sample.originalDrafts.length, 2);
  assert.equal(Object.keys(sample.originalDrafts[0]).filter(field => !["row", "externalReference"].includes(field)).length, 13);
  assert.deepEqual(sample.rows.map(row => row.row), [3]);
  assert.equal(sample.rows[0].totalCentavos, 1234);
  assert.equal(sample.drafts[0].description, "Synthetic readiness");
  evidence.syntheticReadiness = { physicalRows: [3, 4], includedRows: [3], stringFields: 13, correctionEcho: true };
  const allowed = new Set(sourcePaths.map(filename => path.resolve(project, filename).replaceAll("\\", "/")));
  const modules = new Set();
  const plugin = () => ({
    name: "bounded-excel-modal-fixture", enforce: "pre",
    resolveId(id) {
      if (["next/navigation", "next/link"].includes(id)) return "\0excel-modal:router";
      if (/^(?:node:|next\/)|(?:^|[/\\])(?:\.env[^/\\]*|db|auth|credentials|adapters|api)(?:[/\\]|$)/.test(id)) throw new Error(`Forbidden server import: ${id}`);
      return null;
    },
    load(id) { if (id === "\0excel-modal:router") return routerModule; return null; },
    transform(source, id) {
      const filename = id.split("?")[0].replaceAll("\\", "/");
      if (filename.startsWith(path.join(project, "src").replaceAll("\\", "/") + "/") || filename.endsWith("/scripts/excel-modal-fixture.tsx")) {
        assert.ok(allowed.has(filename), `Unexpected application module: ${filename}`);
        modules.add(path.relative(project, filename).replaceAll("\\", "/"));
      }
      return null;
    },
  });
  const logger = { hasWarned: false, info: message => log(String(message)), warn: message => { evidence.stderr.push(String(message)); }, warnOnce: message => { evidence.stderr.push(String(message)); }, error: message => { evidence.stderr.push(String(message)); }, clearScreen() {}, hasErrorLogged() { return false; } };
  const config = { configFile: false, root: project, envDir: path.join(directory, "env"), envPrefix: [], cacheDir: path.join(directory, "cache"), publicDir: false, customLogger: logger, resolve: { alias: { "@": path.join(project, "src") }, dedupe: ["react", "react-dom"] }, esbuild: { jsx: "automatic" }, define: { "process.env": "{}" }, plugins: [plugin()] };
  const dev = await createServer({ ...config, optimizeDeps: { noDiscovery: true, include: dependencies, needsInterop: ["react", "react-dom", "react-dom/client", "react/jsx-runtime", "react/jsx-dev-runtime"] }, server: { middlewareMode: true, fs: { deny: ["**/.env*", "**/*.{pem,key,crt}", "**/.git/**"] } } });
  try {
    await dev.environments.client.init();
    await dev.environments.client.depsOptimizer?.init();
    await dev.pluginContainer.buildStart({});
    const entry = await dev.transformRequest("/scripts/excel-modal-fixture.tsx");
    assert.ok(entry);
    assert.match(entry.code, /\["jsxDEV"\]/);
    for (const [id, binding] of [["react/jsx-dev-runtime", "jsxDEV"], ["react/jsx-runtime", "jsx"]]) {
      const artifact = dev.environments.client.depsOptimizer?.metadata.optimized[id];
      assert.ok(artifact, `Missing optimized ${id}`);
      await artifact.processing;
      const runtime = await import(pathToFileURL(artifact.file).href);
      assert.equal(typeof runtime.default?.[binding], "function");
      const element = runtime.default[binding]("span", { children: "Synthetic JSX readiness" });
      assert.equal(element.type, "span");
      assert.equal(element.props.children, "Synthetic JSX readiness");
      evidence.runtimeReadiness.push({ id, binding, roundtrip: true });
    }
  } finally { await dev.close(); }
  await build({ ...config, plugins: [plugin()], build: { outDir: path.join(directory, "payload"), emptyOutDir: false, minify: false, sourcemap: false, rollupOptions: { input: path.join(project, "scripts/excel-modal-fixture.tsx"), output: { entryFileNames: "fixture.js", chunkFileNames: "chunk-[name]-[hash].js", assetFileNames: "[name][extname]" } } } });
  for (const required of ["src/app/(app)/company-context.tsx", "src/app/(app)/invoice-import/import-form.tsx", "src/app/(app)/invoice-import/row-editor.tsx", "src/components/ui/dialog.tsx", "src/components/ui/alert-dialog.tsx"]) assert.ok(modules.has(required), `Missing actual candidate module ${required}`);
  evidence.modules = [...modules].sort();
  assert.deepEqual(await sourceHashes(), evidence.sourceHashes, "Candidate changed while preparing payload");
  const assets = await readdir(path.join(directory, "payload"));
  const styles = assets.filter(name => name.endsWith(".css")).map(name => `<link rel="stylesheet" href="/payload/${name}">`).join("");
  await writeFile(path.join(directory, "payload/index.html"), `<!doctype html><html lang="es"><head><meta name="viewport" content="width=device-width, initial-scale=1"><title>Prueba sintética del modal Excel</title><link rel="icon" href="data:,">${styles}</head><body><div id="root"></div><script type="module" src="/payload/fixture.js"></script></body></html>`);
  await writeFile(path.join(directory, "runner.mjs"), await readFile(fileURLToPath(import.meta.url)));
  const files = {};
  for (const name of await readdir(path.join(directory, "payload"))) {
    assert.ok((await lstat(path.join(directory, "payload", name))).isFile(), "Payload must contain flat regular assets only");
    files[`payload/${name}`] = hash(await readFile(path.join(directory, "payload", name)));
  }
  files["runner.mjs"] = hash(await readFile(path.join(directory, "runner.mjs")));
  const manifest = { marker: markerName, directory, createdAt: new Date().toISOString(), files, payloadDigest: hash(JSON.stringify(files)), sourceHashes: evidence.sourceHashes, modules: evidence.modules, browserExecutable: evidence.browserExecutable, dependencies: evidence.dependencies, runtimeReadiness: evidence.runtimeReadiness, router: "synthetic Next hook/link seam; real browser history; production provider unmodified" };
  await writeFile(path.join(directory, "manifest.json"), JSON.stringify(manifest, null, 2));
  const host = await serve(directory, manifest, evidence);
  try {
    for (const url of ["/invoice-import", ...Object.keys(files).filter(name => name.startsWith("payload/")).map(name => "/" + name)]) {
      const response = await fetch(host.origin + url, { signal: AbortSignal.timeout(5000) });
      assert.equal(response.status, 200);
      assert.ok((await response.arrayBuffer()).byteLength > 0);
      evidence.httpReadiness.push({ url, status: response.status });
    }
  } finally { await host.close(); }
}

async function validate(directory, root) {
  assert.equal(path.dirname(await realpath(directory)), root);
  const manifest = JSON.parse(await readFile(path.join(directory, "manifest.json"), "utf8"));
  assert.equal(manifest.marker, markerName);
  assert.equal(manifest.directory, directory);
  assert.equal(manifest.payloadDigest, hash(JSON.stringify(manifest.files)));
  for (const [filename, digest] of Object.entries(manifest.files)) {
    assert.match(filename, /^(?:runner\.mjs|payload\/[\w.-]+)$/);
    const target = path.join(directory, filename);
    assert.equal(await realpath(target), target);
    assert.ok((await lstat(target)).isFile());
    assert.equal(hash(await readFile(target)), digest, `Frozen payload modified: ${filename}`);
  }
  assert.equal(hash(await readFile(fileURLToPath(import.meta.url))), manifest.files["runner.mjs"], "Use the prepared runner version, not a changed probe");
  return manifest;
}

async function serve(directory, manifest, evidence) {
  const server = createHttpServer(async (request, response) => {
    try {
      const url = new URL(request.url, "http://fixture.invalid");
      const filename = url.pathname === "/invoice-import" ? "payload/index.html" : url.pathname.slice(1);
      if (request.method !== "GET" || !Object.hasOwn(manifest.files, filename) || filename === "runner.mjs") {
        evidence.blocked.push(`HTTP ${request.method} ${url.pathname}`);
        response.writeHead(403); response.end("Fixture request denied"); return;
      }
      const type = filename.endsWith(".html") ? "text/html" : filename.endsWith(".css") ? "text/css" : "application/javascript";
      response.writeHead(200, { "Content-Type": type, "Cache-Control": "no-store", "Content-Security-Policy": "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self'; img-src 'self' data:; font-src 'self'" });
      response.end(await readFile(path.join(directory, filename)));
    } catch (error) { evidence.stderr.push(String(error)); response.writeHead(500); response.end("Fixture server failed"); }
  });
  await new Promise((resolve, reject) => { server.once("error", reject); server.listen(0, "127.0.0.1", resolve); });
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  return { origin: `http://127.0.0.1:${address.port}`, close: () => new Promise((resolve, reject) => { server.close(error => error ? reject(error) : resolve()); server.closeAllConnections(); }) };
}

function syntheticPreview(clientId, overrides, selection) {
  assert.ok([a, b].includes(clientId));
  assert.equal(overrides.version, 1);
  assert.equal(selection.version, 1);
  assert.ok(Array.isArray(overrides.rows) && Array.isArray(selection.excludedRows));
  const originalDrafts = [3, 4].map(row => ({ row, externalReference: `synthetic-sale-${row}`, date: "2026-11-03", recipientMode: "consumer_final", recipientName: "", recipientCuit: "", description: `Servicio sintético ${row}`, concept: "2", quantity: "1", unitPrice: row === 3 ? "12.34" : "20.00", total: row === 3 ? "12.34" : "20.00", taxRate: "", serviceFrom: "2026-11-01", serviceTo: "2026-11-03", paymentDue: "2026-11-10" }));
  assert.equal(new Set(overrides.rows.map(edit => edit.row)).size, overrides.rows.length);
  for (const edit of overrides.rows) {
    assert.ok([3, 4].includes(edit.row));
    for (const [field, value] of Object.entries(edit.fields)) assert.ok(!["row", "externalReference"].includes(field) && Object.hasOwn(originalDrafts[0], field) && typeof value === "string");
  }
  assert.ok(selection.excludedRows.every(row => [3, 4].includes(row)));
  assert.equal(new Set(selection.excludedRows).size, selection.excludedRows.length);
  const drafts = originalDrafts.map(draft => ({ ...draft, ...overrides.rows.find(edit => edit.row === draft.row)?.fields }));
  const rows = drafts.filter(draft => !selection.excludedRows.includes(draft.row)).map(draft => {
    assert.match(draft.total, /^\d+\.\d{2}$/);
    const [whole, fraction] = draft.total.split(".");
    return { ...draft, totalCentavos: Number(whole) * 100 + Number(fraction), disposition: "new" };
  });
  return { originalDrafts, drafts, rows, errors: [], overrides, selection, binding: `synthetic-${hash(JSON.stringify({ clientId, overrides, selection }))}` };
}

async function probe(directory, manifest, evidence, log) {
  const { chromium, expect } = await import("@playwright/test");
  assert.equal(chromium.executablePath(), manifest.browserExecutable);
  await access(chromium.executablePath());
  const host = await serve(directory, manifest, evidence);
  let browser;
  let page;
  let releaseConfirm;
  let holdPreview = false;
  let releasePreview;
  const previousTemp = Object.fromEntries(["TEMP", "TMP", "TMPDIR"].map(name => [name, process.env[name]]));
  function recordNavigation(entry) {
    evidence.navigation.push({ sequence: evidence.navigation.length + 1, observedAt: new Date().toISOString(), phase: evidence.phase, ...entry });
  }
  async function snapshot(label) {
    const state = await page.evaluate(() => ({
      url: location.href,
      timeOrigin: performance.timeOrigin,
      performanceTime: performance.now(),
      readyState: document.readyState,
      historyLength: history.length,
      focus: document.activeElement?.outerHTML ?? null,
      companies: ["invoice-company-select", "navigation-company-select"].map(id => {
        const control = document.getElementById(id);
        return { id, text: control?.textContent ?? null, disabled: control?.hasAttribute("disabled") ?? null };
      }),
      dialogs: Array.from(document.querySelectorAll('[role="dialog"], [role="alertdialog"], [role="listbox"]'), node => ({
        role: node.getAttribute("role"),
        text: node.textContent,
        visible: node.getClientRects().length > 0 && getComputedStyle(node).visibility !== "hidden",
        buttons: Array.from(node.querySelectorAll("button"), button => ({ text: button.textContent, disabled: button.disabled })),
      })),
      files: Array.from(document.querySelectorAll('input[type="file"]'), input => Array.from(input.files ?? [], file => ({ name: file.name, size: file.size, type: file.type }))),
    }));
    recordNavigation({ kind: "snapshot", label, counters: { ...evidence.counters }, ...state });
  }
  try {
    evidence.phase = "browser_setup";
    const browserTemp = path.join(directory, "browser-temp");
    await mkdir(browserTemp, { recursive: true });
    for (const name of ["TEMP", "TMP", "TMPDIR"]) process.env[name] = browserTemp;
    assert.equal(tmpdir(), browserTemp);
    browser = await chromium.launch({ headless: true, downloadsPath: path.join(directory, "downloads"), tracesDir: path.join(directory, "traces") });
    const context = await browser.newContext({ serviceWorkers: "block", viewport: { width: 1440, height: 1000 }, acceptDownloads: false });
    page = await context.newPage();
    page.setDefaultTimeout(6000);
    await page.exposeFunction("recordExcelModalNavigation", entry => recordNavigation({ kind: "public-event", ...entry }));
    await page.addInitScript(() => {
      for (const type of ["popstate", "pageshow", "hashchange", "fixture:navigate"]) {
        window.addEventListener(type, event => {
          void window.recordExcelModalNavigation({
            type: event.type,
            trusted: event.isTrusted,
            url: location.href,
            timeOrigin: performance.timeOrigin,
            performanceTime: performance.now(),
            historyLength: history.length,
            focus: document.activeElement?.outerHTML ?? null,
          }).catch(() => {});
        }, { capture: true, passive: true });
      }
    });
    page.on("framenavigated", frame => { if (frame === page.mainFrame()) recordNavigation({ kind: "main-frame-navigation", url: frame.url() }); });
    page.on("pageerror", error => evidence.pageErrors.push(error.message));
    page.on("console", message => {
      const entry = { type: message.type(), text: message.text(), location: message.location() };
      evidence.console.push(entry);
      if (entry.type !== "error") return;
      const expected = evidence.expectedResponses[0];
      const associated = expected && entry.location.url === expected.url && entry.text === "Failed to load resource: the server responded with a status of 503 (Service Unavailable)" && evidence.expectedConsoleErrors.length === 0;
      (associated ? evidence.expectedConsoleErrors : evidence.unexpectedConsoleErrors).push(entry);
    });
    page.on("requestfailed", request => evidence.stderr.push(`REQUEST_FAILED ${request.url()} ${request.failure()?.errorText}`));
    await context.route("**/*", async route => {
      const request = route.request();
      const url = new URL(request.url());
      try {
        assert.equal(url.origin, host.origin, `Nonlocal request forbidden: ${url}`);
        if (!url.pathname.startsWith("/api/")) {
          assert.ok(request.method() === "GET" && (url.pathname === "/invoice-import" || Object.hasOwn(manifest.files, url.pathname.slice(1))), `Unexpected fixture request: ${url}`);
          return route.continue();
        }
        if (url.pathname === "/api/clients" && request.method() === "GET") { evidence.requests.push({ path: url.pathname, method: "GET" }); return route.fulfill({ json: companies }); }
        assert.ok(["/api/invoice-import/preview", "/api/invoice-import/confirm"].includes(url.pathname) && request.method() === "POST", `Unexpected API ${request.method()} ${url}`);
        const multipart = await new Response(request.postDataBuffer(), { headers: { "content-type": request.headers()["content-type"] } }).formData();
        const file = multipart.get("file");
        assert.ok(file && typeof file !== "string");
        assert.equal(await file.text(), "synthetic workbook only");
        const overrides = JSON.parse(multipart.get("overrides"));
        const selection = JSON.parse(multipart.get("selection"));
        const preview = syntheticPreview(url.searchParams.get("clientId"), overrides, selection);
        evidence.requests.push({ path: url.pathname, method: request.method(), clientId: url.searchParams.get("clientId"), file: file.name, overrides, selection, binding: multipart.get("binding") });
        if (url.pathname.endsWith("/preview")) {
          evidence.counters.preview++;
          if (holdPreview) await new Promise(resolve => { releasePreview = resolve; });
          return route.fulfill({ json: preview });
        }
        evidence.counters.confirm++;
        assert.equal(evidence.phase, "busy_confirmation", "Confirmation outside intentional fake busy case");
        assert.equal(multipart.get("confirmed"), "true");
        assert.equal(multipart.get("binding"), preview.binding);
        assert.equal(evidence.counters.confirm, 1, "Duplicate fake confirmation");
        await new Promise(resolve => { releaseConfirm = async () => {
          const body = { error: "Rechazo sintético controlado. No se aprobó ninguna factura.", errors: [] };
          evidence.expectedResponses.push({ url: request.url(), method: request.method(), status: 503, body, count: 1 });
          await route.fulfill({ status: 503, json: body });
          resolve();
        }; });
      } catch (error) { evidence.blocked.push(String(error)); await route.abort(); }
    });
    const preview = () => page.getByRole("dialog", { name: "Vista previa · Ventas nuevas", exact: true });
    const alert = () => page.getByRole("alertdialog");
    const file = () => page.getByLabel("Seleccionar Excel de ventas", { exact: true });
    const localCompany = () => page.locator("#invoice-company-select");
    const description = () => preview().getByRole("button", { name: "Editar Descripción de fila 3", exact: true });
    const confirm = () => preview().getByRole("button", { name: "Confirmar y aprobar", exact: true });
    const counts = () => ({ ...evidence.counters });
    async function activeInside(locator) { await expect.poll(() => locator.evaluate(node => node.contains(document.activeElement))).toBe(true); }
    function start(phase) { evidence.phase = phase; evidence.casesStarted++; recordNavigation({ kind: "case-start", url: page.url(), counters: counts() }); }
    async function pass(name) { await snapshot(`pass: ${name}`); evidence.cases.push({ name, counters: counts(), url: page.url() }); log(`PASS ${name}`); }
    async function traverse(direction, label) {
      await snapshot(`${label}: before ${direction}`);
      try {
        const response = direction === "back" ? await page.goBack() : await page.goForward();
        recordNavigation({ kind: "traversal-return", direction, label, url: page.url(), response: response ? { url: response.url(), status: response.status() } : null, interpretation: "Observation only: null can mean same-document traversal or no navigation; URL equality does not establish history position." });
      } catch (error) {
        recordNavigation({ kind: "traversal-error", direction, label, url: page.url(), error: String(error) });
        throw error;
      }
      await snapshot(`${label}: returned from ${direction}`);
    }
    async function dirtyBack(label) {
      await traverse("back", label);
      await expect(alert()).toBeVisible();
      await expect(alert().getByRole("button", { name: "Seguir trabajando", exact: true })).toBeEnabled();
      await activeInside(alert());
      await snapshot(`${label}: guard ready`);
    }
    async function reopen() { await page.getByRole("button", { name: "Reabrir vista previa", exact: true }).click(); await expect(preview()).toBeVisible(); await activeInside(preview()); }
    async function retained(validated = true) {
      await expect(localCompany()).toContainText("Empresa A");
      await expect(preview().locator('[data-slot="dialog-description"]')).toContainText("Empresa A sintética");
      await expect(preview().locator('[data-slot="dialog-description"]')).toContainText("synthetic-sales.xlsx");
      assert.deepEqual(await file().evaluate(node => Array.from(node.files ?? [], selected => ({ name: selected.name, size: selected.size, type: selected.type }))), [{ name: "synthetic-sales.xlsx", size: Buffer.byteLength("synthetic workbook only"), type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }]);
      await expect(description()).toContainText("Descripción aplicada sintética");
      await expect(preview().getByRole("button", { name: "Excluir fila 4 de esta importación", exact: true })).toHaveCount(0);
      await expect(preview().getByLabel("Resumen de la vista previa")).toContainText("1 excluida");
      if (validated) await expect(confirm()).toBeEnabled();
      else await expect(confirm()).toBeDisabled();
    }
    async function applyRetainedDraft() {
      const previous = evidence.counters.preview;
      await description().click();
      await expect(confirm()).toBeDisabled();
      await editor.fill("Descripción aplicada sintética"); await editor.press("Enter");
      await expect.poll(() => evidence.counters.preview).toBe(previous + 1);
      await expect(confirm()).toBeEnabled();
      await preview().getByRole("button", { name: "Excluir fila 4 de esta importación", exact: true }).click();
      await expect.poll(() => evidence.counters.preview).toBe(previous + 2);
      await retained();
    }
    async function upload() { await file().setInputFiles({ name: "synthetic-sales.xlsx", mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", buffer: Buffer.from("synthetic workbook only") }); await page.getByRole("button", { name: "Generar vista previa", exact: true }).click(); await expect(preview()).toBeVisible(); await expect(confirm()).toBeEnabled(); }
    await page.goto(`${host.origin}/invoice-import?clientId=${b}`, { waitUntil: "domcontentloaded" });
    await page.locator('#root[data-fixture-ready="true"]').waitFor();
    await expect(localCompany()).toContainText("Empresa B");
    await expect(localCompany()).toBeEnabled();
    await expect(page.locator("#navigation-company-select")).toContainText("Empresa B");
    await snapshot("bootstrap B: before public issuer selection");
    await localCompany().click();
    await page.getByRole("listbox").getByRole("option", { name: "Empresa A sintética · CUIT 20123456786", exact: true }).click();
    await expect(localCompany()).toContainText("Empresa A");
    await expect(page.locator("#navigation-company-select")).toContainText("Empresa A");
    await expect.poll(() => new URL(page.url()).searchParams.get("clientId")).toBe(a);
    await expect(alert()).toHaveCount(0);
    await snapshot("bootstrap A: public selectors and URL agree; history position not inferred");
    const inputHandle = await file().elementHandle();
    assert.ok(inputHandle);
    await upload();
    start("text_escape");
    let before = counts();
    const geometry = async control => ({
      control: await control.boundingBox(),
      row: await control.locator("xpath=ancestor::tr").boundingBox(),
      columns: await preview().getByRole("columnheader").evaluateAll(headers => headers.map(header => header.getBoundingClientRect().width)),
      font: await control.evaluate(node => getComputedStyle(node).fontSize),
    });
    const restingCell = await geometry(description());
    await description().click();
    const editor = preview().getByRole("textbox", { name: "Descripción de fila 3", exact: true });
    assert.deepEqual(await geometry(editor), restingCell, "Editing must not resize the cell, row, columns or text");
    await editor.fill("Cambio cancelado");
    await editor.press("Escape");
    await expect(description()).toContainText("Servicio sintético 3");
    await expect(preview()).toBeVisible(); await activeInside(preview());
    assert.deepEqual(counts(), before);
    await pass("text Escape cancels without revalidation/confirmation or modal dismissal");
    start("concept_escape");
    await preview().getByText("Datos fiscales y destinatario", { exact: true }).first().click();
    const concept = () => preview().getByRole("button", { name: "Editar Concepto de fila 3", exact: true });
    await concept().focus();
    await expect(preview().getByRole("combobox", { name: "Concepto de fila 3", exact: true })).toHaveCount(0);
    evidence.coverageGaps.push({ spec: "S9/S11", behavior: "Escape from an active closed Select editor", reason: "Public InlineCell renders Select with controlled open=true throughout editing; closing ends editing. Focused inactive cell is not a closed editor." });
    await page.keyboard.press("Escape");
    await expect(preview()).toHaveCount(0); await reopen();
    await preview().getByText("Datos fiscales y destinatario", { exact: true }).first().click();
    await concept().click();
    await expect(page.getByRole("listbox")).toBeVisible(); await activeInside(page.getByRole("listbox"));
    await page.keyboard.press("Escape");
    await expect(page.getByRole("listbox")).toHaveCount(0);
    await expect(concept()).toContainText("Servicios");
    await expect(preview()).toBeVisible(); await activeInside(preview());
    assert.deepEqual(counts(), before);
    await pass("inactive Concept cell Escape dismisses; open nested Select Escape only cancels editor; closed-editor coverage incomplete");
    start("next_escape");
    await page.keyboard.press("Escape");
    await expect(preview()).toHaveCount(0); await reopen();
    assert.deepEqual(counts(), before);
    await pass("next unrelated Escape dismisses and reopens without stale veto");
    start("retention");
    await applyRetainedDraft();
    assert.equal(evidence.counters.preview, before.preview + 2);
    before = counts();
    await preview().getByRole("button", { name: "Volver", exact: true }).click();
    await expect(preview()).toHaveCount(0);
    await reopen(); await retained(); assert.deepEqual(counts(), before);
    await expect(preview().getByRole("status")).toHaveText("Aprobar no emite.");
    await pass("applied edit, physical row 4 exclusion, file and actual feedback survive dismissal/reopen");
    start("dirty_history_escape");
    await dirtyBack("dirty Back before Escape");
    await page.keyboard.press("Escape");
    await expect(alert()).toHaveCount(0); await expect(preview()).toBeVisible();
    await expect.poll(() => new URL(page.url()).searchParams.get("clientId")).toBe(a);
    await retained(); await activeInside(preview()); assert.deepEqual(counts(), before);
    await pass("genuine dirty Back then AlertDialog Escape preserves identity/file/edit/exclusion and preview");
    start("dirty_history_cancel");
    await dirtyBack("repeated dirty Back before cancel");
    await alert().getByRole("button", { name: "Seguir trabajando", exact: true }).click();
    await expect(alert()).toHaveCount(0); await retained(); assert.deepEqual(counts(), before);
    await expect.poll(() => new URL(page.url()).searchParams.get("clientId")).toBe(a);
    await pass("repeated dirty Back/cancel preserves the mounted form and request counters");
    start("dirty_history_accept");
    await dirtyBack("repeated dirty Back before accept");
    await expect(alert().getByRole("button", { name: "Descartar y cambiar", exact: true })).toBeEnabled();
    await alert().getByRole("button", { name: "Descartar y cambiar", exact: true }).click();
    await expect(localCompany()).toContainText("Empresa B");
    await expect.poll(() => new URL(page.url()).searchParams.get("clientId")).toBe(b);
    await expect(file()).toHaveValue(""); await expect(preview()).toHaveCount(0);
    assert.equal(await inputHandle.evaluate(node => node === document.getElementById("invoice-file")), true, "File cleared on same mounted DOM input, not remount");
    assert.deepEqual(counts(), before);
    await pass("repeated dirty Back/accept switches to B and clears temporary state on the same mounted input");
    await traverse("forward", "return to A after accepted discard"); await expect(localCompany()).toContainText("Empresa A");
    await upload();
    const lastPreview = evidence.requests.filter(request => request.path === "/api/invoice-import/preview").at(-1);
    assert.deepEqual(lastPreview.overrides, { version: 1, rows: [] });
    assert.deepEqual(lastPreview.selection, { version: 1, excludedRows: [] });
    await expect(description()).toContainText("Servicio sintético 3");
    await expect(preview().getByRole("button", { name: "Excluir fila 4 de esta importación", exact: true })).toBeVisible();
    await applyRetainedDraft();
    before = counts();
    const confirmationPayload = evidence.requests.filter(request => request.path === "/api/invoice-import/preview").at(-1);
    start("busy_confirmation");
    await confirm().dblclick();
    await expect.poll(() => typeof releaseConfirm).toBe("function");
    await expect(preview().getByRole("button", { name: "Procesando…", exact: true })).toBeDisabled();
    await expect(preview().getByRole("button", { name: "Cerrar vista previa", exact: true })).toBeDisabled();
    await expect(preview().getByRole("button", { name: "Volver", exact: true })).toBeDisabled();
    await page.keyboard.press("Escape"); await expect(preview()).toBeVisible();
    await traverse("back", "blocked Back during held confirmation");
    await expect.poll(() => new URL(page.url()).searchParams.get("clientId")).toBe(a);
    await expect(alert()).toHaveCount(0); await expect(localCompany()).toContainText("Empresa A");
    await expect(file()).not.toHaveValue("");
    assert.equal(evidence.counters.confirm, 1); assert.equal(evidence.counters.storedApprovals, 0);
    const rejectedResponse = page.waitForResponse(response => response.url() === `${host.origin}/api/invoice-import/confirm?clientId=${a}` && response.request().method() === "POST");
    await releaseConfirm(); releaseConfirm = undefined;
    const response = await rejectedResponse;
    evidence.observedResponses.push({ url: response.url(), method: response.request().method(), status: response.status(), body: await response.json(), count: 1 });
    assert.deepEqual(evidence.observedResponses, evidence.expectedResponses);
    await expect(preview().getByRole("status").filter({ hasText: "Rechazo sintético controlado" })).toBeVisible();
    await expect(preview().getByRole("button", { name: "Volver", exact: true })).toBeEnabled();
    await activeInside(preview());
    assert.equal(evidence.counters.confirm, 1); assert.equal(evidence.counters.storedApprovals, 0);
    await retained(false);
    await expect(preview().getByRole("status").filter({ hasText: "Cambios sin validar. Reintente la validación antes de confirmar." })).toBeVisible();
    const confirmation = evidence.requests.filter(request => request.path === "/api/invoice-import/confirm");
    assert.equal(confirmation.length, 1);
    for (const field of ["clientId", "file", "overrides", "selection"]) assert.deepEqual(confirmation[0][field], confirmationPayload[field]);
    assert.equal(confirmation[0].binding, syntheticPreview(a, confirmationPayload.overrides, confirmationPayload.selection).binding);
    await confirm().click({ force: true });
    assert.equal(evidence.counters.confirm, 1);
    await preview().getByRole("button", { name: "Volver", exact: true }).click();
    await expect(preview()).toHaveCount(0);
    await expect(page.getByRole("status")).toContainText("Rechazo sintético controlado");
    await reopen(); await retained(false);
    assert.deepEqual(counts(), { ...before, confirm: 1 });
    holdPreview = true;
    await preview().getByRole("button", { name: "Reintentar validación", exact: true }).click();
    await expect.poll(() => typeof releasePreview).toBe("function");
    await expect(preview().getByRole("button", { name: "Procesando…", exact: true })).toBeDisabled();
    assert.equal(evidence.counters.confirm, 1);
    releasePreview(); releasePreview = undefined; holdPreview = false;
    await retained();
    const revalidatedPayload = evidence.requests.filter(request => request.path === "/api/invoice-import/preview").at(-1);
    for (const field of ["clientId", "file", "overrides", "selection"]) assert.deepEqual(revalidatedPayload[field], confirmationPayload[field]);
    await pass("held synthetic confirm blocks close/navigation/duplicate confirm; exact fake 503 retains issuer/file/draft/exclusion across reopen and gates confirmation until revalidation; approval counter is synthetic only");
    assert.deepEqual(evidence.counters, { preview: 7, confirm: 1, storedApprovals: 0 });
    assert.equal(evidence.expectedResponses.length, 1);
    assert.deepEqual(evidence.observedResponses, evidence.expectedResponses);
    assert.equal(evidence.requests.filter(request => request.path === "/api/clients").length, 1);
    assert.deepEqual(evidence.pageErrors, []);
    assert.deepEqual(evidence.blocked, []);
    assert.deepEqual(evidence.stderr.filter(line => line.startsWith("REQUEST_FAILED")), []);
    assert.deepEqual(evidence.unexpectedConsoleErrors, []);
    assert.ok(evidence.expectedConsoleErrors.length <= 1, "At most one exact associated synthetic 503 resource error");
    evidence.phase = "completed";
  } catch (error) {
    evidence.failure = { phase: evidence.phase, url: page?.url() ?? null, counters: { ...evidence.counters }, error: error instanceof Error ? error.stack ?? error.message : String(error) };
    if (page && !page.isClosed()) {
      try { await snapshot("failure: public URL/DOM state/focus"); }
      catch (captureError) { evidence.captureErrors.push({ operation: "failure snapshot", error: String(captureError) }); }
      try {
        const failureDirectory = await mkdtemp(path.join(directory, "failure-"));
        const domPath = path.join(failureDirectory, "page.html");
        const screenshotPath = path.join(failureDirectory, "page.png");
        try {
          await writeFile(domPath, await page.content(), { flag: "wx" });
          evidence.failureArtifacts.push({ kind: "DOM", path: domPath });
        } catch (captureError) { evidence.captureErrors.push({ operation: "failure DOM", error: String(captureError) }); }
        try {
          await page.screenshot({ path: screenshotPath, fullPage: true, timeout: 5000 });
          evidence.failureArtifacts.push({ kind: "screenshot", path: screenshotPath });
        } catch (captureError) { evidence.captureErrors.push({ operation: "failure screenshot", error: String(captureError) }); }
      } catch (captureError) { evidence.captureErrors.push({ operation: "failure artifact directory", error: String(captureError) }); }
    }
    throw error;
  } finally {
    if (releasePreview) releasePreview();
    if (releaseConfirm) await releaseConfirm().catch(error => evidence.stderr.push(String(error)));
    await browser?.close();
    await host.close();
    for (const [name, value] of Object.entries(previousTemp)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
}

if (!(args.length === 1 && args[0] === "--help")) await main();
