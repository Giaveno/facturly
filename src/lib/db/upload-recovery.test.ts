import { expect, it } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { readFile, readdir } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { getTableName, SQL } from "drizzle-orm";
import { getTableConfig, PgDialect } from "drizzle-orm/pg-core";
import { ocrDispatch, uploadFingerprints } from "./schema";

interface SnapshotColumn extends Record<string, unknown> { name: string; type: string; primaryKey: boolean; notNull: boolean; default?: unknown }
interface SnapshotTable extends Record<string, unknown> { name: string; schema: string; columns: Record<string, SnapshotColumn>; indexes: Record<string, unknown>; foreignKeys: Record<string, unknown> }
interface Snapshot extends Record<string, unknown> { id: string; prevId: string; version: string; dialect: string; tables: Record<string, SnapshotTable> }
interface Journal { version: string; dialect: string; entries: { idx: number; tag: string; version: string }[] }
function isRecord(value: unknown): value is Record<string, unknown> { return typeof value === "object" && value !== null && !Array.isArray(value); }
function isColumn(value: unknown): value is SnapshotColumn {
  return isRecord(value) && typeof value.name === "string" && typeof value.type === "string" && typeof value.primaryKey === "boolean" && typeof value.notNull === "boolean";
}
function isTable(value: unknown): value is SnapshotTable {
  return isRecord(value) && typeof value.name === "string" && typeof value.schema === "string" && isRecord(value.columns) && Object.values(value.columns).every(isColumn) && isRecord(value.indexes) && isRecord(value.foreignKeys);
}
function isSnapshot(value: unknown): value is Snapshot {
  return isRecord(value) && typeof value.id === "string" && typeof value.prevId === "string" && typeof value.version === "string" && typeof value.dialect === "string" && isRecord(value.tables) && Object.values(value.tables).every(isTable);
}
async function readSnapshot(path: string): Promise<Snapshot> {
  const value: unknown = JSON.parse(await readFile(path, "utf8"));
  if (!isSnapshot(value)) throw new Error("Invalid migration snapshot");
  return value;
}
function isJournal(value: unknown): value is Journal {
  return isRecord(value) && typeof value.version === "string" && typeof value.dialect === "string" && Array.isArray(value.entries) && value.entries.every((entry: unknown) => isRecord(entry) && typeof entry.idx === "number" && typeof entry.tag === "string" && typeof entry.version === "string");
}

it("snapshot 0014 extends 0013 and matches schema, journal and migrated database structure", async () => {
  const folder = fileURLToPath(new URL("../../../drizzle/", import.meta.url));
  const previous = await readSnapshot(`${folder}/meta/0013_snapshot.json`);
  const current = await readSnapshot(`${folder}/meta/0014_snapshot.json`);
  const journal: unknown = JSON.parse(await readFile(`${folder}/meta/_journal.json`, "utf8"));
  if (!isJournal(journal)) throw new Error("Invalid migration journal");
  expect(current.id).toMatch(/^[0-9a-f-]{36}$/);
  expect(current.prevId).toBe(previous.id);
  expect(current.id).not.toBe(previous.id);
  expect(current.version).toBe(journal.version);
  expect(current.dialect).toBe(journal.dialect);
  expect(journal.entries.at(-1)).toMatchObject({ idx: 14, tag: "0014_upload_recovery", version: current.version });
  expect(journal.entries.at(-2)).toMatchObject({ idx: 13, tag: "0013_operational_batches" });
  const additions = [ocrDispatch, uploadFingerprints].map(table => getTableConfig(table));
  expect(current).toEqual({ ...previous, id: current.id, prevId: previous.id, tables: { ...previous.tables, ...Object.fromEntries(additions.map(table => [`public.${table.name}`, current.tables[`public.${table.name}`]])) } });
  const db = new PGlite();
  try {
    for (const file of (await readdir(folder)).filter(file => file.endsWith(".sql")).sort()) await db.exec(await readFile(`${folder}/${file}`, "utf8"));
    for (const table of additions) {
      const metadata = current.tables[`public.${table.name}`]!;
      expect(metadata.name).toBe(table.name);
      expect(metadata.schema).toBe("");
      expect(metadata.columns).toEqual(Object.fromEntries(table.columns.map(column => [column.name, {
        name: column.name, type: column.getSQLType(), primaryKey: column.primary, notNull: column.notNull,
        ...(column.default === undefined ? {} : { default: column.default instanceof SQL ? new PgDialect().sqlToQuery(column.default).sql : column.default }),
      }])));
      expect(metadata.foreignKeys).toEqual(Object.fromEntries(table.foreignKeys.map(key => {
        const reference = key.reference();
        return [key.getName(), { name: key.getName(), tableFrom: table.name, tableTo: getTableName(reference.foreignTable), columnsFrom: reference.columns.map(column => column.name), columnsTo: reference.foreignColumns.map(column => column.name), onDelete: key.onDelete ?? "no action", onUpdate: key.onUpdate ?? "no action" }];
      })));
      expect(metadata).toMatchObject({ compositePrimaryKeys: {}, uniqueConstraints: {}, policies: {}, checkConstraints: {}, isRLSEnabled: false });
      const columns = await db.query<{ column_name: string; data_type: string; is_nullable: string; column_default: string | null }>("select column_name, data_type, is_nullable, column_default from information_schema.columns where table_schema = 'public' and table_name = $1", [table.name]);
      expect(Object.fromEntries(columns.rows.map(column => [column.column_name, { type: column.data_type.replace(" without time zone", ""), notNull: column.is_nullable === "NO", default: column.column_default }]))).toEqual(Object.fromEntries(Object.values(metadata.columns).map(column => [column.name, { type: column.type, notNull: column.notNull, default: column.default ?? null }])));
      const primary = await db.query<{ definition: string }>("select pg_get_constraintdef(oid) as definition from pg_constraint where conrelid = $1::regclass and contype = 'p'", [table.name]);
      expect(primary.rows).toEqual([{ definition: `PRIMARY KEY (${Object.values(metadata.columns).filter(column => column.primaryKey).map(column => column.name).join(", ")})` }]);
      const foreign = await db.query<{ definition: string }>("select pg_get_constraintdef(oid) as definition from pg_constraint where conrelid = $1::regclass and contype = 'f'", [table.name]);
      expect(foreign.rows).toEqual(table.foreignKeys.map(key => {
        const reference = key.reference();
        return { definition: `FOREIGN KEY (${reference.columns.map(column => column.name).join(", ")}) REFERENCES ${getTableName(reference.foreignTable)}(${reference.foreignColumns.map(column => column.name).join(", ")})${key.onDelete === "cascade" ? " ON DELETE CASCADE" : ""}` };
      }));
      const expectedIndexes = table.indexes.map(index => ({ name: index.config.name, columns: index.config.columns.map(column => {
        if (!("name" in column) || typeof column.name !== "string") throw new Error("Unexpected expression index");
        return { expression: column.name, isExpression: false, asc: true, nulls: "last" };
      }), isUnique: index.config.unique, concurrently: false, method: "btree", with: {} }));
      expect(metadata.indexes).toEqual(Object.fromEntries(expectedIndexes.map(index => [index.name, index])));
      const indexes = await db.query<{ indexname: string; indexdef: string }>("select indexname, indexdef from pg_indexes where schemaname = 'public' and tablename = $1 and indexname <> $2", [table.name, `${table.name}_pkey`]);
      expect(indexes.rows).toEqual(expectedIndexes.map(index => ({ indexname: index.name, indexdef: `CREATE ${index.isUnique ? "UNIQUE " : ""}INDEX ${index.name} ON public.${table.name} USING btree (${index.columns.map(column => column.expression).join(", ")})` })));
    }
  } finally { await db.close(); }
});

it("additive migration preserves history and backfills only pending OCR intents without invented hashes", async () => {
  const db = new PGlite();
  try {
    const folder = fileURLToPath(new URL("../../../drizzle/", import.meta.url));
    const files = (await readdir(folder)).filter(file => file.endsWith(".sql") && file < "0014").sort();
    for (const file of files) await db.exec(await readFile(`${folder}/${file}`, "utf8"));
    await db.exec(`
      INSERT INTO clients(id,cuit,razon_social,pto_vta,condicion_iva) VALUES ('00000000-0000-4000-8000-000000000001','20123456786','Legacy',1,'ri');
      INSERT INTO batches(id,client_id) VALUES ('00000000-0000-4000-8000-000000000002','00000000-0000-4000-8000-000000000001');
      INSERT INTO photos(id,batch_id,storage_key) VALUES ('00000000-0000-4000-8000-000000000003','00000000-0000-4000-8000-000000000002','legacy.jpg');
      INSERT INTO ocr_rows(id,photo_id,fields,confidence,status) VALUES
        ('00000000-0000-4000-8000-000000000004','00000000-0000-4000-8000-000000000003','{"name":"","date":"","amount":0}','{}','PENDING'),
        ('00000000-0000-4000-8000-000000000005','00000000-0000-4000-8000-000000000003','{"name":"Legacy","date":"2026-10-28","amount":100}','{}','FAILED');
    `);
    const before = await db.query("select * from ocr_rows order by id");
    await db.exec(await readFile(`${folder}/0014_upload_recovery.sql`, "utf8"));
    expect(await db.query("select * from ocr_rows order by id")).toEqual(before);
    expect((await db.query("select row_id from ocr_dispatch")).rows).toEqual([{ row_id: "00000000-0000-4000-8000-000000000004" }]);
    expect((await db.query("select * from upload_fingerprints")).rows).toEqual([]);
  } finally { await db.close(); }
});
