import { eq } from "drizzle-orm";
import { fiscalDate } from "@/domain/fiscal-date";
import { batches, clients, invoices } from "@/lib/db/schema";
import type { Db } from "@/lib/db/types";
import { loadApprovedComprobantePdfInput, loadIssuedInvoicePdfInput } from "@/lib/invoices/read-model";
import { buildComprobantePdfModel, buildInvoicePdfModel, renderInvoicePdf } from "@/pdf/render";
import { batchPdfCandidates } from "./candidates";
import { createStoredZip, type ZipEntry } from "./zip";

const pdfConcurrency = 8;

function filenamePart(value: string, fallback: string) {
  const cleaned = value.normalize("NFC").replace(/[^\p{L}\p{M}\p{N}]+/gu, "-");
  // Keep both name components together under the common 255-byte file name limit.
  let result = "";
  let bytes = 0;
  for (const character of cleaned) {
    const size = Buffer.byteLength(character);
    if (bytes + size > 112) break;
    bytes += size;
    result += character;
  }
  return result.replace(/^-+|-+$/g, "") || fallback;
}

function archiveDisposition(company: string, name: string, createdAt: Date) {
  const companyPart = filenamePart(company, "empresa");
  const batchPart = filenamePart(name, "lote");
  const date = fiscalDate(createdAt);
  const ascii = (part: string, fallback: string) =>
    part.normalize("NFKD").replace(/\p{M}/gu, "").replace(/[^A-Za-z0-9-]+/g, "-").slice(0, 112).replace(/^-+|-+$/g, "") || fallback;
  const fallback = [ascii(companyPart, "empresa"), ascii(batchPart, "lote"), date].join("-") + ".zip";
  const filename = [companyPart, batchPart, date].join("-") + ".zip";
  return 'attachment; filename="' + fallback + '"; filename*=UTF-8\'\'' + encodeURIComponent(filename);
}

type PdfCandidate =
  | { kind: "legacy"; id: string }
  | { kind: "comprobante"; id: string };

async function renderCandidate(db: Db, clientId: string, candidate: PdfCandidate) {
  const input = candidate.kind === "legacy"
    ? await loadIssuedInvoicePdfInput(db, candidate.id)
    : await loadApprovedComprobantePdfInput(db, candidate.id, clientId);
  if (!input) return null;

  const model = "empresaId" in input
    ? buildComprobantePdfModel(input)
    : buildInvoicePdfModel(input);
  const type = String(input.cbteTipo).padStart(3, "0");
  const pointOfSale = String(input.ptoVta).padStart(5, "0");
  const number = String(input.cbteNro).padStart(8, "0");
  return {
    stem: ["comprobante", type, pointOfSale, number].join("-"),
    bytes: await renderInvoicePdf(model),
  };
}

/** Builds a ZIP from persisted PDF inputs. A missing batch yields null. */
export async function buildBatchPdfZip(db: Db, batchId: string) {
  const [batch] = await db.select({ clientId: batches.clientId, name: batches.name, company: clients.razonSocial, createdAt: batches.createdAt })
    .from(batches).innerJoin(clients, eq(batches.clientId, clients.id)).where(eq(batches.id, batchId));
  if (!batch) return null;

  const records = await batchPdfCandidates(db, batchId).orderBy(invoices.id);
  const candidates: PdfCandidate[] = [];
  for (const record of records) {
    if (record.legacyId) candidates.push({ kind: "legacy", id: record.invoiceId });
    if (record.comprobanteId) candidates.push({ kind: "comprobante", id: record.comprobanteId });
  }

  const entries: ZipEntry[] = [];
  const filenames = new Map<string, number>();
  // Bound DB and renderer work per request. Keep the ZIP atomic if rendering fails.
  for (let offset = 0; offset < candidates.length; offset += pdfConcurrency) {
    const rendered = await Promise.all(candidates.slice(offset, offset + pdfConcurrency)
      .map(candidate => renderCandidate(db, batch.clientId, candidate)));
    for (const pdf of rendered) {
      if (!pdf) continue;
      // Different fiscal environments may reuse the same type, POS and number.
      const occurrence = (filenames.get(pdf.stem) ?? 0) + 1;
      filenames.set(pdf.stem, occurrence);
      const suffix = occurrence > 1 ? "-" + occurrence : "";
      entries.push({ name: pdf.stem + suffix + ".pdf", bytes: pdf.bytes });
    }
  }
  return {
    bytes: createStoredZip(entries),
    contentDisposition: archiveDisposition(batch.company, batch.name, batch.createdAt),
  };
}
