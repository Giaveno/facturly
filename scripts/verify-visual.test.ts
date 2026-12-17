import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { runInNewContext } from "node:vm";
import { parseReviewQuery, reviewHref, type ReviewQuery } from "../src/lib/review/query";
import { reviewQueue } from "../src/app/(app)/review/workbench-state";
import { emptyReviewCounts } from "../src/lib/review/queue";
import type { ReviewInvoiceRow } from "../src/lib/review/read-model";
import type { ReviewPageResult } from "../src/lib/review/pagination";
import { isUuid } from "../src/lib/uuid";

const source = readFileSync(new URL("./verify-visual.mjs", import.meta.url), "utf8");
const companies: { id: string }[] = [];
const batches: { id: string; clientId: string }[] = [];
const rows: ReviewInvoiceRow[] = [];
const volume: ReviewInvoiceRow[] = [];
const mocks = new Map<string, string>();
runInNewContext(source.slice(source.indexOf("const fixtureId ="), source.indexOf("const server =")) + `
  capture(companies, batchFixtures, reviewRows, typeof volumeRows === "undefined" ? [] : volumeRows, mocks);
`, {
  capture(issuers: typeof companies, groups: typeof batches, tickets: typeof rows, bulk: typeof volume, modules: typeof mocks) {
    companies.push(...issuers);
    batches.push(...groups);
    rows.push(...tickets);
    volume.push(...bulk);
    for (const [key, value] of modules) mocks.set(key, value);
  },
});

function parsed(href: string) {
  return parseReviewQuery(Object.fromEntries(new URL(href, "http://127.0.0.1").searchParams));
}

test("sales and fiscal control previews use isolated fixtures for every requested viewport", () => {
  assert.ok(mocks.has("@/lib/reports/ledger"));
  assert.ok(source.includes('"/control-fiscal"'));
  for (const size of ["1920,1080", "1440,900", "1366,768", "1280,720", "1024,768", "820,1180", "768,1024", "430,932", "390,844", "360,800"]) {
    assert.ok(source.includes("[" + size + "]"));
  }
});

test("fixture selection, scoped filters and original links survive the real URL parser", () => {
  assert.equal(parsed("/review?selected=preview-row-2").invalid, true);
  assert.equal(volume.length, 62);
  assert.equal(new Set([...companies.map(company => company.id), ...batches.map(batch => batch.id), ...rows.flatMap(row => [row.rowId,row.invoiceId]), ...volume.flatMap(row => [row.rowId,row.invoiceId])]).size, companies.length + batches.length + 2 * (rows.length + volume.length));
  for (const company of companies) assert.equal(parsed(`/review?company=${company.id}`).invalid, false);
  for (const batch of batches) assert.equal(parsed(`/review?batch=${batch.id}&company=${batch.clientId}`).invalid, false);
  for (const row of [...rows, ...volume]) {
    assert.equal(isUuid(row.invoiceId), true, `Invoice ${row.invoiceId}`);
    const selected = parsed(reviewHref(parseReviewQuery({}), { selected: row.rowId }));
    assert.equal(selected.invalid, false, `Selection ${row.rowId} must retain the workbench`);
    assert.equal(parsed(reviewHref(selected, { selected: "", status: "reviewed" })).invalid, false);
    assert.equal(parsed(`/review?ticket=${row.rowId}`).invalid, false);
    assert.equal(parsed(`/review?batch=${row.batchId}`).invalid, false);
  }
});

test("fixture pagination rejects invalid queries like the real data boundary", async () => {
  let list: ((db: object, query: ReviewQuery) => Promise<ReviewPageResult>) | undefined;
  const paginationSource = mocks.get("@/lib/review/pagination");
  assert.ok(paginationSource);
  runInNewContext(paginationSource.replace(/^\s*import .*;$/gm, "").replaceAll("export async function", "async function") + "\ncapture(listReviewPage);", {
    window: {}, reviewQueue, emptyReviewCounts,
    capture(value: typeof list) { list = value; },
  });
  assert.ok(list);
  const result = await list({}, parseReviewQuery({ selected: "invalid" }));
  assert.equal(result.query.invalid, true);
  assert.equal(result.rows.length, 0);
  assert.equal(result.total, 0);
  assert.equal(result.page, 1);
  assert.equal(result.pageCount, 1);
  assert.equal(result.companies.length, 0);
  assert.equal(result.batches.length, 0);
  assert.equal(Object.values(result.counts).reduce((sum, value) => sum + value, 0), 0);
  const valid = await list({}, parseReviewQuery({}));
  assert.equal(valid.total, 2);
  assert.equal(valid.counts.reviewed, 3);
  assert.equal(valid.counts.history, 1);
});

test("fixture isolates the relative server action before its Node-only dependencies execute", () => {
  const importer = fileURLToPath(new URL("../src/app/(app)/review/page.tsx", import.meta.url));
  const pageSource = readFileSync(importer, "utf8");
  const actionImport = pageSource.match(/import \{ prepareReviewInvoice \} from "([^"]+)"/);
  assert.ok(actionImport);
  const actionPath = actionImport[1];
  assert.ok(actionPath);
  const resolverSource = source.slice(source.indexOf("resolveId(id"), source.indexOf("    async load(id)"));
  const resolver: { resolveId(id: string, importer?: string): string | null } = runInNewContext(`({${resolverSource}})`, {
    mocks, path, root: fileURLToPath(new URL("../", import.meta.url)),
  });
  const expected = "\0visual:@/app/(app)/review/prepare-invoice";
  assert.equal(resolver.resolveId(actionPath, importer), expected);
  assert.equal(resolver.resolveId("@/app/(app)/review/prepare-invoice", importer), expected);
  assert.equal(resolver.resolveId(path.join(path.dirname(importer), actionPath), importer), expected);
  assert.equal(resolver.resolveId("./review-workbench", importer), null);
  assert.equal(resolver.resolveId("@/lib/upload/guard", importer), null);
});

test("fixture preparation maps the complete row identity without suffix parsing", async () => {
  let prepare: ((id: string) => Promise<string>) | undefined;
  const preparationSource = mocks.get("@/app/(app)/review/prepare-invoice");
  assert.ok(preparationSource);
  runInNewContext(preparationSource.replace("export const", "const") + "\ncapture(prepareReviewInvoice);", {
    capture(value: typeof prepare) { prepare = value; },
  });
  assert.ok(prepare);
  for (const row of [...rows, ...volume]) assert.equal(await prepare(row.rowId), row.invoiceId);
  assert.equal(mocks.has("@/lib/upload/guard"), false);
});
