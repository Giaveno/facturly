import type { ComprobanteEmissionInput } from "./comprobante-emission-service";
import type { ApprovalSnapshot } from "@/domain/approval-snapshot";
import type { FECAEReq } from "@/ports/arca-gateway";
import { serviceDateIssues } from "@/domain/comprobantes";

export const PILOT_ADMISSION_MESSAGE = "El piloto productivo requiere el ticket revisado seleccionado.";
export const PILOT_SCOPE_MESSAGE = "El piloto productivo solo admite Factura C, monotributista, ARS y consumidor final.";

function assertPilotConcept(concept: number, date: string, from?: string, to?: string, due?: string) {
  if (concept !== 1 && concept !== 2) throw new Error("El piloto productivo solo admite productos o servicios por separado.");
  const [issue] = serviceDateIssues(concept, date, from, to, due);
  if (issue) throw new Error(issue);
}

export class PilotApprovalError extends Error {}

export function assertPilotApprovalSnapshot(snapshot: ApprovalSnapshot, env: Record<string, string | undefined>, invoiceId: string): void {
  try { assertSelectedPilotInvoice(env, invoiceId); }
  catch { throw new PilotApprovalError(PILOT_ADMISSION_MESSAGE); }
  if (snapshot.environment !== "production" || snapshot.issuerCondition !== "monotributista" || snapshot.recipientMode !== "consumer_final") throw new PilotApprovalError(PILOT_SCOPE_MESSAGE);
}

const reviewedInputs = new WeakMap<ComprobanteEmissionInput, { invoiceId: string; serialized: string }>();
const reviewedRequests = new WeakMap<FECAEReq, { invoiceId: string; serialized: string }>();

export function assertSelectedPilotInvoice(env: Record<string, string | undefined>, invoiceId: string): void {
  const selected = env.ARCA_PRODUCTION_PILOT_INVOICE_ID;
  if (!selected || selected.trim() !== selected || selected !== invoiceId) throw new Error(PILOT_ADMISSION_MESSAGE);
}

export function admitReviewedPilotInput(input: ComprobanteEmissionInput, invoiceId: string): void {
  reviewedInputs.set(input, { invoiceId, serialized: JSON.stringify(input) });
}

export function assertReviewedPilotInput(input: ComprobanteEmissionInput, env: Record<string, string | undefined>): void {
  const admission = reviewedInputs.get(input);
  if (!admission || admission.serialized !== JSON.stringify(input) || input.idempotencyKey !== `invoice:${admission.invoiceId}:approve`) throw new Error(PILOT_ADMISSION_MESSAGE);
  assertSelectedPilotInvoice(env, admission.invoiceId);
  if (input.cbteTipo !== 11 || input.emisorCondicionIva !== "monotributista" || input.condicionIvaReceptor !== 5 || input.docTipo !== 99 || String(input.docNro) !== "0" || input.comprobanteAsociadoId) throw new Error(PILOT_SCOPE_MESSAGE);
  assertPilotConcept(input.concepto, input.fecha, input.serviceFrom, input.serviceTo, input.paymentDue);
}

export function admitReviewedPilotRequest(req: FECAEReq, input: ComprobanteEmissionInput, env: Record<string, string | undefined>): void {
  assertReviewedPilotInput(input, env);
  const admission = reviewedInputs.get(input);
  if (!admission) throw new Error(PILOT_ADMISSION_MESSAGE);
  reviewedRequests.set(req, { invoiceId: admission.invoiceId, serialized: JSON.stringify(req) });
}

export function assertReviewedPilotRequest(req: FECAEReq, env: Record<string, string | undefined>): void {
  const admission = reviewedRequests.get(req);
  if (!admission || admission.serialized !== JSON.stringify(req)) throw new Error(PILOT_ADMISSION_MESSAGE);
  assertSelectedPilotInvoice(env, admission.invoiceId);
  if (req.cbteTipo !== 11 || req.moneda !== "PES" || req.cotizacion !== 1 || req.condicionIvaReceptorId !== 5 || req.receptorDocTipo !== 99 || req.receptorDocNro !== 0 || req.importeIva !== 0 || req.cbtesAsoc?.length) throw new Error(PILOT_SCOPE_MESSAGE);
  assertPilotConcept(req.concepto ?? 1, req.fechaEmision, req.serviceFrom, req.serviceTo, req.paymentDue);
}
