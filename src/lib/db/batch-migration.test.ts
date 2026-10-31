import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import { describe, expect, it } from "vitest";
import previousSnapshot from "../../../drizzle/meta/0012_snapshot.json";
import batchSnapshot from "../../../drizzle/meta/0013_snapshot.json";

describe("operational batch migration", () => {
  it("advances snapshot lineage with only the two additive batch columns", () => {
    const { id: previousId, prevId: previousParent, ...previous } = previousSnapshot;
    const { id, prevId, ...current } = batchSnapshot;
    const { name, closed_at: closedAt, ...columns } = current.tables["public.batches"].columns;
    expect(id).not.toBe(previousId);
    expect(prevId).toBe(previousId);
    expect(previousParent).toBeTruthy();
    expect(name).toMatchObject({ type: "text", notNull: true });
    expect(closedAt).toMatchObject({ type: "timestamp", notNull: false });
    expect({ ...current, tables: { ...current.tables, "public.batches": { ...current.tables["public.batches"], columns } } }).toEqual(previous);
  });
  it("backfills readable names without changing old ownership, IDs or dates", async () => {
    const db = new PGlite();
    try {
      await db.exec("CREATE TABLE batches (id uuid PRIMARY KEY, client_id uuid NOT NULL, created_at timestamp NOT NULL DEFAULT now())");
      await db.exec("INSERT INTO batches (id, client_id, created_at) VALUES ('11111111-1111-4111-8111-111111111111', '22222222-2222-4222-8222-222222222222', '2026-04-01 12:00:00')");
      const before = (await db.query("SELECT id, client_id, created_at FROM batches")).rows;
      await db.exec(await readFile(new URL("../../../drizzle/0013_operational_batches.sql", import.meta.url), "utf8"));
      expect((await db.query("SELECT id, client_id, created_at FROM batches")).rows).toEqual(before);
      expect((await db.query("SELECT name, closed_at FROM batches")).rows).toEqual([{ name: "Lote 2026-04-01 · 11111111", closed_at: null }]);
      await db.exec("INSERT INTO batches (id, client_id) VALUES ('33333333-3333-4333-8333-333333333333', '22222222-2222-4222-8222-222222222222')");
      expect((await db.query<{ name: string }>("SELECT name FROM batches WHERE id = '33333333-3333-4333-8333-333333333333'")).rows[0]?.name).toMatch(/^Lote /);
    } finally { await db.close(); }
  });
});
