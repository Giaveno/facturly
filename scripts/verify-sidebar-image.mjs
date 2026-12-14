import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, readFile, writeFile, mkdir, symlink, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "@playwright/test";

const root = fileURLToPath(new URL("../", import.meta.url));
const currentLayout = await readFile(path.join(root, "src/app/(app)/layout.tsx"), "utf8");
if (!currentLayout.includes("<Image")) {
  assert.match(currentLayout, /<Link className="brand"[^>]*>facturly<\/Link>/);
  console.log("Image delivery check not applicable: sidebar uses the text-only facturly wordmark. Structural assertion passed; no browser check run.");
  process.exit(0);
}
const scratch = await mkdtemp(path.join(tmpdir(), "facturly-sidebar-image-"));
let server;
let browser;
try {
  const layout = await readFile(path.join(root, "src/app/(app)/layout.tsx"), "utf8");
  const image = layout.match(/<Image\s[^>]+\/>/)?.[0];
  assert.ok(image, "Sidebar must render its actual Next Image component");
  const imported = layout.match(/import (\w+) from "([^"]*facturly-logo\.png)";/);
  await mkdir(path.join(scratch, "app"));
  await mkdir(path.join(scratch, "public/brand"), { recursive: true });
  await symlink(path.join(root, "node_modules"), path.join(scratch, "node_modules"), "junction");
  await writeFile(path.join(scratch, "package.json"), JSON.stringify({ private: true }));
  await writeFile(path.join(scratch, "next.config.mjs"), "export default {};\n");
  await writeFile(path.join(scratch, "app/layout.jsx"), 'export default function Layout({children}) { return <html><body>{children}</body></html>; }');
  await writeFile(path.join(scratch, "public/brand/facturly-logo.png"), await readFile(path.join(root, "public/brand/facturly-logo.png")));
  await writeFile(path.join(scratch, "app/page.jsx"), `import Image from "next/image";\n${imported ? `import ${imported[1]} from "../public/brand/facturly-logo.png";` : ""}\nexport default function Page() { return ${image}; }`);
  await writeFile(path.join(scratch, "middleware.js"), 'import {NextResponse} from "next/server"; export function middleware(request) { return NextResponse.redirect(new URL("/login", request.url)); } export const config = {matcher: ["/brand/:path*"]};');
  const ready = new Promise((resolve, reject) => {
    server = spawn(process.execPath, [path.join(root, "node_modules/next/dist/bin/next"), "dev", scratch, "--hostname", "127.0.0.1", "--port", "0"], { cwd: scratch, env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, TEMP: tmpdir(), TMP: tmpdir(), NEXT_TELEMETRY_DISABLED: "1" }, stdio: ["ignore", "pipe", "pipe"] });
    let output = "";
    server.stdout.on("data", chunk => {
      output += chunk.toString();
      const address = output.match(/http:\/\/127\.0\.0\.1:\d+/)?.[0];
      if (address && output.includes("Ready")) resolve(address);
    });
    server.stderr.on("data", chunk => { output += chunk.toString(); });
    server.on("error", reject);
    server.on("exit", code => reject(new Error(`Isolated Next exited ${code}: ${output}`)));
  });
  const base = await Promise.race([ready, new Promise((_, reject) => setTimeout(() => reject(new Error("Next startup timeout")), 15000).unref())]);
  browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ serviceWorkers: "block" });
  await context.route("**/*", route => new URL(route.request().url()).origin === base ? route.continue() : route.abort());
  const page = await context.newPage();
  await page.goto(base, { timeout: 20000 });
  const logo = page.getByRole("img", { name: "Facturly", exact: true });
  await logo.waitFor({ timeout: 5000 });
  const result = await logo.evaluate(async element => {
    try { await element.decode(); } catch { return { decoded: false, src: element.currentSrc }; }
    return { decoded: true, src: element.currentSrc, width: element.naturalWidth, height: element.naturalHeight };
  });
  const response = await fetch(result.src, { signal: AbortSignal.timeout(5000) });
  console.log(JSON.stringify({ ...result, status: response.status, contentType: response.headers.get("content-type") }));
  assert.equal(response.status, 200, "Actual optimized logo delivery must succeed");
  assert.equal(result.decoded, true, "Chromium must decode the actual sidebar image");
  assert.ok(result.width > 0 && result.height > 0);
  assert.ok(new URL(result.src).searchParams.get("url")?.startsWith("/_next/static/media/"), "Logo must use Next's public static asset namespace");
} finally {
  await browser?.close();
  if (server && server.exitCode === null) {
    const exited = new Promise(resolve => server.once("exit", resolve));
    server.kill();
    await exited;
  }
  await rm(scratch, { recursive: true, force: true });
}
