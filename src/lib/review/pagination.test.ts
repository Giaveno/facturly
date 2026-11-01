import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { preProcessFile } from "typescript";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb } from "@/test-support/test-db";
import { auditLog, batches, clients, invoices, ocrRows, photos } from "@/lib/db/schema";
import { listReviewPage } from "./pagination";
import { rejectInvoice } from "./workflow";
import { closeBatch, listBatches } from "@/lib/batches/batches";
import { classifyReviewState, projectInvoiceStatus } from "./queue";
import { eq } from "drizzle-orm";
import { parseReviewQuery } from "./query";

describe("bounded review browsing", () => {
  let handle: Awaited<ReturnType<typeof createTestDb>>;
  let company: string;
  let batch: string;
  const ids: string[] = [];
  beforeAll(async () => {
    handle = await createTestDb();
    const [issuer] = await handle.db.insert(clients).values({ cuit: "20123456786", razonSocial: "Issuer", ptoVta: 1, condicionIva: "ri" }).returning();
    company = issuer!.id;
    const [group] = await handle.db.insert(batches).values({ clientId: company, name: "Volume" }).returning();
    batch = group!.id;
    const [photo] = await handle.db.insert(photos).values({ batchId: batch, storageKey: "synthetic" }).returning();
    for (let index = 0; index < 63; index++) {
      const id = `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`;
      ids.push(id);
      await handle.db.insert(ocrRows).values({ id, photoId: photo!.id, confidence: {}, status: "CONFIDENT", createdAt: new Date("2026-04-01T00:00:00Z"), fields: { name: index < 60 ? "Match" : "Other", date: index % 2 ? "2026-04-02" : "2026-04-01", amount: 100 } });
      if (index >= 30) await handle.db.insert(invoices).values({ ocrRowId: id, clientId: company, status: index < 60 ? "REVIEWED" : "EMITTED" });
    }
  });
  afterAll(async () => { await handle.close(); });
  const query = (params: Record<string, string> = {}) => parseReviewQuery(params);
  it("returns only a stable bounded page and complete counters without writing invoices or audit", async () => {
    const before = { invoices: await handle.db.select().from(invoices), rows: await handle.db.select().from(ocrRows), photos: await handle.db.select().from(photos), audits: await handle.db.select().from(auditLog) };
    const first = await listReviewPage(handle.db, query());
    const second = await listReviewPage(handle.db, query({ page: "2" }));
    expect(first.rows.map(row => row.rowId)).toEqual(ids.slice(0, 25));
    expect(second.rows.map(row => row.rowId)).toEqual(ids.slice(25, 30));
    expect(first).toMatchObject({ total: 30, page: 1, pageCount: 2, counts: { pending: 30, reviewed: 30, history: 3 } });
    expect(second.counts).toEqual(first.counts);
    expect(await listReviewPage(handle.db, query())).toEqual(first);
    expect({ invoices: await handle.db.select().from(invoices), rows: await handle.db.select().from(ocrRows), photos: await handle.db.select().from(photos), audits: await handle.db.select().from(auditLog) }).toEqual(before);
  });
  it("ANDs search/company/batch/status and includes both date boundaries", async () => {
    const result = await listReviewPage(handle.db, query({ q: "match", company, batch, status: "reviewed", from: "2026-04-01", to: "2026-04-02" }));
    expect(result.total).toBe(30);
    expect(result.counts).toMatchObject({ pending: 30, reviewed: 30, history: 0 });
    const day = await listReviewPage(handle.db, query({ q: "Match", company, batch, from: "2026-04-02", to: "2026-04-02" }));
    expect(day.rows.map(row => row.rowId)).toEqual(ids.slice(0, 30).filter((_, index) => index % 2));
    expect((await listReviewPage(handle.db, query({ company: randomUUID(), batch }))).total).toBe(0);
    expect((await listReviewPage(handle.db, query({ q: "%" }))).total).toBe(0);
  });
  it("clamps obsolete pages and resolves an explicit original outside the default queue and page", async () => {
    expect(await listReviewPage(handle.db, query({ page: "9999" }))).toMatchObject({ page: 2, total: 30 });
    const original = await listReviewPage(handle.db, query({ ticket: ids[62]!, q: "does not match", page: "999" }));
    expect(original.query.status).toBe("history");
    expect(original.rows.map(row => row.rowId)).toContain(ids[62]);
    expect(original.selectedRowId).toBe(ids[62]);
    const missing = await listReviewPage(handle.db, query({ ticket: randomUUID() }));
    expect(missing.rows).toEqual([]);
    expect(missing.missingTicket).toBe(true);
    const invalid = await listReviewPage(handle.db, query({ batch: "invalid" }));
    expect(invalid.rows).toEqual([]);
    expect(invalid.total).toBe(0);
    const empty = await listReviewPage(handle.db, query({ q: "absent", page: "99" }));
    expect(empty).toMatchObject({ rows: [], page: 1, pageCount: 1, total: 0 });
  });
  it("keeps canonical projection and all batch counts complete and does not page closure checks", async () => {
    const expected = new Map((await handle.db.select().from(invoices)).map(invoice => [invoice.ocrRowId, invoice]));
    for (const status of ["pending", "reviewed", "history"] as const) {
      const result = await listReviewPage(handle.db, query({ status, page: "2" }));
      for (const row of result.rows) expect(classifyReviewState(projectInvoiceStatus(expected.get(row.rowId)?.status ?? "PENDING"), row.status, row.failed)).toBe(status);
    }
    const projection = (await listBatches(handle.db)).find(item => item.id === batch);
    expect(projection).toMatchObject({ ticketCount: 63, counts: { pending: 30, reviewed: 30, history: 3 } });
    await expect(closeBatch(handle.db, batch)).rejects.toThrow("Batch still has unfinished work");
    expect((await listBatches(handle.db)).find(item => item.id === batch)).toEqual(projection);
  });
  it("returns to the previous nonempty page after completing its final item", async () => {
    const page = await listReviewPage(handle.db, query({ status: "reviewed", page: "2", selected: ids[59]! }));
    expect(page.rows).toHaveLength(5);
    for (const row of page.rows) await rejectInvoice(handle.db, row.invoiceId, "Synthetic completion");
    const next = await listReviewPage(handle.db, page.query);
    expect(next).toMatchObject({ page: 1, pageCount: 1, total: 25, counts: { reviewed: 25, rejected: 5 } });
    expect(next.rows).toHaveLength(25);
    expect(next.rows.some(row => row.rowId === ids[59])).toBe(false);
    const row = next.rows[5]!;
    await handle.db.update(ocrRows).set({ fields: { ...row.fields, name: "Correction" } }).where(eq(ocrRows.id, row.rowId));
    const refreshed = await listReviewPage(handle.db, { ...next.query, selected: row.rowId });
    expect(refreshed).toMatchObject({ page: 1, selectedRowId: row.rowId });
    expect(refreshed.rows.find(item => item.rowId === row.rowId)?.fields.name).toBe("Correction");
  });
});

describe("review query client boundary", () => {
  it("keeps the entire static query dependency graph in browser-safe modules", () => {
    const root = resolve("src");
    const allowed = new Set([
      resolve(root, "lib/review/query.ts"),
      resolve(root, "lib/review/queue.ts"),
      resolve(root, "lib/uuid.ts"),
    ]);
    const visited = new Set<string>();
    function visit(path: string): void {
      expect(allowed.has(path), `Unexpected client dependency: ${path}`).toBe(true);
      if (visited.has(path)) return;
      visited.add(path);
      const source = readFileSync(path, "utf8");
      for (const dependency of preProcessFile(source).importedFiles) {
        const name = dependency.fileName;
        expect(name.startsWith("@/") || name.startsWith("."), `Nonlocal client dependency: ${name}`).toBe(true);
        visit(resolve(name.startsWith("@/") ? root : dirname(path), `${name.startsWith("@/") ? name.slice(2) : name}.ts`));
      }
    }
    visit(resolve(root, "lib/review/query.ts"));
  });
});

describe("review URL normalization", () => {
  it("normalizes missing/invalid pagination and filters deterministically", () => {
    expect(parseReviewQuery({})).toMatchObject({ page: 1, status: "pending", q: "" });
    for (const page of ["0", "-1", "1.5", "NaN", "9007199254740993"]) expect(parseReviewQuery({ page }).page).toBe(1);
    expect(parseReviewQuery({ page: ["2", "3"], status: "unknown", from: "2026-02-30", to: "tomorrow" })).toMatchObject({ page: 1, status: "pending", from: "", to: "" });
    expect(parseReviewQuery({ company: "bad", batch: "bad", ticket: "bad" }).invalid).toBe(true);
    expect(parseReviewQuery({ from: "2026-04-03", to: "2026-04-01" }).invalid).toBe(true);
  });
});
