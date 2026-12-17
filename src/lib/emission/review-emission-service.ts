import { isVerifiedCandidate } from "./batch-admission";
import { selectedBatchBinding } from "./batch-pilot-config";
import { and, eq, inArray, isNotNull, lte } from "drizzle-orm";
import { issuedInvoices, comprobantes, emissionSeriesClaims } from "@/lib/db/schema";
import { loadInvoiceContext } from "@/lib/review/workflow";
import { assertRowEmittable } from "@/domain/emission";
import { createApprovalSnapshot, matchesApprovalSnapshot } from "@/domain/approval-snapshot";
import { buildReviewFiscalData } from "@/domain/review-fiscal-data";
import type { ComprobanteItem } from "@/domain/comprobantes";
import { assertEmissionConfiguration } from "@/adapters/arca/emissions";
import { ComprobanteEmissionError, emitComprobante, recoverSeriesClaim, type ComprobanteEmissionDeps, type ComprobanteEmissionInput, type SeriesRecoveryInput } from "./comprobante-emission-service";
import { seriesKey } from "./series-claim";
import { resolveEmissionEnvironment, assertGatewayEnvironment } from "./environment";
import { admitReviewedPilotInput, assertSelectedPilotInvoice, PILOT_SCOPE_MESSAGE } from "./production-pilot";
import { ArcaError, safeEmissionError } from "@/adapters/arca/errors";

export const reviewIdempotencyKey = (invoiceId: string) => `invoice:${invoiceId}:approve`;

/** Translate the immutable reviewed approval into the only fiscal service. */
export async function reviewEmissionInput(deps: ComprobanteEmissionDeps, invoiceId: string): Promise<ComprobanteEmissionInput> {
  const { invoice, row, client } = await loadInvoiceContext(deps.db, invoiceId);
  if (invoice.status !== "APPROVED") throw new Error("Solo se pueden emitir facturas de Revisión aprobadas.");
  assertRowEmittable(row.status);
  const environment = resolveEmissionEnvironment(deps.env ?? process.env, deps.environment);
  assertGatewayEnvironment(deps.gateway, environment);
  const pilot = deps.batchPilot;
  if (environment === "production" && pilot) {
    const { candidate, binding } = pilot;
    if (!isVerifiedCandidate(candidate, binding) || selectedBatchBinding(deps.env ?? process.env) !== binding ||
        candidate.invoiceId !== invoiceId || !invoice.approvalSnapshot ||
        !matchesApprovalSnapshot(candidate.currentApproval, invoice.approvalSnapshot) ||
        candidate.receiptType !== invoice.cbteTipo || candidate.totalCents !== invoice.importeTotalCentavos)
      throw new Error(PILOT_SCOPE_MESSAGE);
  } else if (environment === "production") {
    assertSelectedPilotInvoice(deps.env ?? process.env, invoiceId);
    if (client.condicionIva !== "monotributista" || invoice.cbteTipo !== 11 || invoice.moneda !== "PES" || invoice.cotizacion !== 1 || invoice.condicionIvaReceptorId !== 5 || invoice.receptorDocTipo !== 99 || invoice.receptorDocNro !== 0 || invoice.approvalSnapshot?.recipientMode !== "consumer_final") throw new Error(PILOT_SCOPE_MESSAGE);
  }

  if (client.condicionIva === "consumidorFinal") throw new Error("Condición IVA del emisor inválida.");
  if (!invoice.approvalSnapshot || !matchesApprovalSnapshot(invoice.approvalSnapshot, createApprovalSnapshot(row, client, environment))) {
    throw new Error("La aprobación cambió; revise nuevamente los datos antes de emitir.");
  }
  const snapshot = invoice.approvalSnapshot;
  if (snapshot.issuerCondition === "consumidorFinal") throw new Error("Condición IVA del emisor inválida.");
  if (environment === "production" && !pilot && (invoice.importeTotalCentavos !== snapshot.amount || invoice.importeNetoCentavos !== snapshot.amount || invoice.importeIvaCentavos !== 0)) throw new Error(PILOT_SCOPE_MESSAGE);
  const [historical] = await deps.db.select({ id: issuedInvoices.id }).from(issuedInvoices).where(eq(issuedInvoices.invoiceId, invoiceId));
  if (historical) throw new Error("La factura tiene una reserva histórica y no puede reenviarse a ARCA.");
  const { cbteTipo, receptorDocTipo, receptorDocNro, condicionIvaReceptorId, fechaEmision, importeNetoCentavos, importeIvaCentavos, importeTotalCentavos } = invoice;
  if (cbteTipo == null || receptorDocTipo == null || receptorDocNro == null || condicionIvaReceptorId == null || !fechaEmision || importeNetoCentavos == null || importeIvaCentavos == null || importeTotalCentavos == null) throw new Error("La aprobación no contiene todos los datos fiscales.");
  const fiscal = buildReviewFiscalData({ ...row, issuerCondition: client.condicionIva }, pilot?.candidate.verifiedRecipient ?? null);
  if (pilot && (fiscal.amounts.net !== importeNetoCentavos || fiscal.amounts.iva !== importeIvaCentavos ||
      fiscal.receptorDocTipo !== receptorDocTipo || fiscal.receptorDocNro !== receptorDocNro ||
      fiscal.condicionIvaReceptorId !== condicionIvaReceptorId || snapshot.date !== fechaEmision ||
      invoice.moneda !== "PES" || invoice.cotizacion !== 1 || fiscal.taxRate !== invoice.taxRate)) throw new Error(PILOT_SCOPE_MESSAGE);
  const fallback: ComprobanteItem = { descripcion: row.fields.name || "Comprobante revisado", netoCentavos: importeNetoCentavos, ivaCentavos: importeIvaCentavos, exentoCentavos: 0, tributosCentavos: 0, totalCentavos: importeTotalCentavos, alicuota: cbteTipo === 11 ? 0 : invoice.taxRate as ComprobanteItem["alicuota"] };
  const detailed: ComprobanteItem[] | undefined = invoice.approvalSnapshot.itemSnapshot ? JSON.parse(invoice.approvalSnapshot.itemSnapshot) : undefined;
  return {
    empresaId: client.id, idempotencyKey: reviewIdempotencyKey(invoiceId), emisorCuit: snapshot.issuerCuit, emisorCondicionIva: snapshot.issuerCondition,
    cbteTipo, ptoVta: snapshot.ptoVta, concepto: fiscal.concepto,
    ...(row.source?.data.concept === 2 || row.source?.data.concept === 3 ? { serviceFrom: fiscal.serviceFrom, serviceTo: fiscal.serviceTo, paymentDue: fiscal.paymentDue } : {}), docTipo: receptorDocTipo, docNro: receptorDocNro,
    condicionIvaReceptor: condicionIvaReceptorId, fecha: fechaEmision,
    importeNetoCentavos, importeIvaCentavos, importeTotalCentavos, importeExentoCentavos: 0, importeTributosCentavos: 0,
    items: fiscal.items ?? (detailed?.length ? detailed : [fallback]),
  };
}

export async function emitReviewedInvoice(deps: ComprobanteEmissionDeps, invoiceId: string) {
  assertEmissionConfiguration(deps.env ?? process.env);
  const input = await reviewEmissionInput(deps, invoiceId);
  if (resolveEmissionEnvironment(deps.env ?? process.env, deps.environment) === "production") admitReviewedPilotInput(input, invoiceId, deps.batchPilot);
  return emitComprobante(deps, input);
}

/** Failures retain the approved work item; retries always reuse its fiscal key. */
export async function emitReviewedBatch(deps: ComprobanteEmissionDeps, invoiceIds: string[]) {
  assertEmissionConfiguration(deps.env ?? process.env);
  if (!Array.isArray(invoiceIds) || !invoiceIds.length) throw new Error("Se requiere una selección explícita de comprobantes.");
  const ids = invoiceIds;
  const outcomes: import("./emission-service").EmissionBatchResult[] = [];
  for (const invoiceId of ids) {
    try {
      const result = await emitReviewedInvoice(deps, invoiceId);
      outcomes.push({ invoiceId, outcome: result.estado === "aprobado" ? (result.emitted ? "emitted" : "already_emitted") : result.estado === "incierto" ? "failed_transient" : "failed_permanent", error: result.errores ?? undefined });
    } catch (error) {
      const diagnostic = error instanceof ArcaError ? safeEmissionError(error, error.stage ?? "issuance") : undefined;
      outcomes.push({ invoiceId, outcome: "failed_transient", error: diagnostic?.message ?? "No se pudo completar la emisión; revise el comprobante antes de reintentar.", arcaCode: diagnostic?.code, stage: diagnostic?.stage, category: diagnostic?.category, providerCodes: diagnostic?.providerCodes, httpStatus: diagnostic?.httpStatus });
    }
  }
  return outcomes;
}

/** Scheduled recovery consults canonical reservations, clears abandoned series and never issues. */
export async function recoverCanonicalSeries(deps: ComprobanteEmissionDeps) {
  const environment = resolveEmissionEnvironment(deps.env ?? process.env, deps.environment);
  assertGatewayEnvironment(deps.gateway, environment);
  const storedEnvironment = environment === "production" ? "produccion" : environment;
  const rows = await deps.db.select({
    id: comprobantes.id, emisorCuit: comprobantes.emisorCuit, ptoVta: comprobantes.ptoVta, cbteTipo: comprobantes.cbteTipo,
  }).from(comprobantes).where(and(
    eq(comprobantes.ambiente, storedEnvironment), inArray(comprobantes.estado, ["pendiente", "incierto"]),
  )).orderBy(comprobantes.createdAt, comprobantes.id);
  const series = new Map<string, { input: SeriesRecoveryInput; ids: string[] }>();
  for (const row of rows) {
    const { emisorCuit, ptoVta, cbteTipo } = row;
    const key = seriesKey(environment, emisorCuit, ptoVta, cbteTipo);
    const group = series.get(key);
    if (group) group.ids.push(row.id);
    else series.set(key, { input: { key, environment: storedEnvironment, emisorCuit, ptoVta, cbteTipo }, ids: [row.id] });
  }
  const recovered: import("./emission-service").EmissionBatchResult[] = [];
  const failures = new Set<string>();
  async function recover(input: SeriesRecoveryInput, ids: string[] = []) {
    try {
      await recoverSeriesClaim(deps, input);
    } catch (error) {
      // A blocked series must not starve unrelated issuers. Surface unexpected
      // failures to the scheduler only after all other series have had a turn.
      if (!ids.length || !(error instanceof ComprobanteEmissionError)) failures.add(input.key);
    }
    if (!ids.length) return;
    // Earlier rows may have been confirmed before the next lookup failed.
    try {
      const states = await deps.db.select({ id: comprobantes.id, estado: comprobantes.estado })
        .from(comprobantes).where(inArray(comprobantes.id, ids));
      const byId = new Map(states.map(row => [row.id, row.estado]));
      for (const invoiceId of ids) {
        const state = byId.get(invoiceId);
        recovered.push({ invoiceId, outcome: state === "aprobado" ? "already_emitted" : state === "rechazado" ? "failed_permanent" : "failed_transient" });
      }
    } catch {
      failures.add(input.key);
    }
  }
  for (const { input, ids } of series.values()) await recover(input, ids);
  // A worker can stop after taking the series but before inserting any
  // canonical reservation. There is no row to drive the usual sweep in that
  // case. Recover the expired owner via the same read-only CAS path.
  const expired = await deps.db.select({ key: emissionSeriesClaims.seriesKey }).from(emissionSeriesClaims)
    .where(and(isNotNull(emissionSeriesClaims.owner), lte(emissionSeriesClaims.leaseExpiresAtMs, (deps.now ?? (() => new Date()))().getTime())));
  for (const { key } of expired) {
    if (series.has(key)) continue;
    let tuple: unknown;
    try { tuple = JSON.parse(key); } catch { continue; }
    if (!Array.isArray(tuple) || tuple.length !== 4) continue;
    const [env, cuit, pos, type] = tuple;
    if (env !== environment || typeof cuit !== "string" || !/^\d{11}$/.test(cuit) ||
      typeof pos !== "number" || !Number.isInteger(pos) || pos < 1 ||
      typeof type !== "number" || !Number.isInteger(type) || type < 1) continue;
    await recover({ key, environment: storedEnvironment, emisorCuit: cuit, ptoVta: pos, cbteTipo: type });
  }
  if (failures.size) throw new Error(`No se pudo completar la recuperación de ${failures.size} series.`);
  return recovered;
}


