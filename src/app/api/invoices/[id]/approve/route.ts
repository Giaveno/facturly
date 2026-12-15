import { assertPilotApprovalSnapshot, PilotApprovalError } from "@/lib/emission/production-pilot";
import { randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import { getDb } from "@/lib/db/client";
import { approveInvoice, InvoiceStateError, loadInvoiceContext } from "@/lib/review/workflow";
import { buildArcaGateway } from "@/lib/emission/gateway";
import { isUuid } from "@/lib/upload/guard";
import { isUnauthorizedError, requireAccountantSession } from "@/lib/auth/session";
import { assertSameOrigin, isForbiddenOriginError } from "@/lib/auth/origin";
import { createApprovalSnapshot, matchesApprovalSnapshot, parseApprovalSnapshot } from "@/domain/approval-snapshot";
import { resolveArcaEnvironment } from "@/lib/emission/environment";
import { EmissionConfigurationError } from "@/adapters/arca/emissions";
import { isValidCuit } from "@/domain/cuit";
import { isVerifiedRecipientCondition } from "@/domain/review-fiscal-data";
import { lookupVerifiedRecipientCondition } from "@/lib/review/recipient-condition";
import { PadronLookupError } from "@/lib/padron/lookup";

function errorJson(status: number, message: string, correlationId: string) {
  return NextResponse.json({ error: message, correlationId }, { status });
}

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
  const { id } = await params;
  const correlationId = randomUUID();
  if (!isUuid(id)) return errorJson(400, "Invalid invoice id", correlationId);
  try { assertSameOrigin(req); }
  catch (err) {
    if (isForbiddenOriginError(err)) return errorJson(403, "Cross-origin request rejected", correlationId);
    throw err;
  }
  try { await requireAccountantSession(); }
  catch (err) {
    if (isUnauthorizedError(err)) return errorJson(401, "Authentication required", correlationId);
    throw err;
  }
  let expected;
  let preview: boolean;
  let recipientCondition: unknown;
  try {
    const body = await req.json();
    expected = parseApprovalSnapshot(body?.expected);
    preview = body?.preview === true;
    recipientCondition = body?.recipientCondition;
  }
  catch { return errorJson(400, "Se requiere confirmar los datos actuales del comprobante.", correlationId); }
  try {
    const environment = resolveArcaEnvironment(process.env);
    if (preview) {
      if (expected.recipientMode !== "identified" || !isValidCuit(expected.cuit)) return errorJson(400, "Se requiere un CUIT válido del destinatario.", correlationId);
      const db = getDb();
      const { invoice, row, client } = await loadInvoiceContext(db, id);
      if (invoice.status !== "REVIEWED" || !matchesApprovalSnapshot(expected, createApprovalSnapshot(row, client, environment))) {
        return errorJson(409, "El comprobante cambió. Actualizá los datos antes de consultar.", correlationId);
      }
      const condition = await lookupVerifiedRecipientCondition(db, expected.cuit);
      if (condition === "unresolved") return errorJson(409, "ARCA no informó una condición de IVA verificable para el destinatario. Revisá los datos antes de aprobar.", correlationId);
      return NextResponse.json({ recipientCondition: condition }, { headers: { "Cache-Control": "no-store" } });
    }
    if (environment === "production") assertPilotApprovalSnapshot(expected, process.env, id);
    if (expected.recipientMode === "identified" && !isVerifiedRecipientCondition(recipientCondition)) {
      return errorJson(409, "Consultá la condición de IVA del destinatario antes de aprobar.", correlationId);
    }
    const db = getDb();
    const gateway = buildArcaGateway(db);
    const approved = expected.recipientMode === "identified" && isVerifiedRecipientCondition(recipientCondition)
      ? await approveInvoice(db, gateway, id, undefined, expected, environment, { expected: recipientCondition, lookup: lookupVerifiedRecipientCondition })
      : await approveInvoice(db, gateway, id, undefined, expected, environment);
    return NextResponse.json({ id: approved.id, status: approved.status });
  } catch (err) {
    if (err instanceof PadronLookupError) {
      const message = err.code === "cooldown" ? "Esperá 15 segundos antes de consultar otro CUIT." : "No se pudo verificar la condición de IVA en Padrón. Volvé a consultar.";
      return errorJson(err.code === "cooldown" ? 429 : 409, message, correlationId);
    }
    if (err instanceof PilotApprovalError) return errorJson(409, err.message, correlationId);
    if (err instanceof EmissionConfigurationError) {
      return NextResponse.json({ error: err.publicMessage, correlationId, code: err.code, status: "deshabilitada" }, { status: err.status });
    }
    if (err instanceof InvoiceStateError) return errorJson(409, err.publicMessage ?? "Invoice is not in an approvable state", correlationId);
    console.error(`[approve] ${correlationId} failed`, err);
    return errorJson(500, "Approval failed", correlationId);
  }
}
