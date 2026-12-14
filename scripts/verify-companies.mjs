import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createServer } from "vite";
import { chromium, expect } from "@playwright/test";

if (process.argv.includes("--help")) {
  console.log("Usage: node scripts/verify-companies.mjs [--prepare-only]\nChecks the real Empresas page with fictional companies at 1440px and 390px: typing/reset, empty states, links, keyboard creation anchor and overflow. No Next shell/auth integration. No fiscal calls; all API writes and nonlocal requests are blocked and fail the check. --prepare-only compiles the fixture graph and executes JSX interop bindings without launching a browser or running cases. Evidence: test-results/companies/run-*. No retries.");
  process.exit(0);
}
const prepareOnly = process.argv.includes("--prepare-only");
const root = fileURLToPath(new URL("../", import.meta.url));
const artifactRoot = path.join(root, "test-results", "companies");
await mkdir(artifactRoot, { recursive: true });
const artifacts = await mkdtemp(path.join(artifactRoot, "run-"));
const scratch = await mkdtemp(path.join(tmpdir(), "facturly-companies-"));
const companies = [
  { id: "synthetic-a", razonSocial: "Empresa Alfa sintética", cuit: "30111111111", ptoVta: 99998, condicionIva: "ri", delegationEnabled: true },
  { id: "synthetic-b", razonSocial: "Servicios Beta sintéticos", cuit: "30222222222", ptoVta: 1, condicionIva: "exento", delegationEnabled: false },
  { id: "synthetic-long", razonSocial: `Empresa sintética ${"NombreExtraordinariamenteLargo".repeat(8)} sociedad de prueba`, cuit: "30333333333", ptoVta: 34, condicionIva: "monotributista", delegationEnabled: false },
];
const dependencies = ["react", "react-dom", "react-dom/client", "react/jsx-runtime", "react/jsx-dev-runtime", "lucide-react", "radix-ui", "class-variance-authority", "cn"];
const evidence = { outcome: "preparing", casesStarted: 0, casesCompleted: 0, modules: [], runtimeBindings: [], readiness: [], checks: [], errors: [], consoleErrors: [], apiWrites: [], unexpectedRequests: [], screenshots: [], scratch };
const mocks = new Map([
  ["@/lib/db/client", "export const getDb = () => ({});"],
  ["@/lib/clients/clients", `export const listClients = async () => new URLSearchParams(location.search).get('catalog') === 'empty' ? [] : ${JSON.stringify(companies)};`],
  ["@/lib/credentials/service", "export const getCredentialInfo = async () => { throw new Error('Credential lookup must stay disabled'); };"],
  ["@/lib/emission/environment", "export const resolveArcaEnvironment = () => { throw new Error('Synthetic fixture: fiscal environment disabled'); };"],
  ["next/navigation", "export const useRouter = () => ({ refresh() { throw new Error('Unexpected refresh: submissions are forbidden'); } });"],
  ["next/link", 'import React from "react"; export default function Link({children,...props}) { return React.createElement("a",props,children); }'],
]);
let origin;
let browser;
let page;
let server;
function canonical(id) { return id.replaceAll("\\", "/").replace(/\.[cm]?[jt]sx?$/, ""); }
try {
  server = await createServer({
    configFile: false, root, envDir: scratch, cacheDir: path.join(scratch, "cache"), publicDir: false, logLevel: "error",
    resolve: { alias: { "@": path.join(root, "src") }, dedupe: ["react", "react-dom"] },
    esbuild: { jsx: "automatic" }, define: { "process.env": "{}" },
    optimizeDeps: { noDiscovery: true, include: dependencies, needsInterop: ["react", "react-dom", "react-dom/client", "react/jsx-runtime", "react/jsx-dev-runtime"] },
    server: { host: "127.0.0.1", port: 0, fs: { deny: ["**/.env*", "**/*.{pem,key,crt}", "**/.git/**", "**/.data/**"] } },
    plugins: [{
      name: "isolated-companies", enforce: "pre",
      resolveId(id, importer) {
        if (id.startsWith("\0companies:") && mocks.has(id.slice(11))) return id;
        const resolved = canonical(id.startsWith(".") && importer ? path.resolve(path.dirname(importer), id) : id);
        const exact = mocks.has(id) ? id : [...mocks.keys()].find(key => key.startsWith("@/") && resolved === canonical(path.join(root, "src", key.slice(2))));
        if (exact) return `\0companies:${exact}`;
        if (/(?:\/lib\/(?:db|auth|credentials|emission)\/|\/auth$|\/api\/)/.test(resolved) || (resolved.includes("/adapters/arca/") && !/\/(?:timeouts|query-diagnostics)$/.test(resolved))) throw new Error(`Unmocked server/provider import forbidden: ${id}`);
        return null;
      },
      load(id) { return id.startsWith("\0companies:") ? mocks.get(id.slice(11)) : null; },
      configureServer(vite) {
        vite.middlewares.use(async (request, response, next) => {
          if (request.url?.startsWith("/api/") || !["GET", "HEAD"].includes(request.method ?? "")) { response.statusCode = 403; response.end("API and writes blocked"); return; }
          if (!request.headers.accept?.includes("text/html")) return next();
          response.setHeader("Content-Type", "text/html");
          response.end(await vite.transformIndexHtml("/", '<!doctype html><html lang="es"><head><meta name="viewport" content="width=device-width,initial-scale=1"><title>Synthetic Empresas check</title></head><body><div id="root"></div><script type="module" src="/scripts/companies-fixture.tsx"></script></body></html>'));
        });
      },
    }],
  });
  async function prepare() {
    await server.environments.client.init();
    await server.environments.client.depsOptimizer?.init();
    await server.pluginContainer.buildStart({});
    const queue = ["/scripts/companies-fixture.tsx", "/@vite/client"];
    const seen = new Set();
    while (queue.length) {
      const url = queue.shift();
      if (seen.has(url)) continue;
      assert.ok(seen.size < 80, "Fixture module graph exceeded 80 modules");
      seen.add(url);
      const result = await server.transformRequest(url);
      assert.ok(result, `Compilation missing: ${url}`);
      evidence.modules.push(url);
      if (url === "/scripts/companies-fixture.tsx") {
        assert.match(result.code, /import\s+\w+\s+from\s+["'][^"']*react_jsx-dev-runtime\.js/);
        assert.match(result.code, /\["jsxDEV"\]/);
      }
      const fixtureModule = await server.moduleGraph.getModuleByUrl(url);
      for (const dependency of fixtureModule?.importedModules ?? []) queue.push(dependency.url);
    }
    for (const filename of ["clients/page.tsx", "clients/companies-list.tsx", "clients/clients-form.tsx", "clients/client-actions.tsx", "clients/clients.module.css", "app/globals.css"]) assert.ok(evidence.modules.some(url => url.includes(filename)), `Real source missing: ${filename}`);
    for (const [id, binding] of [["react/jsx-dev-runtime", "jsxDEV"], ["react/jsx-runtime", "jsx"]]) {
      const artifact = server.environments.client.depsOptimizer?.metadata.optimized[id];
      assert.ok(artifact, `Optimized dependency missing: ${id}`);
      await artifact.processing;
      const runtime = await import(pathToFileURL(artifact.file).href);
      assert.equal(typeof runtime.default?.[binding], "function");
      const element = runtime.default[binding]("span", { children: "Synthetic readiness" });
      assert.equal(element.type, "span");
      evidence.runtimeBindings.push({ id, binding, callable: true });
    }
    await server.listen();
    const address = server.httpServer.address();
    assert.ok(address && typeof address !== "string");
    origin = `http://127.0.0.1:${address.port}`;
    for (const url of ["/", "/scripts/companies-fixture.tsx"]) {
      const response = await fetch(origin + url, { headers: { accept: url === "/" ? "text/html" : "application/javascript" }, signal: AbortSignal.timeout(3000) });
      assert.equal(response.status, 200);
      const text = await response.text();
      assert.match(text, url === "/" ? /id="root"/ : /\["jsxDEV"\]/);
      evidence.readiness.push({ url, status: response.status });
    }
  }
  let deadline;
  try { await Promise.race([prepare(), new Promise((_, reject) => { deadline = setTimeout(() => reject(new Error("Preparation exceeded 20000ms; zero browser cases")), 20000); })]); }
  finally { clearTimeout(deadline); }
  console.log(`PREPARED ${evidence.modules.length} modules; real page/forms/CSS, JSX interop executed, HTTP ready; zero browser cases`);
  if (prepareOnly) evidence.outcome = "prepared_only";
  else {
    browser = await chromium.launch({ headless: true, timeout: 10000 });
    const context = await browser.newContext({ serviceWorkers: "block" });
    await context.route("**/*", async route => {
      const request = route.request();
      const url = new URL(request.url());
      if (url.pathname.startsWith("/api/") && request.method() !== "GET") evidence.apiWrites.push({ url: request.url(), method: request.method() });
      if (url.origin !== origin || url.pathname.startsWith("/api/") || !["GET", "HEAD"].includes(request.method())) {
        evidence.unexpectedRequests.push({ url: request.url(), method: request.method() });
        return route.abort();
      }
      return route.continue();
    });
    page = await context.newPage();
    page.setDefaultTimeout(5000);
    page.setDefaultNavigationTimeout(10000);
    page.on("pageerror", error => evidence.errors.push(error.message));
    page.on("console", message => { if (message.type() === "error") evidence.consoleErrors.push(message.text()); });
    async function screenshot(name) {
      const filename = path.join(artifacts, `${name}.png`);
      await page.screenshot({ path: filename, fullPage: true, timeout: 5000 });
      evidence.screenshots.push(filename);
    }
    async function noOverflow(label) {
      const dimensions = await page.evaluate(() => ({ viewport: document.documentElement.clientWidth, document: document.documentElement.scrollWidth, body: document.body.scrollWidth }));
      evidence.checks.push({ label, dimensions });
      assert.ok(dimensions.document <= dimensions.viewport && dimensions.body <= dimensions.viewport, `${label}: horizontal page overflow ${JSON.stringify(dimensions)}`);
    }
    for (const width of [1440, 390]) {
      evidence.casesStarted++;
      await page.setViewportSize({ width, height: 1000 });
      await page.goto(origin + "/clients");
      await expect(page.getByRole("heading", { name: "Empresas", exact: true })).toBeVisible();
      await expect(page.getByRole("status")).toHaveText("3 de 3 empresas");
      await expect(page.locator(".client-card")).toHaveCount(3);
      await expect(page.getByText(companies[2].razonSocial, { exact: true })).toBeVisible();
      await expect(page.getByText("99998", { exact: true })).toBeVisible();
      const creationLink = page.getByRole("link", { name: "Agregar empresa", exact: true });
      await page.keyboard.press("Tab");
      await expect(creationLink).toBeFocused();
      await page.keyboard.press("Enter");
      await expect(page.locator("#new-company")).toBeFocused();
      assert.equal(new URL(page.url()).hash, "#new-company");
      for (const company of companies) {
        const card = page.locator(".client-card").filter({ has: page.getByRole("heading", { name: company.razonSocial, exact: true }) });
        for (const [name, href] of [[company.razonSocial, `/clients/${company.id}`], ["Administrar empresa", `/clients/${company.id}`], ["Ver historial e importar XLSX", `/clients/${company.id}#history-import`]]) {
          const link = card.getByRole("link", { name, exact: true });
          await expect(link).toBeVisible();
          await expect(link).toHaveAttribute("href", href);
          await link.focus();
          await expect(link).toBeFocused();
        }
      }
      await noOverflow(`${width}-normal`);
      await screenshot(`${width}-normal`);
      const search = page.getByRole("searchbox", { name: "Buscar por razón social o CUIT" });
      await search.fill("eMpReSa aLfA");
      await expect(page.getByRole("status")).toHaveText("1 de 3 empresas");
      await expect(page.locator(".client-card")).toHaveCount(1);
      await expect(page.getByRole("heading", { name: companies[0].razonSocial, exact: true })).toBeVisible();
      await search.fill("30 - 22222222 - 2");
      await expect(page.getByRole("status")).toHaveText("1 de 3 empresas");
      await expect(page.getByRole("heading", { name: companies[1].razonSocial, exact: true })).toBeVisible();
      await search.fill("sin coincidencia sintética");
      await expect(page.getByRole("status")).toHaveText("0 de 3 empresas");
      await expect(page.getByText("No encontramos empresas", { exact: true })).toBeVisible();
      await expect(search).toHaveValue("sin coincidencia sintética");
      await noOverflow(`${width}-no-results`);
      if (width === 390) await screenshot("390-no-results");
      await page.getByRole("button", { name: "Limpiar búsqueda", exact: true }).click();
      await expect(search).toHaveValue("");
      await expect(page.getByRole("status")).toHaveText("3 de 3 empresas");
      const firstCard = page.locator(".client-card").first();
      await firstCard.locator("summary").click();
      await firstCard.getByRole("button", { name: "Editar", exact: true }).click();
      await expect(firstCard.getByLabel("CUIT", { exact: true })).toBeEditable();
      await expect(firstCard.getByLabel("Punto de venta", { exact: true })).toHaveValue("99998");
      await expect(firstCard.getByRole("button", { name: "Guardar cambios", exact: true })).toBeVisible();
      await expect(firstCard.getByRole("button", { name: "Consultar puntos de venta en homologación", exact: true })).toBeDisabled();
      await noOverflow(`${width}-editing`);
      await page.goto(origin + "/clients?catalog=empty");
      await expect(page.getByRole("status")).toHaveText("0 de 0 empresas");
      await expect(page.getByText("Todavía no hay empresas registradas.", { exact: true })).toBeVisible();
      await expect(page.getByText("No encontramos empresas", { exact: true })).toHaveCount(0);
      await expect(page.locator('.empty-state a[href="#new-company"]')).toBeVisible();
      await noOverflow(`${width}-empty-catalog`);
      if (width === 390) await screenshot("390-empty-catalog");
      evidence.checks.push({ width, rules: "heading/count, keyboard anchor, real hrefs, full POS, long name, name/CUIT typing, no results/reset, editable fields, disabled fiscal query, empty catalog" });
      evidence.casesCompleted++;
    }
    assert.deepEqual(evidence.errors, []);
    assert.deepEqual(evidence.consoleErrors, []);
    assert.deepEqual(evidence.apiWrites, []);
    assert.deepEqual(evidence.unexpectedRequests, []);
    evidence.outcome = "passed";
  }
} catch (error) {
  evidence.outcome = evidence.casesStarted ? "case_failure" : "setup_failure_zero_cases";
  evidence.errors.push(error instanceof Error ? error.stack ?? error.message : String(error));
  if (page) {
    try {
      const filename = path.join(artifacts, "failure.png");
      await page.screenshot({ path: filename, fullPage: true, timeout: 5000 });
      evidence.screenshots.push(filename);
    } catch (captureError) { evidence.errors.push(`Failure screenshot: ${String(captureError)}`); }
  }
  process.exitCode = 1;
} finally {
  try { await browser?.close(); await server?.close(); await rm(scratch, { recursive: true, force: true }); }
  catch (cleanupError) { evidence.errors.push(`Cleanup: ${String(cleanupError)}`); process.exitCode = 1; }
  const filename = path.join(artifacts, "companies-evidence.json");
  await writeFile(filename, JSON.stringify(evidence, null, 2));
  console.log(JSON.stringify({ outcome: evidence.outcome, casesStarted: evidence.casesStarted, casesCompleted: evidence.casesCompleted, errors: evidence.errors, evidence: filename }));
}
