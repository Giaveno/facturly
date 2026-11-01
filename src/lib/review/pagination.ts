import { and, count, eq, inArray, sql, type SQL } from "drizzle-orm";
import { auditLog, batches, clients, comprobantes, invoiceStatus, invoices, ocrDispatch, ocrRows, photos } from "@/lib/db/schema";
import type { Db } from "@/lib/db/types";
import { isValidCuit } from "@/domain/cuit";
import { reviewIdempotencyKey } from "@/lib/emission/review-emission-service";
import type { ReviewInvoiceRow } from "./read-model";
import { canonicalInvoiceStatuses, classifyReviewState, emptyReviewCounts, reviewQueues, type ReviewQueue } from "./queue";
import { REVIEW_PAGE_SIZE, type ReviewQuery } from "./query";

const possibleDuplicate = sql<boolean>`exists (
  select 1 from ocr_rows candidate
  join photos candidate_photo on candidate.photo_id = candidate_photo.id
  join batches candidate_batch on candidate_photo.batch_id = candidate_batch.id
  where candidate_batch.client_id = ${batches.clientId} and candidate.id <> ${ocrRows.id}
    and candidate.status not in ('PENDING', 'FAILED')
    and ${ocrRows.status} not in ('PENDING', 'FAILED')
    and coalesce(${ocrRows.fields}->>'date', '') <> ''
    and candidate.fields->>'date' = ${ocrRows.fields}->>'date'
    and (${ocrRows.fields}->>'amount')::numeric > 0
    and candidate.fields->>'amount' = ${ocrRows.fields}->>'amount'
    and (candidate.cuit is null or ${ocrRows.cuit} is null or candidate.cuit = ${ocrRows.cuit})
    and (coalesce(trim(candidate.fields->>'name'), '') = '' or coalesce(trim(${ocrRows.fields}->>'name'), '') = ''
      or lower(trim(candidate.fields->>'name')) = lower(trim(${ocrRows.fields}->>'name')))
)`;
const projectedStatus = sql<string>`case when ${invoices.status} = 'EMITTED' then 'EMITTED' ${sql.join(Object.entries(canonicalInvoiceStatuses).map(([result, status]) => sql`when ${comprobantes.estado} = ${result} then ${status}::text`), sql` `)} else coalesce(${invoices.status}::text, 'PENDING') end`;
const queueExpression = sql<ReviewQueue>`case ${sql.join(reviewQueues.filter(queue => queue !== "problems").map(queue => {
  const conditions: SQL[] = [];
  for (const status of invoiceStatus.enumValues) {
    const extraction = ocrRows.status.enumValues.filter(value => classifyReviewState(status, value) === queue);
    if (extraction.length) conditions.push(and(eq(projectedStatus, status), inArray(ocrRows.status, extraction))!);
  }
  return sql`when (${sql.join(conditions, sql` or `)}) then ${queue}::text`;
}), sql` `)} else 'problems' end`;
function source(db: Db) {
  return db.select({ rowId: sql<string>`${ocrRows.id}`.as("row_id"), batchId: sql<string>`${batches.id}`.as("batch_id"), queue: queueExpression.as("queue"), invoiceStatus: projectedStatus.as("invoice_status") })
    .from(ocrRows).innerJoin(photos, eq(ocrRows.photoId, photos.id)).innerJoin(batches, eq(photos.batchId, batches.id))
    .innerJoin(clients, eq(batches.clientId, clients.id))
    .leftJoin(invoices, and(eq(invoices.ocrRowId, ocrRows.id), eq(invoices.clientId, batches.clientId)))
    .leftJoin(comprobantes, and(eq(comprobantes.empresaId, batches.clientId), eq(comprobantes.idempotencyKey, sql`replace(${reviewIdempotencyKey("{id}")}, '{id}', ${invoices.id}::text)`)));
}
function filters(query: ReviewQuery): SQL | undefined {
  const conditions: SQL[] = [];
  if (query.company) conditions.push(eq(batches.clientId, query.company));
  if (query.batch) conditions.push(eq(batches.id, query.batch));
  if (query.q) conditions.push(sql`strpos(lower(concat_ws(' ', ${ocrRows.fields}->>'name', ${ocrRows.cuit}, ${ocrRows.id}::text, ${clients.razonSocial}, ${batches.name})), lower(${query.q})) > 0`);
  if (query.from) conditions.push(sql`${ocrRows.fields}->>'date' >= ${query.from}`);
  if (query.to) conditions.push(sql`${ocrRows.fields}->>'date' <= ${query.to}`);
  return and(...conditions);
}
export async function countReviewBatches(db: Db, batchId?: string) {
  const tickets = source(db).where(batchId ? eq(batches.id, batchId) : undefined).as("tickets");
  return db.select({ batchId: tickets.batchId, queue: tickets.queue, count: count() }).from(tickets).groupBy(tickets.batchId, tickets.queue);
}
export interface ReviewPageResult {
  rows: ReviewInvoiceRow[];
  counts: Record<ReviewQueue, number>;
  total: number;
  page: number;
  pageCount: number;
  query: ReviewQuery;
  selectedRowId?: string;
  missingTicket: boolean;
  companies: { id: string; name: string }[];
  batches: { id: string; name: string; clientId: string }[];
}
export async function listReviewPage(db: Db, input: ReviewQuery): Promise<ReviewPageResult> {
  let query = { ...input };
  const result: ReviewPageResult = { rows: [], counts: emptyReviewCounts(), total: 0, page: 1, pageCount: 1, query, missingTicket: false, companies: [], batches: [] };
  result.selectedRowId = query.selected || undefined;
  if (query.invalid) return result;
  if (query.ticket) {
    const [ticket] = await source(db).where(eq(ocrRows.id, query.ticket));
    if (!ticket) return { ...result, missingTicket: true };
    query = { ...query, status: ticket.queue, q: "", company: "", batch: "", from: "", to: "" };
    result.query = query;
    result.selectedRowId = query.ticket;
  }
  const matched = source(db).where(filters(query)).as("matched");
  const counts = await db.select({ queue: matched.queue, count: count() }).from(matched).groupBy(matched.queue);
  for (const group of counts) result.counts[group.queue] = Number(group.count);
  result.total = result.counts[query.status];
  result.pageCount = Math.max(1, Math.ceil(result.total / REVIEW_PAGE_SIZE));
  result.page = Math.min(query.page, result.pageCount);
  if (query.ticket) {
    const ranked = db.select({ rowId: matched.rowId, position: sql<number>`row_number() over (order by ${ocrRows.createdAt}, ${matched.rowId})`.as("position") })
      .from(matched).innerJoin(ocrRows, eq(ocrRows.id, matched.rowId)).where(eq(matched.queue, query.status)).as("ranked");
    const [ticket] = await db.select({ position: ranked.position }).from(ranked).where(eq(ranked.rowId, query.ticket));
    if (!ticket) return { ...result, missingTicket: true };
    result.page = Math.ceil(Number(ticket.position) / REVIEW_PAGE_SIZE);
  }
  result.query = { ...query, page: result.page };
  const rows = await db.select({
    rowId: ocrRows.id, batchId: batches.id, batchName: batches.name, status: ocrRows.status, cuit: ocrRows.cuit, cuitSource: ocrRows.cuitSource,
    recipientMode: ocrRows.recipientMode, recipientModeSource: ocrRows.recipientModeSource, taxRate: ocrRows.taxRate,
    issuerCondition: clients.condicionIva, fields: ocrRows.fields, confidence: ocrRows.confidence, issuerCuit: clients.cuit,
    ptoVta: clients.ptoVta, clientId: clients.id, razonSocial: clients.razonSocial, error: ocrRows.error,
    invoiceId: invoices.id, invoiceStatus: matched.invoiceStatus, possibleDuplicate,
    sentAt: ocrDispatch.sentAt, startedAt: ocrDispatch.startedAt,
  }).from(matched).innerJoin(ocrRows, eq(matched.rowId, ocrRows.id)).innerJoin(photos, eq(ocrRows.photoId, photos.id))
    .innerJoin(batches, eq(photos.batchId, batches.id)).innerJoin(clients, eq(batches.clientId, clients.id))
    .leftJoin(invoices, eq(invoices.ocrRowId, ocrRows.id)).leftJoin(ocrDispatch, eq(ocrDispatch.rowId, ocrRows.id)).where(eq(matched.queue, query.status))
    .orderBy(ocrRows.createdAt, ocrRows.id).limit(REVIEW_PAGE_SIZE).offset((result.page - 1) * REVIEW_PAGE_SIZE);
  if (query.ticket && !rows.some(row => row.rowId === query.ticket)) return { ...result, missingTicket: true };
  const corrections = rows.length ? await db.select({ rowId: auditLog.rowId, payload: auditLog.payload }).from(auditLog)
    .where(and(eq(auditLog.action, "row.corrected"), inArray(auditLog.rowId, rows.map(row => row.rowId)))) : [];
  const manual = new Map<string, Set<string>>();
  for (const correction of corrections) {
    if (!correction.rowId) continue;
    const fields = correction.payload && typeof correction.payload === "object" && "changedFields" in correction.payload ? correction.payload.changedFields : undefined;
    const keys = manual.get(correction.rowId) ?? new Set<string>();
    if (Array.isArray(fields)) for (const field of fields) if (typeof field === "string") keys.add(field);
    manual.set(correction.rowId, keys);
  }
  result.rows = rows.map(({ sentAt, startedAt, ...row }) => ({ ...row, ocrScheduling: startedAt ? "processing" : sentAt ? "scheduled" : "unscheduled", invoiceId: row.invoiceId ?? "", manualFields: [...(manual.get(row.rowId) ?? [])], blocked: row.status === "BLOCKED", failed: row.status === "FAILED", flagged: row.recipientMode === "identified" && (!row.cuit || !isValidCuit(row.cuit)) }));
  result.companies = await db.select({ id: clients.id, name: clients.razonSocial }).from(clients).orderBy(clients.razonSocial, clients.id);
  result.batches = await db.select({ id: batches.id, name: batches.name, clientId: batches.clientId }).from(batches).orderBy(batches.createdAt, batches.id);
  return result;
}
