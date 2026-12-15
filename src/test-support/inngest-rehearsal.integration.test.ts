import { execFile, spawn, type ChildProcess } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdir, mkdtemp, realpath, rm } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";
import { expect, it, vi } from "vitest";
import { NonRetriableError, type Middleware as SdkMiddleware } from "inngest";
import { serve } from "inngest/node";
import { asc } from "drizzle-orm";
import type { Db } from "@/lib/db/types";
import { clients, comprobantes, emissionRequests } from "@/lib/db/schema";
import { ArcaGatewayFake } from "@/adapters/arca/arca-gateway.fake";
import { fiscalDate } from "@/domain/fiscal-date";
import { registerGatewayEnvironment } from "@/lib/emission/environment";
import { generateInvoiceTemplate } from "@/lib/invoice-import/template";
import { createTestDb } from "./test-db";

const seams = vi.hoisted(() => ({
  simulate: false,
  db: vi.fn<() => Db>(),
  gateway: vi.fn<() => ArcaGatewayFake>(),
  beforeStep: vi.fn<(id: string) => void | Promise<void>>(),
}));
// The full-restart rehearsal never enables the process switch. Only these
// isolated test doubles receive permission to process synthetic rows.
vi.mock("@/adapters/arca/emissions", async original => {
  const policy = await original<typeof import("@/adapters/arca/emissions")>();
  function settings(env = process.env) {
    if (!seams.simulate) return env;
    if (process.env.NODE_ENV !== "test" || process.env.EMISSIONS_ENABLED !== "false" ||
        env.ARCA_ENV !== "homologacion" || process.env.DATABASE_URL || !(seams.gateway() instanceof ArcaGatewayFake))
      throw new Error("Invalid simulation context");
    return { ...env, EMISSIONS_ENABLED: "true" };
  }
  return {
    ...policy,
    readEmissionsEnabled: (env?: NodeJS.ProcessEnv) => policy.readEmissionsEnabled(settings(env)),
    assertEmissionConfiguration: (env?: NodeJS.ProcessEnv) => policy.assertEmissionConfiguration(settings(env)),
  };
});
vi.mock("@/lib/db/client", () => ({ getDb: seams.db }));
vi.mock("@/lib/emission/gateway", () => ({ buildArcaGateway: seams.gateway }));
vi.mock("@/lib/auth/session", () => ({ requireAccountantSession: async () => {}, isUnauthorizedError: () => false }));
vi.mock("@/lib/inngest/client", async () => {
  const { Inngest, Middleware } = await import("inngest");
  class SyntheticFault extends Middleware.BaseMiddleware {
    readonly id = "synthetic-fault";
    async wrapStepHandler({ stepInfo, next }: SdkMiddleware.WrapStepHandlerArgs) {
      await seams.beforeStep(stepInfo.options.id);
      return next();
    }
  }
  return { inngest: new Inngest({ id: "facturas-arca-rehearsal", middleware: [SyntheticFault] }) };
});

async function listen(server: Server, allowPort: (port: number) => void) {
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const port = (server.address() as AddressInfo).port;
  allowPort(port);
  return port;
}

async function close(server: Server) {
  server.closeAllConnections();
  await new Promise<void>(resolve => server.close(() => resolve()));
}

async function waitFor<T>(label: string, read: () => T | Promise<T>, timeout = 15_000): Promise<NonNullable<T>> {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    const state = await read();
    if (state) return state;
    await delay(100);
  }
  throw new Error(`Timed out: ${label}`);
}

async function stop(child: ChildProcess | undefined, signal: NodeJS.Signals = "SIGTERM") {
  if (!child || child.exitCode !== null || child.signalCode !== null || !child.pid) return;
  const exited = new Promise<void>(resolve => child.once("exit", () => resolve()));
  child.kill(signal);
  await Promise.race([exited, delay(5_000, undefined, { ref: false }).then(() => { throw new Error("Could not stop isolated daemon"); })]);
}

const execChild = promisify(execFile);
const redisImage = "redis:7.4-alpine";

async function ownedRedis(dir: string, allowPort: (port: number) => void) {
  const binary = process.env.FACTURLY_REHEARSAL_DOCKER_BINARY;
  if (!binary || !isAbsolute(binary)) throw new Error("Set FACTURLY_REHEARSAL_DOCKER_BINARY to the absolute path of an installed Docker CLI");
  const host = process.platform === "win32" ? "npipe:////./pipe/dockerDesktopLinuxEngine" : "unix:///var/run/docker.sock";
  const config = join(dir, "docker-config");
  await mkdir(config);
  const docker = async (...args: string[]) => (await execChild(binary, ["--host", host, "--config", config, ...args], {
    cwd: dir, windowsHide: true, timeout: 20_000, encoding: "utf8",
    env: { SystemRoot: process.env.SystemRoot, WINDIR: process.env.WINDIR, NODE_ENV: "test",
      HOME: dir, USERPROFILE: dir, TMPDIR: dir, TEMP: dir, TMP: dir },
  })).stdout.trim();
  // Never pull an image implicitly or select a host from the operator's Docker environment.
  const imageId = await docker("image", "inspect", "--format", "{{.Id}}", redisImage);
  if (!/^sha256:[a-f0-9]{64}$/.test(imageId)) throw new Error("Expected one locally installed Redis image");
  const owner = randomUUID();
  const label = "com.facturly.rehearsal.owner";
  const name = `facturly-rehearsal-${owner}`;
  const volume = `${name}-redis`;
  async function dispose() {
    // Never remove by name alone, even during partial construction or a failure.
    const container = await docker("container", "ls", "-aq", "--filter", `label=${label}=${owner}`);
    if (container) {
      if (!/^[a-f0-9]{12,64}$/.test(container)) throw new Error("Unexpected owned container count");
      await docker("container", "rm", "--force", container);
    }
    const data = await docker("volume", "ls", "-q", "--filter", `label=${label}=${owner}`);
    if (data) {
      if (data !== volume) throw new Error("Unexpected owned volume");
      await docker("volume", "rm", volume);
    }
  }
  try {
    await docker("volume", "create", "--label", `${label}=${owner}`, volume);
    const id = await docker("container", "create", "--pull=never", "--name", name, "--label", `${label}=${owner}`,
      "--publish", "127.0.0.1::6379", "--mount", `type=volume,source=${volume},target=/data`,
      imageId, "redis-server", "--appendonly", "yes", "--appendfsync", "always", "--save", "");
    if (!/^[a-f0-9]{64}$/.test(id)) throw new Error("Expected a newly created Redis container id");
    const waitForRedis = () => waitFor("owned Redis AOF", async () => {
      try { return await docker("container", "exec", id, "redis-cli", "--raw", "PING") === "PONG"; }
      catch { return false; }
    });
    const mappedPort = async () => {
      const match = /^127\.0\.0\.1:(\d+)$/.exec(await docker("container", "port", id, "6379/tcp"));
      if (!match) throw new Error("Expected only one IPv4 loopback Redis port");
      const port = Number(match[1]);
      allowPort(port);
      return port;
    };
    await docker("container", "start", id);
    await waitForRedis();
    const marker = `facturly:rehearsal:${owner}`;
    expect(await docker("container", "exec", id, "redis-cli", "--raw", "SET", marker, owner)).toBe("OK");
    let port = await mappedPort();
    return {
      uri: () => `redis://127.0.0.1:${port}`,
      async restart() {
        await docker("container", "kill", "--signal=KILL", id);
        await docker("container", "start", id);
        await waitForRedis();
        expect(await docker("container", "exec", id, "redis-cli", "--raw", "GET", marker)).toBe(owner);
        // Docker can assign a different published ephemeral port after restart.
        port = await mappedPort();
      },
      dispose,
    };
  } catch (error) {
    await dispose().catch(cleanup => console.error("Owned Redis cleanup failed", cleanup));
    throw error;
  }
}

it.runIf(!!process.env.FACTURLY_REHEARSAL_BINARY)("rehearses terminal delivery and batch recovery with an owned Inngest daemon", async () => {
  const { allowRehearsalPort } = await import("./inngest-loopback-setup");
  await expect(fetch("https://outside.invalid/")).rejects.toThrow("refuses HTTP");
  await expect(fetch("http://127.0.0.1:8288/")).rejects.toThrow("refuses HTTP");
  const binary = process.env.FACTURLY_REHEARSAL_BINARY;
  if (!binary || !isAbsolute(binary)) throw new Error("Set FACTURLY_REHEARSAL_BINARY to an installed Inngest executable");
  const size = Number(process.env.FACTURLY_REHEARSAL_ROWS ?? 2);
  if (![2, 5, 500].includes(size)) throw new Error("Run with 2, 5 or 500 synthetic rows");
  const restart = process.env.FACTURLY_REHEARSAL_RESTART === "1";
  const durable = process.env.FACTURLY_REHEARSAL_DURABLE === "1";
  const redisRestart = process.env.FACTURLY_REHEARSAL_REDIS_RESTART === "1";
  const signed = durable || process.env.FACTURLY_REHEARSAL_SIGNED === "1";
  if ((durable && !restart) || (redisRestart && !durable) || (signed && restart && !durable)) {
    throw new Error("Durable mode requires a daemon restart; Redis restart additionally requires durable mode");
  }
  const full = process.env.FACTURLY_REHEARSAL_FULL === "1";
  if (full && (!restart || signed || durable)) throw new Error("Full restart requires isolated dev mode");
  const completedBeforeStop = Math.floor(size / 2);
  const tempRoot = await realpath(tmpdir());
  const dir = await mkdtemp(join(tempRoot, "facturly-rehearsal-"));
  const dbPath = full ? join(dir, "postgres") : undefined;
  let dbHandle = await createTestDb(dbPath);
  let db = dbHandle.db;
  const gateway = new ArcaGatewayFake();
  registerGatewayEnvironment(gateway, "homologacion");
  const issue = vi.spyOn(gateway, "issueInvoice");
  let injectFault = false;
  let blocked = false;
  let releaseStep: () => void = () => {};
  const heldStep = new Promise<void>(resolve => { releaseStep = resolve; });
  seams.db.mockReturnValue(db);
  seams.gateway.mockReturnValue(gateway);
  seams.beforeStep.mockImplementation(async id => {
    if (injectFault && id.startsWith("emit-invoice-") && issue.mock.calls.length >= completedBeforeStop) {
      blocked = true;
      if (restart) await heldStep;
      throw new NonRetriableError("Synthetic stop between invoices");
    }
  });
  const ownedServers: Server[] = [];
  let daemon: ChildProcess | undefined;
  let redis: Awaited<ReturnType<typeof ownedRedis>> | undefined;
  let logs = "";
  try {
    // Hold all reservations at once to guarantee mutually distinct ports.
    const reservations = Array.from({ length: 4 }, () => createServer());
    ownedServers.push(...reservations);
    const [daemonPort, gatewayPort, gatewayGrpcPort, executorGrpcPort] = await Promise.all(reservations.map(server => listen(server, allowRehearsalPort)));
    let app = createServer();
    ownedServers.push(app);
    const appPort = await listen(app, allowRehearsalPort);
    const loopback = (port: number) => `http://127.0.0.1:${port}`;
    const appOrigin = loopback(appPort);
    const daemonOrigin = loopback(daemonPort!);
    const signingKey = randomBytes(32).toString("hex");
    const eventKey = randomBytes(32).toString("hex");
    const sqliteDir = join(dir, "inngest-sqlite");
    if (signed) await mkdir(sqliteDir);
    if (durable) redis = await ownedRedis(dir, allowRehearsalPort);
    const env = {
      ARCA_ENV: "homologacion", EMISSIONS_ENABLED: full ? "false" : "true", INNGEST_BASE_URL: daemonOrigin, APP_ORIGIN: appOrigin,
      ...(signed ? { INNGEST_SIGNING_KEY: signingKey, INNGEST_EVENT_KEY: eventKey } : { INNGEST_DEV: daemonOrigin }),
    };
    for (const [key, value] of Object.entries(env)) vi.stubEnv(key, value);
    const [{ inngest }, { emitBatchJob }, { invoiceImportHttp }, { handleEmissionRequest }] = await Promise.all([
      import("@/lib/inngest/client"),
      import("@/jobs/emit"),
      import("@/lib/invoice-import/http"),
      import("@/lib/emission/request-emission-route"),
    ]);
    let sdk = serve({ client: inngest, functions: [emitBatchJob] });
    let synced = false;
    const routes = async (request: Request) => {
      const path = new URL(request.url).pathname;
      if (request.method === "POST" && path === "/api/invoice-import/preview") return invoiceImportHttp(request, "preview");
      if (request.method === "POST" && path === "/api/invoice-import/confirm") return invoiceImportHttp(request, "confirm");
      const recovery = /^\/api\/batches\/([0-9a-f-]+)\/recover$/.exec(path)?.[1];
      if (recovery && request.method === "POST") {
        const { POST } = await import("@/app/api/batches/[id]/recover/route");
        return POST(request, { params: Promise.resolve({ id: recovery }) });
      }
      const batch = /^\/api\/batches\/([0-9a-f-]+)\/emit$/.exec(path)?.[1];
      if (batch && (request.method === "GET" || request.method === "POST")) return handleEmissionRequest(request, batch, "batch");
      return new Response(null, { status: 404 });
    };
    const attachHandlers = () => app.on("request", (request, response) => {
      if (request.url?.split("?")[0] === "/api/inngest") {
        response.once("finish", () => { if (request.method === "PUT" && response.statusCode < 300) synced = true; });
        return sdk(request, response);
      }
      // The SDK adapter serves JSON; preserve binary multipart for the web handlers.
      void (async () => {
        const headers = new Headers();
        for (const [key, value] of Object.entries(request.headers)) {
          if (value != null) headers.set(key, Array.isArray(value) ? value.join(", ") : value);
        }
        const chunks: Buffer[] = [];
        let bytes = 0;
        for await (const chunk of request) {
          chunks.push(chunk);
          bytes += chunk.length;
          if (bytes > 8 * 1024 * 1024) { response.writeHead(413).end(); return; }
        }
        const result = await routes(new Request(appOrigin + request.url, {
          method: request.method, headers,
          ...(request.method === "POST" ? { body: Buffer.concat(chunks) } : {}),
        }));
        response.writeHead(result.status, Object.fromEntries(result.headers)).end(Buffer.from(await result.arrayBuffer()));
      })().catch(error => { console.error(error); response.writeHead(500).end(); });
      return undefined;
    });
    attachHandlers();
    await Promise.all(reservations.map(close));
    // Never inherit cloud login, request keys, proxy configuration, or machine
    // home. All non-loopback HTTP from the Go daemon is routed to a dead proxy.
    async function bootDaemon() {
      synced = false;
      const child = spawn(binary!, [signed ? "start" : "dev", "--host", "127.0.0.1", "--port", String(daemonPort),
        "--connect-gateway-port", String(gatewayPort), "--connect-gateway-grpc-port", String(gatewayGrpcPort),
        "--connect-executor-grpc-port", String(executorGrpcPort), "--poll-interval", "1", "--retry-interval", "1",
        "--sdk-url", `${appOrigin}/api/inngest`, ...(signed
          ? ["--signing-key", signingKey, "--event-key", eventKey, "--sqlite-dir", sqliteDir,
            ...(redis ? ["--redis-uri", redis.uri()] : [])]
          : ["--no-discovery", ...(restart ? ["--persist"] : [])])], {
        cwd: dir, windowsHide: true,
        env: {
          SystemRoot: process.env.SystemRoot, WINDIR: process.env.WINDIR, NODE_ENV: "test",
          HOME: dir, USERPROFILE: dir, APPDATA: dir, LOCALAPPDATA: dir, XDG_CONFIG_HOME: dir, INNGEST_CONFIG_DIR: dir,
          TMPDIR: dir, TEMP: dir, TMP: dir, DO_NOT_TRACK: "1",
          HTTP_PROXY: "http://127.0.0.1:1", HTTPS_PROXY: "http://127.0.0.1:1", NO_PROXY: "127.0.0.1",
        },
        stdio: ["ignore", "pipe", "pipe"],
      });
      daemon = child;
      for (const stream of [child.stdout, child.stderr]) stream?.on("data", data => { logs = (logs + data).slice(-12_000); });
      child.once("error", error => { logs += String(error); });
      await waitFor("owned Inngest SDK sync", () => {
        if (child.exitCode !== null || !child.pid) throw new Error("Owned daemon exited before SDK sync");
        return synced;
      });
    }
    await bootDaemon();

    const [client] = await db.insert(clients).values({
      cuit: "20123456786", razonSocial: "Rehearsal only",
      condicionIva: size === 5 ? "monotributista" : "exento", ptoVta: size === 5 ? 2 : 1,
    }).returning();
    const amount = size === 5 ? "50000" : "100";
    const workbook = generateInvoiceTemplate(Array.from({ length: size }, (_, index) =>
      [`synthetic-${index}`, fiscalDate(), "Consumidor final", "", "", "Synthetic product", 1, 1, amount, amount, ""]));
    const upload = async (mode: string, binding?: string) => {
      const body = new FormData();
      body.append("file", new Blob([Buffer.from(workbook)]), "synthetic.xlsx");
      if (binding) { body.append("binding", binding); body.append("confirmed", "true"); }
      const response = await fetch(`${appOrigin}/api/invoice-import/${mode}?clientId=${client!.id}`, {
        method: "POST", headers: { origin: appOrigin }, body,
      });
      const result = await response.json();
      expect(response.status, JSON.stringify(result)).toBe(200);
      return result;
    };
    const preview = await upload("preview");
    expect(preview.errors).toEqual([]);
    expect(preview.rows).toHaveLength(size);
    const confirmed = await upload("confirm", preview.binding);
    expect(confirmed.approvedCount).toBe(size);
    expect(issue).not.toHaveBeenCalled();
    const endpoint = `${appOrigin}/api/batches/${confirmed.receipt.batchId}/emit`;
    const requestId = randomUUID();
    const dispatchResponse = (attempt?: string) => fetch(endpoint, {
      method: "POST", headers: { "content-type": "application/json", origin: appOrigin },
      body: JSON.stringify({ confirmed: true, confirmedEnvironment: "homologacion", requestId, ...(attempt && { retry: true, attempt }) }),
    });
    const dispatch = async (attempt?: string) => {
      const response = await dispatchResponse(attempt);
      const result = await response.json();
      expect(response.status, JSON.stringify(result)).toBe(202);
      expect(result.dispatched).toBe(true);
      return result.request;
    };
    const status = async () => {
      const response = await fetch(endpoint);
      expect(response.status).toBe(200);
      return (await response.json()).requests[0];
    };
    if (full) {
      expect(process.env.EMISSIONS_ENABLED).toBe("false");
      expect((await dispatchResponse()).status).toBe(503);
      seams.simulate = true;
    }
    injectFault = true;
    const first = await dispatch();
    if (restart) {
      await waitFor("in-flight attempt at mid-batch barrier", () => blocked, 130_000);
      const active = await status();
      expect(active.retryState).toBe("active");
      expect(active.items.filter((item: { result: unknown }) => item.result)).toHaveLength(completedBeforeStop);
      expect(await dispatchResponse(first.attempt)).toHaveProperty("status", 409);
      await stop(daemon, "SIGKILL");
      if (durable) injectFault = false;
      releaseStep();
      if (full) {
        seams.simulate = false;
        await close(app);
        await dbHandle.close();
        dbHandle = await createTestDb(dbPath);
        db = dbHandle.db;
        seams.db.mockReturnValue(db);
        app = createServer();
        ownedServers.push(app);
        sdk = serve({ client: inngest, functions: [emitBatchJob] });
        attachHandlers();
        await new Promise<void>((resolve, reject) => {
          app.once("error", reject);
          app.listen(appPort, "127.0.0.1", resolve);
        });
        expect(process.env.EMISSIONS_ENABLED).toBe("false");
      }
      if (redisRestart) await redis!.restart();
      await bootDaemon();
      if (durable) {
        // A resumed run may finish the same attempt or deliver a terminal event
        // for the interrupted step. Rotating an active attempt stays forbidden.
        const resumed = await waitFor("durable queue resumed or delivered a terminal outcome", async () => {
          const view = await status();
          return view?.retryState === "done" || view?.retryState === "retry" ? view : null;
        }, 120_000);
        expect(resumed.attempt).toBe(first.attempt);
        if (resumed.retryState === "retry") {
          expect(resumed.failedAt).toBeTruthy();
          const retry = await dispatch(first.attempt);
          expect(retry.attempt).not.toBe(first.attempt);
          expect(retry.invoiceIds).toEqual(first.invoiceIds);
        }
        const done = await waitFor("durable restart completed all remaining invoices", async () => {
          const view = await status();
          return view?.retryState === "done" ? view : null;
        }, 130_000);
        expect(done.invoiceIds).toEqual(first.invoiceIds);
        expect(done.confirmedEnvironment).toBe("homologacion");
        expect(done.outcomes).toHaveLength(size);
        expect(done.outcomes.every((result: { outcome: string }) => result.outcome === "emitted")).toBe(true);
        expect(issue).toHaveBeenCalledTimes(size);
        const fiscalRows = await db.select({ number: comprobantes.cbteNro, state: comprobantes.estado }).from(comprobantes).orderBy(asc(comprobantes.cbteNro));
        expect(fiscalRows).toEqual(Array.from({ length: size }, (_, i) => ({ number: i + 1, state: "aprobado" })));
        console.info(`Durable ${redisRestart ? "Inngest + Redis" : "Inngest"} restart completed ${size} synthetic invoices exactly once`);
        return;
      }
      const after = await status();
      expect(after.attempt).toBe(first.attempt);
      expect(after.retryState).toBe("active");
      expect(after.failedAt).toBeNull();
      if (full) {
        expect(after.invoiceIds).toEqual(first.invoiceIds);
        expect(after.items.filter((item: { result: unknown }) => item.result)).toHaveLength(completedBeforeStop);
        expect((await dispatchResponse(first.attempt)).status).toBe(503);
        seams.simulate = true;
      }
      expect(await dispatchResponse(first.attempt)).toHaveProperty("status", 409);
      expect(issue).toHaveBeenCalledTimes(completedBeforeStop);
      seams.simulate = false;
      vi.stubEnv("EMISSIONS_ENABLED", "false");
      const recover = () => fetch(endpoint.replace(/emit$/, "recover"), {
        method: "POST", headers: { "content-type": "application/json", origin: appOrigin },
        body: JSON.stringify({ confirmRecovery: true, environment: "homologacion", requestId, attempt: first.attempt }),
      });
      const response = await recover();
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ pending: size - completedBeforeStop, recovered: 0, rejected: 0, unresolved: 0 });
      const paused = await status();
      expect(paused.retryState).toBe("retry");
      expect(paused.invoiceIds).toEqual(first.invoiceIds);
      expect(paused.attempt).not.toBe(first.attempt);
      expect((await recover()).status).toBe(409);
      expect((await dispatchResponse(paused.attempt)).status).toBe(503);
      expect(issue).toHaveBeenCalledTimes(completedBeforeStop);

      // Only the fake provider in this loopback rehearsal can complete the separate retry.
      injectFault = false;
      if (full) seams.simulate = true;
      else vi.stubEnv("EMISSIONS_ENABLED", "true");
      const resumed = await dispatch(paused.attempt);
      expect(resumed.invoiceIds).toEqual(first.invoiceIds);
      await waitFor("explicit recovery completed the original selection", async () => (await status()).retryState === "done", 130_000);
      expect(issue.mock.calls.map(([request]) => request.cbteNro)).toEqual(Array.from({ length: size }, (_, i) => i + 1));
      if (full) {
        seams.simulate = false;
        const done = await status();
        expect(done.invoiceIds).toEqual(first.invoiceIds);
        expect(done.outcomes).toHaveLength(size);
        expect(done.outcomes.every((result: { outcome: string }) => result.outcome === "emitted")).toBe(true);
        const rows = await db.select().from(comprobantes).orderBy(asc(comprobantes.cbteNro));
        expect(rows.map(row => [row.cbteNro, row.estado])).toEqual(Array.from({ length: size }, (_, i) => [i + 1, "aprobado"]));
        expect(new Set(rows.map(row => row.idempotencyKey)).size).toBe(size);
        expect(process.env.EMISSIONS_ENABLED).toBe("false");
      }
      console.info(`PostgreSQL recovery paused at ${completedBeforeStop}/${size}, then completed the original batch exactly once`);
      return;
    }
    const failed = await waitFor("Inngest terminal failure delivered to app", async () => {
      const view = await status();
      return view?.failedAt ? view : null;
    }, 130_000);
    expect(failed.attempt).toBe(first.attempt);
    expect(failed.retryState).toBe("retry");
    expect(failed.items.filter((item: { result: unknown }) => item.result)).toHaveLength(completedBeforeStop);
    expect(issue).toHaveBeenCalledTimes(completedBeforeStop);
    expect(await db.select().from(emissionRequests)).toHaveLength(1);

    injectFault = false;
    const retry = await dispatch(first.attempt);
    expect(retry.attempt).not.toBe(first.attempt);
    expect(retry.invoiceIds).toEqual(first.invoiceIds);
    const done = await waitFor("all synthetic invoices completed", async () => {
      const view = await status();
      return view?.retryState === "done" ? view : null;
    }, 155_000);
    expect(done.items).toHaveLength(size);
    expect(done.outcomes.every((result: { outcome: string }) => result.outcome === "emitted")).toBe(true);
    expect(issue).toHaveBeenCalledTimes(size);
    const fiscalRows = await db.select({ number: comprobantes.cbteNro, state: comprobantes.estado }).from(comprobantes).orderBy(asc(comprobantes.cbteNro));
    expect(fiscalRows).toEqual(Array.from({ length: size }, (_, i) => ({ number: i + 1, state: "aprobado" })));
    console.info(`Real terminal callback + isolated retry passed for ${size} rows`);
  } catch (error) {
    console.error(logs);
    throw error;
  } finally {
    seams.simulate = false;
    releaseStep();
    try { await stop(daemon); }
    finally {
      try { await redis?.dispose(); }
      finally {
        await Promise.all(ownedServers.filter(server => server.listening).map(close));
        await dbHandle.close();
        vi.unstubAllEnvs();
        const resolved = await realpath(dir);
        if (dirname(resolved) !== tempRoot || !basename(resolved).startsWith("facturly-rehearsal-")) {
          throw new Error("Refusing to remove a directory outside the owned rehearsal temp directory");
        }
        await rm(resolved, { recursive: true, force: true, maxRetries: 2 });
      }
    }
  }
});
