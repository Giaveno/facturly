import { spawn, spawnSync } from "node:child_process";
import { cp, lstat, mkdtemp, readdir, realpath, rm, symlink, unlink, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(fileURLToPath(new URL("../", import.meta.url)));
const resultsDirectory = path.join(root, "test-results");
const dependencies = path.join(root, "node_modules");
const nextVersion = "15.5.25";
const entries = ["src", "public", "package.json", "pnpm-lock.yaml", "tsconfig.json", "next-env.d.ts", "next.config.ts", "eslint.config.mjs", "components.json"];
const environmentKeys = ["TEMP", "TMP", "TMPDIR", "SystemRoot", "WINDIR", "ComSpec", "PATH"];
const jobAcknowledgment = "FACTURLY_BUILD_JOB_ASSIGNED";
const excludedNames = [".git", ".next", ".data", "node_modules", "test-results", "tsconfig.tsbuildinfo"];

function sameWindowsValue(left, right) {
  return left.toLowerCase() === right.toLowerCase();
}

function inside(parent, candidate) {
  const relative = path.relative(parent, candidate);
  return relative !== "" && !path.isAbsolute(relative) && relative.split(path.sep)[0] !== "..";
}

async function plainEntry(location) {
  const entry = await lstat(location);
  if ((!entry.isDirectory() && !entry.isFile()) || !sameWindowsValue(await realpath(location), location)) {
    throw new Error("UNSAFE_PATH");
  }
  return entry;
}

async function plainDirectory(location) {
  if (!(await plainEntry(location)).isDirectory()) throw new Error("UNSAFE_DIRECTORY");
}

async function plainFile(location) {
  if (!(await plainEntry(location)).isFile()) throw new Error("UNSAFE_FILE");
}

async function validateLaunch() {
  const allowed = new Set([...environmentKeys, jobAcknowledgment].map(key => key.toUpperCase()));
  // This handshake is not Job Object verification. The trusted launcher must assign this helper
  // while suspended to a non-breakaway Job, enforce 180 s, and confirm zero active processes.
  if (process.platform !== "win32" || process.arch !== "x64" || process.execArgv.length ||
      !sameWindowsValue(process.cwd(), root) || process.env[jobAcknowledgment] !== "1" ||
      Object.keys(process.env).some(key => !allowed.has(key.toUpperCase()))) {
    throw new Error("UNSUPPORTED_LAUNCH");
  }
  const environment = Object.fromEntries(environmentKeys.map(key => [key, process.env[key]]));
  if (Object.values(environment).some(value => !value)) throw new Error("MISSING_LAUNCH_ENVIRONMENT");
  const temp = environment.TEMP;
  if (!path.isAbsolute(temp) || temp !== path.normalize(temp) ||
      !sameWindowsValue(path.dirname(temp), resultsDirectory) || !/^t3-build-[a-f0-9]{32}$/.test(path.basename(temp)) ||
      ![environment.TMP, environment.TMPDIR, tmpdir()].every(value => sameWindowsValue(value, temp))) {
    throw new Error("UNOWNED_TEMP_DIRECTORY");
  }
  const systemRoot = environment.SystemRoot;
  if (!path.isAbsolute(systemRoot) || systemRoot !== path.normalize(systemRoot)) {
    throw new Error("UNEXPECTED_SYSTEM_ROOT");
  }
  const system32 = path.join(systemRoot, "System32");
  const commandInterpreter = path.join(system32, "cmd.exe");
  const executableSearchPath = [path.dirname(process.execPath), system32].join(path.delimiter);
  if (!sameWindowsValue(environment.WINDIR, systemRoot) ||
      !sameWindowsValue(environment.ComSpec, commandInterpreter) ||
      !sameWindowsValue(environment.PATH, executableSearchPath)) {
    throw new Error("UNEXPECTED_RUNTIME_PATH");
  }
  for (const directory of [root, resultsDirectory, temp, dependencies, systemRoot, system32]) await plainDirectory(directory);
  for (const executable of [process.execPath, commandInterpreter]) await plainFile(executable);
  if ((await readdir(temp)).length) throw new Error("TEMP_DIRECTORY_NOT_EMPTY");
  return {
    temp,
    environment: {
      TEMP: temp,
      TMP: temp,
      TMPDIR: temp,
      SystemRoot: systemRoot,
      WINDIR: systemRoot,
      ComSpec: commandInterpreter,
      PATH: executableSearchPath,
    },
  };
}

async function resolveBuildTools() {
  const requireFromRoot = createRequire(path.join(root, "package.json"));
  const nextManifest = await realpath(requireFromRoot.resolve("next/package.json"));
  if (!inside(path.join(dependencies, ".pnpm"), nextManifest) || requireFromRoot(nextManifest).version !== nextVersion) {
    throw new Error("UNAUDITED_NEXT_VERSION");
  }
  const nextRoot = path.dirname(nextManifest);
  await plainDirectory(nextRoot);
  const resolveTool = async name => {
    const resolved = await realpath(requireFromRoot.resolve(name));
    if (!inside(dependencies, resolved)) throw new Error("TOOL_OUTSIDE_DEPENDENCIES");
    await plainFile(resolved);
  };
  for (const pkg of ["typescript/lib/typescript.js", "@types/node/package.json", "@types/react/package.json",
    "@types/react-dom/package.json", "eslint", "eslint-config-next"]) {
    await resolveTool(pkg);
  }
  const cli = path.join(nextRoot, "dist", "bin", "next");
  const swc = path.join(nextRoot, "dist", "build", "swc", "index.js");
  const fallbackModules = [
    [path.join(nextRoot, "dist", "lib", "download-swc.js"), ["downloadNativeNextSwc", "downloadWasmSwc"]],
    [path.join(nextRoot, "dist", "lib", "install-dependencies.js"), ["installDependencies"]],
  ];
  for (const file of [cli, swc, ...fallbackModules.map(([file]) => file)]) await plainFile(file);
  const swcPackage = "@next/swc-win32-x64-msvc";
  const requireFromSwc = createRequire(swc);
  const native = await realpath(requireFromSwc.resolve(swcPackage));
  const nativeManifest = await realpath(requireFromSwc.resolve(`${swcPackage}/package.json`));
  if (![native, nativeManifest].every(file => inside(path.join(dependencies, ".pnpm"), file)) ||
      requireFromSwc(nativeManifest).version !== nextVersion || !native.endsWith(".node")) {
    throw new Error("UNAUDITED_SWC_BINDING");
  }
  return { cli, swc, swcPackage, native, fallbackModules };
}

async function includeSource(source, entry) {
  const name = path.basename(source).toLowerCase();
  if (name.startsWith(".env") || excludedNames.includes(name) || /\.(pem|key|p12|pfx|crt|cer|der|jks|p7b|p7c|csr|pvk)$/.test(name)) return false;
  if (!inside(root, source)) throw new Error("SOURCE_OUTSIDE_REPOSITORY");
  const info = await plainEntry(source);
  if (entry === "src" || entry === "public") {
    const allowedFile = entry === "src" ? /\.(ts|tsx|css|wsdl)$/ : /\.png$/;
    if (info.isDirectory() || allowedFile.test(name)) return true;
  } else if (info.isFile() && sameWindowsValue(source, path.join(root, entry))) {
    return true;
  }
  throw new Error("UNAUDITED_COPY_ENTRY");
}

// Serialized into a CommonJS preload; it must not capture outer variables.
/* eslint-disable @typescript-eslint/no-require-imports -- The generated preload runs synchronously as CommonJS. */
function installGuard({ fallbackModules, swc, swcPackage, native }) {
  const { Module, createRequire, syncBuiltinESMExports } = require("node:module");
  const denyNetwork = () => { throw new Error("ISOLATED_BUILD_NETWORK_DENIED"); };
  const denyFallback = () => { throw new Error("ISOLATED_BUILD_FALLBACK_DENIED"); };
  for (const name of ["http", "https"]) {
    const transport = require("node:" + name);
    transport.request = denyNetwork;
    transport.get = denyNetwork;
  }
  const net = require("node:net");
  net.connect = denyNetwork;
  net.createConnection = denyNetwork;
  net.Socket.prototype.connect = denyNetwork;
  require("node:tls").connect = denyNetwork;
  require("node:dgram").createSocket = denyNetwork;
  const dns = require("node:dns");
  for (const target of [dns, dns.promises, dns.Resolver.prototype, dns.promises.Resolver.prototype]) {
    for (const name of ["lookup", "lookupService", "resolve", "resolve4", "resolve6", "resolveAny", "resolveCaa", "resolveCname", "resolveMx", "resolveNaptr", "resolveNs", "resolvePtr", "resolveSoa", "resolveSrv", "resolveTxt", "reverse"]) {
      if (name in target) Object.defineProperty(target, name, { value: denyNetwork, configurable: true, writable: true });
    }
  }
  globalThis.fetch = async () => denyNetwork();
  syncBuiltinESMExports();

  // Next can write to its own installation before trying a blocked download.
  for (const [file, names] of fallbackModules) {
    if (require.resolve(file) !== file || require.cache[file]) throw new Error("UNSAFE_FALLBACK_MODULE");
    const stub = new Module(file, module);
    stub.filename = file;
    stub.exports = Object.freeze(Object.fromEntries(names.map(name => [name, denyFallback])));
    stub.loaded = true;
    require.cache[file] = stub;
  }
  module.exports.verify = async () => {
    const assert = require("node:assert/strict");
    const networkDenied = { message: "ISOLATED_BUILD_NETWORK_DENIED" };
    await assert.rejects(globalThis.fetch("data:text/plain,offline"), networkDenied);
    assert.throws(() => require("node:http").request("data:text/plain,offline"), networkDenied);
    assert.equal(dns.lookup, denyNetwork);
    assert.equal(net.Socket.prototype.connect, denyNetwork);
    for (const [file, names] of fallbackModules) {
      for (const name of names) assert.throws(() => require(file)[name](), { message: "ISOLATED_BUILD_FALLBACK_DENIED" });
    }
    const requireFromSwc = createRequire(swc);
    assert.equal(require("node:fs").realpathSync(requireFromSwc.resolve(swcPackage)), native);
    assert.equal(typeof requireFromSwc(swcPackage).transformSync, "function");
  };
}
/* eslint-enable @typescript-eslint/no-require-imports */

async function assertPlainTree(location) {
  if (!(await plainEntry(location)).isDirectory()) return;
  for (const name of await readdir(location)) await assertPlainTree(path.join(location, name));
}

async function cleanup(scratch, temp) {
  if (!sameWindowsValue(path.dirname(scratch), temp) || !inside(temp, scratch)) throw new Error("UNSAFE_CLEANUP_ROOT");
  for (const directory of [root, resultsDirectory, temp, scratch]) await plainDirectory(directory);
  const project = path.join(scratch, "project");
  const projectInfo = await lstat(project).catch(error => { if (error.code !== "ENOENT") throw error; });
  if (projectInfo) {
    await plainDirectory(project);
    const junction = path.join(project, "node_modules");
    const link = await lstat(junction).catch(error => { if (error.code !== "ENOENT") throw error; });
    if (link) {
      await plainDirectory(dependencies);
      if (!link.isSymbolicLink() || !sameWindowsValue(await realpath(junction), dependencies)) throw new Error("UNEXPECTED_DEPENDENCY_LINK");
      await unlink(junction);
    }
  }
  await assertPlainTree(scratch);
  await plainDirectory(scratch);
  await rm(scratch, { recursive: true });
}

function build({ cli, project, env }) {
  return new Promise(resolve => {
    const child = spawn(process.execPath, [cli, "build"], { cwd: project, env, stdio: ["ignore", "inherit", "inherit"], windowsHide: true });
    let started = false;
    child.once("spawn", () => { started = true; });
    child.once("error", () => resolve({ code: 2, started: started || Boolean(child.pid), state: "error" }));
    child.once("close", (code, signal) => resolve({ code: code ?? 2, started: started || Boolean(child.pid), state: "closed", signal }));
  });
}

let phase = "LAUNCH_VALIDATION";
let exitCode = 2;
let scratch;
let temp;
let mayClean = true;
try {
  const { environment: osEnvironment, temp: ownedTemp } = await validateLaunch();
  temp = ownedTemp;
  phase = "TOOLS_VALIDATION";
  const tools = await resolveBuildTools();
  phase = "COPY";
  scratch = await mkdtemp(path.join(temp, "facturly-isolated-build-"));
  if (!sameWindowsValue(path.dirname(scratch), temp) || !inside(temp, scratch)) throw new Error("UNSAFE_SCRATCH");
  await plainDirectory(scratch);
  const project = path.join(scratch, "project");
  for (const entry of entries) {
    await cp(path.join(root, entry), path.join(project, entry), {
      recursive: entry === "src" || entry === "public",
      filter: source => includeSource(source, entry),
      force: false,
      errorOnExist: true,
    });
  }
  const dependencyLink = path.join(project, "node_modules");
  await symlink(dependencies, dependencyLink, "junction");
  if (!(await lstat(dependencyLink)).isSymbolicLink() || !sameWindowsValue(await realpath(dependencyLink), dependencies)) {
    throw new Error("UNSAFE_DEPENDENCY_LINK");
  }
  phase = "PRELOAD";
  const guard = path.join(scratch, "deny-network.cjs");
  await writeFile(guard, `(${installGuard.toString()})(${JSON.stringify(tools)});\n`, { flag: "wx" });
  const env = {
    ...osEnvironment,
    CI: "1",
    NODE_ENV: "production",
    NEXT_TELEMETRY_DISABLED: "1",
    NEXT_IGNORE_INCORRECT_LOCKFILE: "1",
    NEXT_DISABLE_SWC_WASM: "1",
    BROWSERSLIST_ROOT_PATH: project,
    AUTH_SECRET: "isolated-build-synthetic-secret-not-a-real-credential",
    AUTH_TRUST_HOST: "true",
    ARCA_ENV: "homologacion",
    ARCA_ADAPTER: "fake",
    NODE_OPTIONS: `--require ${JSON.stringify(guard.replaceAll("\\", "/"))}`,
  };
  const verifyGuard = "const guard = require.cache[require.resolve(process.argv[1])]; if (!guard) process.exit(2); guard.exports.verify().then(() => console.log('ISOLATION_GUARD_VERIFIED'), () => { process.exitCode = 2; });";
  const probe = spawnSync(process.execPath, ["-e", verifyGuard, guard], {
    cwd: project, env, encoding: "utf8", windowsHide: true,
  });
  if (probe.status !== 0 || probe.stdout.trim() !== "ISOLATION_GUARD_VERIFIED") throw new Error("PRELOAD_VERIFICATION_FAILED");
  console.log("ISOLATION_READY: temporary source copy; Next network, download and install guards active; installed native SWC verified.");
  phase = "BUILD";
  mayClean = false;
  const result = await build({ cli: tools.cli, project, env });
  // Next's own child exit does not establish that the Job's worker tree is empty.
  mayClean = !result.started;
  console.log(`ISOLATED_NEXT_CHILD_RESULT=${JSON.stringify(result)}`);
  exitCode = result.code;
} catch {
  console.error(`ISOLATED_BUILD_PREPARATION_FAILED=${phase}: no environment or credential details emitted; no automatic retry.`);
} finally {
  if (scratch && !mayClean) console.error("ISOLATED_BUILD_SCRATCH_RETAINED: only the launcher can verify its Job is empty.");
  if (scratch && mayClean) {
    try { await cleanup(scratch, temp); }
    catch { console.error("ISOLATED_BUILD_CLEANUP_FAILED: scratch retained."); exitCode = 2; }
  }
}
process.exitCode = exitCode;
