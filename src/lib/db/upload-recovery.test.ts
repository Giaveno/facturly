import { expect, it } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { readFile, readdir } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { getTableName, SQL } from "drizzle-orm";
import { getTableConfig, PgDialect } from "drizzle-orm/pg-core";
import { emissionRequestItems, emissionRequests, historyFiscalEvidence, historyImportObservations, historyImportReceipts, ocrDispatch, uploadFingerprints } from "./schema";
import { generateDrizzleJson } from "drizzle-kit/api";
import * as schema from "./schema";
import { drizzle } from "drizzle-orm/pglite";
import { getEmissionRequest } from "@/lib/emission/request-emission";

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

function snapshotTables(tables: Record<string, unknown>, previousId: string, index: number) {
  const generated = generateDrizzleJson(tables, previousId).tables;
  const types = generated["public.comprobantes"]?.checkConstraints.comprobantes_cbte_tipo_check;
  if (types && index < 20) types.value = '"comprobantes"."cbte_tipo" IN (1, 3, 6, 8, 11, 13)';
  // Compare the serialized schema as of the migration, not later additions.
  const requests = generated["public.emission_requests"];
  if (requests && index < 19) Reflect.deleteProperty(requests.columns, "failed_at");
  if (requests && index < 18) {
    Reflect.deleteProperty(requests.columns, "confirmed_environment");
    Reflect.deleteProperty(requests.checkConstraints, "emission_requests_confirmed_environment_check");
  }
  return JSON.parse(JSON.stringify(generated));
}

it.each([
  { currentIndex: 14, previousIndex: 13, currentTag: "0014_upload_recovery", previousTag: "0013_operational_batches", tables: [ocrDispatch, uploadFingerprints] },
  { currentIndex: 15, previousIndex: 14, currentTag: "0015_history_imports", previousTag: "0014_upload_recovery", tables: [historyImportReceipts, historyFiscalEvidence, historyImportObservations] },
  { currentIndex: 16, previousIndex: 15, currentTag: "0016_explicit_emission_requests", previousTag: "0015_history_imports", tables: [emissionRequests, emissionRequestItems] },
])("snapshot $currentIndex extends $previousIndex and matches schema, journal and migrated database structure", async ({ currentIndex, previousIndex, currentTag, previousTag, tables }) => {
  const folder = fileURLToPath(new URL("../../../drizzle/", import.meta.url));
  const previous = await readSnapshot(`${folder}/meta/${String(previousIndex).padStart(4, "0")}_snapshot.json`);
  const current = await readSnapshot(`${folder}/meta/${String(currentIndex).padStart(4, "0")}_snapshot.json`);
  const journal: unknown = JSON.parse(await readFile(`${folder}/meta/_journal.json`, "utf8"));
  if (!isJournal(journal)) throw new Error("Invalid migration journal");
  expect(current.id).toMatch(/^[0-9a-f-]{36}$/);
  expect(current.prevId).toBe(previous.id);
  expect(current.id).not.toBe(previous.id);
  expect(current.version).toBe(journal.version);
  expect(current.dialect).toBe(journal.dialect);
  expect(journal.entries.filter(entry => entry.idx === currentIndex)).toHaveLength(1);
  expect(journal.entries.find(entry => entry.idx === currentIndex)).toMatchObject({ idx: currentIndex, tag: currentTag, version: current.version });
  expect(journal.entries.find(entry => entry.idx === previousIndex)).toMatchObject({ idx: previousIndex, tag: previousTag });
  const additions = tables.map(table => getTableConfig(table));
  if (currentIndex >= 15) {
    const generated = snapshotTables(Object.fromEntries(tables.map(table => [getTableName(table), table])), previous.id, currentIndex);
    expect(Object.fromEntries(additions.map(table => [`public.${table.name}`, current.tables[`public.${table.name}`]]))).toEqual(generated);
  }
  expect(current).toEqual({ ...previous, id: current.id, prevId: previous.id, tables: { ...previous.tables, ...Object.fromEntries(additions.map(table => [`public.${table.name}`, current.tables[`public.${table.name}`]])) } });
  const db = new PGlite();
  try {
    for (const file of (await readdir(folder)).filter(file => file.endsWith(".sql") && Number(file.slice(0, 4)) <= currentIndex).sort()) await db.exec(await readFile(`${folder}/${file}`, "utf8"));
    for (const table of additions) {
      const metadata = current.tables[`public.${table.name}`]!;
      expect(metadata.name).toBe(table.name);
      expect(metadata.schema).toBe("");
      const laterRequestColumns = table.name === "emission_requests" && currentIndex === 16 ? ["confirmed_environment", "failed_at"] : [];
      expect(metadata.columns).toEqual(Object.fromEntries(table.columns.filter(column => !laterRequestColumns.includes(column.name)).map(column => [column.name, {
        name: column.name, type: column.getSQLType(), primaryKey: column.primary, notNull: column.notNull,
        ...(column.default === undefined ? {} : { default: column.default instanceof SQL ? new PgDialect().sqlToQuery(column.default).sql : typeof column.default === "string" ? `'${column.default.replace(/'/g, "''")}'` : column.default }),
      }])));
      expect(metadata.foreignKeys).toEqual(Object.fromEntries(table.foreignKeys.map(key => {
        const reference = key.reference();
        return [key.getName(), { name: key.getName(), tableFrom: table.name, tableTo: getTableName(reference.foreignTable), columnsFrom: reference.columns.map(column => column.name), columnsTo: reference.foreignColumns.map(column => column.name), onDelete: key.onDelete ?? "no action", onUpdate: key.onUpdate ?? "no action" }];
      })));
      const expectedChecks = table.checks.filter(check => !(laterRequestColumns.length && check.name === "emission_requests_confirmed_environment_check")).map(check => ({ name: check.name, value: new PgDialect().sqlToQuery(check.value).sql }));
      expect(metadata).toMatchObject({ compositePrimaryKeys: {}, uniqueConstraints: {}, policies: {}, checkConstraints: Object.fromEntries(expectedChecks.map(check => [check.name, check])), isRLSEnabled: false });
      if (currentIndex >= 15) {
        const checks = await db.query<{ conname: string; expression: string }>("select conname, pg_get_expr(conbin, conrelid) as expression from pg_constraint where conrelid = $1::regclass and contype = 'c' order by conname", [table.name]);
        expect(checks.rows.map(check => check.conname)).toEqual(expectedChecks.map(check => check.name).sort());
        for (const check of expectedChecks) {
          const name = `${check.name}_snapshot`;
          await db.exec(`ALTER TABLE "${table.name}" ADD CONSTRAINT "${name}" CHECK (${check.value})`);
          const canonical = await db.query<{ expression: string }>("select pg_get_expr(conbin, conrelid) as expression from pg_constraint where conrelid = $1::regclass and conname = $2", [table.name, name]);
          expect(canonical.rows[0]?.expression).toBe(checks.rows.find(row => row.conname === check.name)?.expression);
        }
      }
      const columns = await db.query<{ column_name: string; data_type: string; is_nullable: string; column_default: string | null }>("select column_name, data_type, is_nullable, column_default from information_schema.columns where table_schema = 'public' and table_name = $1", [table.name]);
      expect(Object.fromEntries(columns.rows.map(column => [column.column_name, { type: column.data_type.replace(" without time zone", ""), notNull: column.is_nullable === "NO", default: column.column_default?.replace(/::text$/, "") ?? null }]))).toEqual(Object.fromEntries(Object.values(metadata.columns).map(column => [column.name, { type: column.type, notNull: column.notNull, default: column.default ?? null }])));
      const primary = await db.query<{ definition: string }>("select pg_get_constraintdef(oid) as definition from pg_constraint where conrelid = $1::regclass and contype = 'p'", [table.name]);
      const primaryColumns = Object.values(metadata.columns).filter(column => column.primaryKey).map(column => column.name);
      expect(primary.rows).toEqual(primaryColumns.length ? [{ definition: `PRIMARY KEY (${primaryColumns.join(", ")})` }] : []);
      if (currentIndex >= 15) {
        const names = await db.query<{ conname: string }>("select conname from pg_constraint where conrelid = $1::regclass and contype = 'f' order by conname", [table.name]);
        expect(names.rows.map(row => row.conname)).toEqual(table.foreignKeys.map(key => key.getName()).sort());
      }
      const foreign = await db.query<{ definition: string }>("select pg_get_constraintdef(oid) as definition from pg_constraint where conrelid = $1::regclass and contype = 'f'", [table.name]);
      expect(foreign.rows.map(row => row.definition).sort()).toEqual(table.foreignKeys.map(key => {
        const reference = key.reference();
        return `FOREIGN KEY (${reference.columns.map(column => column.name).join(", ")}) REFERENCES ${getTableName(reference.foreignTable)}(${reference.foreignColumns.map(column => column.name).join(", ")})${key.onDelete === "cascade" ? " ON DELETE CASCADE" : ""}`;
      }).sort());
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

it("0017 snapshot matches the schema and preserves OCR records while requiring exactly one real source", async () => {
  const folder = fileURLToPath(new URL("../../../drizzle/", import.meta.url));
  const previous = await readSnapshot(`${folder}/meta/0016_snapshot.json`);
  const current = await readSnapshot(`${folder}/meta/0017_snapshot.json`);
  const journal: unknown = JSON.parse(await readFile(`${folder}/meta/_journal.json`, "utf8"));
  if (!isJournal(journal)) throw new Error("Invalid migration journal");
  expect(current.prevId).toBe(previous.id);
  expect(current.tables).toEqual(snapshotTables(schema, previous.id, 17));
  expect(journal.entries.filter(entry => entry.idx === 17)).toEqual([{ idx: 17, version: "7", when: expect.any(Number), tag: "0017_excel_invoice_sources", breakpoints: true }]);
  const changed = new Set(["public.invoices", "public.comprobantes"]);
  for (const [name, table] of Object.entries(previous.tables)) if (!changed.has(name)) expect(current.tables[name]).toEqual(table);
  const db = new PGlite();
  try {
    for (const file of (await readdir(folder)).filter(file => file.endsWith(".sql") && file < "0017").sort()) await db.exec(await readFile(`${folder}/${file}`, "utf8"));
    await db.exec(`
      INSERT INTO clients(id,cuit,razon_social,pto_vta,condicion_iva) VALUES ('00000000-0000-4000-8000-000000000001','20123456786','Synthetic',1,'exento');
      INSERT INTO batches(id,client_id) VALUES ('00000000-0000-4000-8000-000000000002','00000000-0000-4000-8000-000000000001');
      INSERT INTO photos(id,batch_id,storage_key) VALUES ('00000000-0000-4000-8000-000000000003','00000000-0000-4000-8000-000000000002','synthetic.png');
      INSERT INTO ocr_rows(id,photo_id,fields,confidence,status) VALUES ('00000000-0000-4000-8000-000000000004','00000000-0000-4000-8000-000000000003','{"name":"Product","date":"2026-11-03","amount":100}','{}','CORRECTED');
      INSERT INTO invoices(id,ocr_row_id,client_id,status) VALUES ('00000000-0000-4000-8000-000000000005','00000000-0000-4000-8000-000000000004','00000000-0000-4000-8000-000000000001','APPROVED');
    `);
    const before = await db.query("select to_jsonb(i) as value from invoices i");
    const ocr = await db.query("select to_jsonb(r) as value from ocr_rows r");
    await db.exec(await readFile(`${folder}/0017_excel_invoice_sources.sql`, "utf8"));
    expect(await db.query("select to_jsonb(i) - 'excel_row_id' as value from invoices i")).toEqual(before);
    expect(await db.query("select to_jsonb(r) as value from ocr_rows r")).toEqual(ocr);
    expect((await db.query("select * from emission_requests")).rows).toEqual([]);
    await expect(db.exec("INSERT INTO invoices(client_id) VALUES ('00000000-0000-4000-8000-000000000001')")).rejects.toThrow(/invoices_exactly_one_source_check/);
    await db.exec(`
      INSERT INTO invoice_import_receipts(id,client_id,batch_id,file_name,file_hash,binding,new_count,matched_count) VALUES ('00000000-0000-4000-8000-000000000006','00000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-000000000002','synthetic.xlsx','synthetic','synthetic',1,0);
      INSERT INTO excel_invoice_rows(id,client_id,batch_id,receipt_id,external_reference,content_hash,original,data) VALUES ('00000000-0000-4000-8000-000000000007','00000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-000000000002','00000000-0000-4000-8000-000000000006','sale-1','synthetic','{}','{}');
      INSERT INTO invoices(excel_row_id,client_id) VALUES ('00000000-0000-4000-8000-000000000007','00000000-0000-4000-8000-000000000001');
    `);
    await expect(db.exec("UPDATE invoices SET excel_row_id='00000000-0000-4000-8000-000000000007' WHERE id='00000000-0000-4000-8000-000000000005'")).rejects.toThrow(/invoices_exactly_one_source_check/);
    const columns = await db.query<{ is_nullable: string }>("select is_nullable from information_schema.columns where table_name='invoices' and column_name='ocr_row_id'");
    expect(columns.rows).toEqual([{ is_nullable: "YES" }]);
  } finally { await db.close(); }
});

it("0020 extends 0019 with debit notes", async () => {
  const folder = fileURLToPath(new URL("../../../drizzle/", import.meta.url));
  const previous = await readSnapshot(`${folder}/meta/0019_snapshot.json`);
  const current = await readSnapshot(`${folder}/meta/0020_snapshot.json`);
  expect(current.prevId).toBe(previous.id);
  expect(current.tables).toEqual(snapshotTables(schema, previous.id, 20));
});

it("0019 snapshot matches the current schema after 0018", async () => {
  const folder = fileURLToPath(new URL("../../../drizzle/", import.meta.url));
  const previous = await readSnapshot(`${folder}/meta/0018_snapshot.json`);
  const current = await readSnapshot(`${folder}/meta/0019_snapshot.json`);
  expect(current.prevId).toBe(previous.id);
  expect(current.tables).toEqual(snapshotTables(schema, previous.id, 19));
});

it("0019 keeps a previously dispatched partial attempt active without inventing terminal evidence", async () => {
  const pg = new PGlite();
  const folder = fileURLToPath(new URL("../../../drizzle/", import.meta.url));
  const issuer = "00000000-0000-4000-8000-000000000001";
  const batch = "00000000-0000-4000-8000-000000000002";
  const done = "00000000-0000-4000-8000-000000000003";
  const queued = "00000000-0000-4000-8000-000000000004";
  const request = "00000000-0000-4000-8000-000000000005";
  const attempt = "00000000-0000-4000-8000-000000000006";
  try {
    for (const file of (await readdir(folder)).filter(file => file.endsWith(".sql") && file < "0019").sort()) {
      await pg.exec(await readFile(`${folder}/${file}`, "utf8"));
    }
    await pg.exec(`
      INSERT INTO clients(id,cuit,razon_social,pto_vta,condicion_iva) VALUES ('${issuer}','20123456786','Synthetic',1,'exento');
      INSERT INTO batches(id,client_id) VALUES ('${batch}','${issuer}');
      INSERT INTO photos(id,batch_id,storage_key) VALUES ('00000000-0000-4000-8000-000000000007','${batch}','synthetic.png');
      INSERT INTO ocr_rows(id,photo_id,fields,confidence,status) VALUES
        ('00000000-0000-4000-8000-000000000008','00000000-0000-4000-8000-000000000007','{}','{}','CORRECTED'),
        ('00000000-0000-4000-8000-000000000009','00000000-0000-4000-8000-000000000007','{}','{}','CORRECTED');
      INSERT INTO invoices(id,ocr_row_id,client_id,status) VALUES
        ('${done}','00000000-0000-4000-8000-000000000008','${issuer}','APPROVED'),
        ('${queued}','00000000-0000-4000-8000-000000000009','${issuer}','APPROVED');
      INSERT INTO emission_requests(id,scope,invoice_ids,attempt,dispatched_at,confirmed_environment)
        VALUES ('${request}','batch:${batch}','["${done}","${queued}"]','${attempt}','2026-12-02T10:00:00','homologacion');
      INSERT INTO emission_request_items(invoice_id,request_id,state,result) VALUES
        ('${done}','${request}','completed','{"invoiceId":"${done}","outcome":"emitted"}'),
        ('${queued}','${request}','queued',NULL);
    `);
    await pg.exec(await readFile(`${folder}/0019_emission_request_failed_attempt.sql`, "utf8"));
    const view = await getEmissionRequest(drizzle(pg, { schema }), request);
    expect(view).toMatchObject({
      attempt, invoiceIds: [done, queued], confirmedEnvironment: "homologacion",
      dispatchedAt: expect.any(Date), failedAt: null, retryState: "active",
      outcomes: [{ invoiceId: done, outcome: "emitted" }],
    });
  } finally { await pg.close(); }
});

it("0016 preserves existing receipt data and does not turn approved invoices into emission requests", async () => {
  const db = new PGlite();
  const folder = fileURLToPath(new URL("../../../drizzle/", import.meta.url));
  try {
    for (const file of (await readdir(folder)).filter(file => file.endsWith(".sql") && file < "0016").sort()) await db.exec(await readFile(`${folder}/${file}`, "utf8"));
    await db.exec(`
      INSERT INTO clients(id,cuit,razon_social,pto_vta,condicion_iva) VALUES ('00000000-0000-4000-8000-000000000001','20123456786','Synthetic',1,'exento');
      INSERT INTO batches(id,client_id) VALUES ('00000000-0000-4000-8000-000000000002','00000000-0000-4000-8000-000000000001');
      INSERT INTO photos(id,batch_id,storage_key) VALUES ('00000000-0000-4000-8000-000000000003','00000000-0000-4000-8000-000000000002','synthetic.png');
      INSERT INTO ocr_rows(id,photo_id,fields,confidence,status) VALUES ('00000000-0000-4000-8000-000000000004','00000000-0000-4000-8000-000000000003','{"name":"Product","date":"2026-10-29","amount":100}','{}','CORRECTED');
      INSERT INTO invoices(id,ocr_row_id,client_id,status) VALUES ('00000000-0000-4000-8000-000000000005','00000000-0000-4000-8000-000000000004','00000000-0000-4000-8000-000000000001','APPROVED');
    `);
    const before = await db.query("select row_to_json(i) from invoices i");
    const receipts = await db.query("select row_to_json(r) from ocr_rows r");
    await db.exec(await readFile(`${folder}/0016_explicit_emission_requests.sql`, "utf8"));
    expect(await db.query("select row_to_json(i) from invoices i")).toEqual(before);
    expect(await db.query("select row_to_json(r) from ocr_rows r")).toEqual(receipts);
    expect((await db.query("select * from emission_requests")).rows).toEqual([]);
    expect((await db.query("select * from emission_request_items")).rows).toEqual([]);
  } finally { await db.close(); }
});
