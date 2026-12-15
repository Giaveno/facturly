import "./offline-setup";
import { fiscalDate } from "@/domain/fiscal-date";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { asc } from "drizzle-orm";
import { ArcaGatewayFake } from "@/adapters/arca/arca-gateway.fake";
import { clients, comprobantes, emissionSeriesClaims } from "@/lib/db/schema";
import { recoverBatch } from "@/lib/emission/recover-batch";
import { createEmissionRequest, executeEmissionRequest, getEmissionRequest } from "@/lib/emission/request-emission";
import { confirmInvoiceImport, previewInvoiceImport } from "@/lib/invoice-import/service";
import { generateInvoiceTemplate } from "@/lib/invoice-import/template";
import type { ArcaGateway, FECAEReq, IssueInvoiceResult } from "@/ports/arca-gateway";
import { createTestDb } from "./test-db";

const cuit = "20123456786";
process.env.EMISSIONS_ENABLED = "false";
const count = process.argv[4] === "500" ? 500 : 6;
const crashAt = count === 500 ? 250 : 2;
const numbers = Array.from({ length: count }, (_, i) => i + 1);
// Only this isolated fake dependency models a dispatch. The process remains paused.
const env = { ARCA_ENV: "homologacion", EMISSIONS_ENABLED: "true" } as const;
type Authorization = { request: FECAEReq; result: IssueInvoiceResult };
type Batch = { id: string; attempt: string; batchId: string };

async function run() {
  const [phase, dir] = process.argv.slice(2);
  assert(process.env.NODE_ENV === "test" && (phase === "crash" || phase === "resume"));
  assert(dir && basename(dir).startsWith("facturly-worker-restart-"));
  const ledger = join(dir, "fake-arca.jsonl");
  const batchPath = join(dir, "batch.json");
  const accepted: Authorization[] = phase === "crash" ? [] :
    readFileSync(ledger, "utf8").trim().split("\n").map(line => JSON.parse(line));
  const calls: string[] = [];
  const now = () => new Date();
  const fake = new ArcaGatewayFake(undefined, now);
  const sameSeries = (request: FECAEReq, issuer: string, pos: number, type: number) =>
    request.cuit === issuer && request.ptoVta === pos && request.cbteTipo === type;
  const gateway: ArcaGateway = {
    getIvaCondition: fake.getIvaCondition.bind(fake),
    ultimoAutorizado: async (issuer, pos, type) =>
      Math.max(0, ...accepted.filter(({ request }) => sameSeries(request, issuer, pos, type)).map(({ result }) => result.cbteNro)),
    consultInvoice: async request => {
      calls.push(`consult:${request.cbteNro}`);
      const prior = accepted.find(entry => sameSeries(entry.request, request.cuit, request.ptoVta, request.cbteTipo)
        && entry.request.cbteNro === request.cbteNro);
      return prior?.result ?? null;
    },
    issueInvoice: async (request, beforeDispatch, onDispatched) => {
      await beforeDispatch?.();
      calls.push(`issue:${request.cbteNro}`);
      assert.equal(request.cbteNro, await gateway.ultimoAutorizado(request.cuit, request.ptoVta, request.cbteTipo) + 1);
      onDispatched?.();
      const result = { cbteNro: request.cbteNro, cae: String(71_000_000_000_000 + request.cbteNro), caeFchVto: "2099-01-01" };
      const entry = { request, result };
      appendFileSync(ledger, JSON.stringify(entry) + "\n", { flush: true });
      accepted.push(entry);
      // Exit before the caller receives the result or runs catch/finally.
      if (phase === "crash" && request.cbteNro === crashAt) process.exit(73);
      return result;
    },
  };
  const handle = await createTestDb(join(dir, "db"));
  const { db } = handle;
  const deps = { db, gateway, env, now };
  const fiscalRows = () => db.select().from(comprobantes).orderBy(asc(comprobantes.cbteNro));
  try {
    if (phase === "crash") {
      const [client] = await db.insert(clients)
        .values({ cuit, razonSocial: "Synthetic crash test", condicionIva: "exento", ptoVta: 1 }).returning();
      assert(client);
      const rows = Array.from({ length: count }, (_, i) =>
        [`restart-${i + 1}`, fiscalDate(now()), "Consumidor final", "", "", "Synthetic item", 1, 1, "100", "100", ""]);
      const input = { clientId: client.id, bytes: generateInvoiceTemplate(rows), fileName: "synthetic-restart.xlsx", environment: env.ARCA_ENV };
      const preview = await previewInvoiceImport(db, input);
      assert.deepEqual(preview.errors, []);
      const imported = await confirmInvoiceImport(db, { ...input, binding: preview.binding }, { gateway: () => gateway, clock: now });
      assert.equal(imported.approvedCount, count);
      assert.deepEqual(calls, []);
      const batchId = imported.receipt.batchId;
      const request = await createEmissionRequest(db, randomUUID(), { batchId }, env.ARCA_ENV, false, env);
      const batch: Batch = { id: request.id, attempt: request.attempt, batchId };
      writeFileSync(batchPath, JSON.stringify(batch), { flush: true });
      await executeEmissionRequest(deps, request.id, request.attempt);
      assert.fail("Worker did not exit at the fake provider's planned authorization");
    }

    const batch: Batch = JSON.parse(readFileSync(batchPath, "utf8"));
    const retryOriginal = () => createEmissionRequest(db, batch.id, { batchId: batch.batchId }, env.ARCA_ENV, true, env, batch.attempt);
    const original = await getEmissionRequest(db, batch.id);
    assert(original && original.attempt === batch.attempt);
    assert.deepEqual(original.invoiceIds.map(id => original.items.find(item => item.invoiceId === id)?.state),
      numbers.map(n => n < crashAt ? "completed" : n === crashAt ? "processing" : "queued"));
    const before = await fiscalRows();
    assert.deepEqual(before.map(row => [row.cbteNro, row.estado]), numbers.slice(0, crashAt).map(n => [n, n === crashAt ? "pendiente" : "aprobado"]));
    const pending = before[crashAt - 1];
    assert(pending && pending.cae === null);
    assert.deepEqual(accepted.map(entry => entry.request.cbteNro), numbers.slice(0, crashAt));
    const lostCae = accepted[crashAt - 1]?.result.cae;
    assert(lostCae);
    await assert.rejects(retryOriginal(), { status: 409, message: /sigue programada/ });
    const [claim] = await db.select().from(emissionSeriesClaims);
    assert(claim?.owner);
    const paused = { ...env, EMISSIONS_ENABLED: "false" };
    const recoverAt = (time: number, attempt: string) => recoverBatch({
      db, gateway: () => gateway, env: paused, now: () => new Date(time),
    }, { requestId: batch.id, attempt, batchId: batch.batchId, environment: env.ARCA_ENV });
    await assert.rejects(recoverAt(claim.leaseExpiresAtMs - 1, batch.attempt), { status: 409 });
    const disconnected = { ...gateway, consultInvoice: async () => { throw new Error("offline"); } };
    assert.deepEqual(await recoverBatch({
      db, gateway: () => disconnected, env: paused, now: () => new Date(claim.leaseExpiresAtMs + 1),
    }, { requestId: batch.id, attempt: batch.attempt, batchId: batch.batchId, environment: env.ARCA_ENV }),
      { pending: count - crashAt, unresolved: 1, recovered: 0, rejected: 0 });
    assert.deepEqual(calls, []);
    const waiting = await getEmissionRequest(db, batch.id);
    assert(waiting && waiting.retryState === "reconcile");
    await assert.rejects(executeEmissionRequest(deps, batch.id, batch.attempt), { status: 409 });
    await assert.rejects(retryOriginal(), { status: 409 });
    assert.deepEqual(await recoverAt(claim.leaseExpiresAtMs + 900_000, waiting.attempt),
      { pending: count - crashAt, unresolved: 0, recovered: 1, rejected: 0 });
    assert.deepEqual(calls, ["consult:" + crashAt]);
    const recovered = (await fiscalRows())[crashAt - 1];
    assert(recovered && recovered.id === pending.id && recovered.estado === "aprobado" && recovered.cae === lostCae);

    const stopped = await getEmissionRequest(db, batch.id);
    assert(stopped && stopped.retryState === "retry");
    assert.deepEqual(stopped.invoiceIds, original.invoiceIds);
    const retry = await createEmissionRequest(db, batch.id, { batchId: batch.batchId }, env.ARCA_ENV, true, env, stopped.attempt);
    assert.notEqual(retry.attempt, batch.attempt);
    const outcomes = await executeEmissionRequest(deps, batch.id, retry.attempt);
    assert.deepEqual(outcomes.map(outcome => outcome.outcome),
      numbers.map(n => n === crashAt ? "already_emitted" : "emitted"));
    await executeEmissionRequest(deps, batch.id, retry.attempt);
    assert.deepEqual(calls, ["consult:" + crashAt, ...numbers.slice(crashAt).map(n => "issue:" + n)]);
    const finalRows = await fiscalRows();
    assert.deepEqual(accepted.map(entry => entry.request.cbteNro), numbers);
    assert.deepEqual(finalRows.map(row => [row.cbteNro, row.estado, row.cae]),
      accepted.map(entry => [entry.request.cbteNro, "aprobado", entry.result.cae]));
    assert.equal(new Set(finalRows.map(row => row.idempotencyKey)).size, count);
    assert.equal(new Set(finalRows.map(row => row.cae)).size, count);
    assert.equal(finalRows.reduce((sum, row) => sum + row.importeTotalCentavos, 0), count * 10000);
    assert.equal((await getEmissionRequest(db, batch.id))?.retryState, "done");
    assert.equal(process.env.EMISSIONS_ENABLED, "false");
    console.info(JSON.stringify({ count, crashAt, recovered: 1, resumed: count - crashAt, unique: finalRows.length }));
  } finally {
    await handle.close();
  }
}

run().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
