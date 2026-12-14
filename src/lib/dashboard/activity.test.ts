import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { createTestDb } from "@/test-support/test-db";
import { auditLog } from "@/lib/db/schema";
import type { Db } from "@/lib/db/types";
import { getDashboardActivity } from "./activity";

let handle: Awaited<ReturnType<typeof createTestDb>>;
beforeAll(async () => { handle = await createTestDb(); });
afterAll(async () => { await handle?.close(); });

function syntheticResult(rows: unknown): Db {
  return new Proxy(handle.db, {
    get(target, property, receiver) {
      if (property === "select") return () => ({
        from: () => ({ where: () => ({ orderBy: () => ({ limit: async () => rows }) }) }),
      });
      return Reflect.get(target, property, receiver);
    },
  });
}

it("returns a real empty state without writes", async () => {
  expect(await getDashboardActivity(handle.db)).toEqual({ status: "ready", events: [] });
  expect(await handle.db.select().from(auditLog)).toEqual([]);
});

it("filters in SQL before the limit, orders ties deterministically and selects only safe columns", async () => {
  const actions = ["batch.closed", "invoice.approved", "invoice.rejected", "batch.renamed", "credentials.updated", "auth.login", "unknown.synthetic"];
  await handle.db.insert(auditLog).values(actions.map((action, index) => ({
    id: `00000000-0000-4000-8000-${String(index + 1).padStart(12, "0")}`,
    action,
    actor: "SENSITIVE_ACTOR_SENTINEL",
    payload: { reason: "SENSITIVE_REJECTION_SENTINEL", credential: "SENSITIVE_CREDENTIAL_SENTINEL" },
    createdAt: new Date(index === 0 ? "2020-01-01T00:00:00.000Z" : "2026-11-11T02:30:00.000Z"),
  })));
  const before = await handle.db.select().from(auditLog);
  const select = vi.spyOn(handle.db, "select");
  const result = await getDashboardActivity(handle.db);
  expect(select).toHaveBeenCalledExactlyOnceWith({ id: auditLog.id, action: auditLog.action, createdAt: auditLog.createdAt });
  select.mockRestore();
  expect(result).toEqual({ status: "ready", events: [
    { id: "00000000-0000-4000-8000-000000000004", action: "batch.renamed", createdAt: "2026-11-11T02:30:00.000Z" },
    { id: "00000000-0000-4000-8000-000000000003", action: "invoice.rejected", createdAt: "2026-11-11T02:30:00.000Z" },
    { id: "00000000-0000-4000-8000-000000000002", action: "invoice.approved", createdAt: "2026-11-11T02:30:00.000Z" },
  ] });
  expect(JSON.stringify(result)).not.toMatch(/SENSITIVE|credentials|auth.login|unknown/);
  expect(await handle.db.select().from(auditLog)).toEqual(before);
});

it("serializes every supported action without reading extra properties", async () => {
  for (const action of ["invoice.approved", "invoice.rejected", "batch.renamed", "batch.closed"]) {
    const row = { id: "synthetic", action, createdAt: new Date("2026-11-11T02:30:00Z"),
      get actor() { throw new Error("must not read actor"); },
      get payload() { throw new Error("must not read payload"); },
      get invoiceId() { throw new Error("must not read fiscal reference"); },
      get rowId() { throw new Error("must not read row reference"); },
    };
    expect(await getDashboardActivity(syntheticResult([row]))).toEqual({ status: "ready", events: [{ id: "synthetic", action, createdAt: "2026-11-11T02:30:00.000Z" }] });
  }
});

it.each(["credentials.updated", "auth.login", "unknown.synthetic", "invoice.approved.secret"])("fails closed if runtime results contain %s", async action => {
  expect(await getDashboardActivity(syntheticResult([{ id: "synthetic", action, createdAt: new Date() }]))).toEqual({ status: "unavailable" });
});

it.each([new Date("invalid"), null, "2026-11-11", 0])("fails closed for an invalid runtime timestamp %s", async createdAt => {
  expect(await getDashboardActivity(syntheticResult([{ id: "synthetic", action: "invoice.approved", createdAt }]))).toEqual({ status: "unavailable" });
});

it.each([null, {}, [null], [{ action: "invoice.approved", createdAt: new Date() }]])("fails closed for a malformed runtime result %s", async rows => {
  expect(await getDashboardActivity(syntheticResult(rows))).toEqual({ status: "unavailable" });
});

it("contains read failures without exposing their message or changing stored records", async () => {
  const before = await handle.db.select().from(auditLog);
  const select = vi.spyOn(handle.db, "select").mockImplementationOnce(() => { throw new Error("SENSITIVE_FAILURE_SENTINEL"); });
  expect(await getDashboardActivity(handle.db)).toEqual({ status: "unavailable" });
  select.mockRestore();
  expect(await handle.db.select().from(auditLog)).toEqual(before);
});
