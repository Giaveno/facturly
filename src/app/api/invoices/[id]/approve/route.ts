import { assertPilotApprovalSnapshot, PilotApprovalError } from "@/lib/emission/production-pilot";
import { randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import { getDb } from "@/lib/db/client";
import { approveInvoice, InvoiceStateError } from "@/lib/review/workflow";
import { buildArcaGateway } from "@/lib/emission/gateway";
import { isUuid } from "@/lib/upload/guard";
import { isUnauthorizedError, requireAccountantSession } from "@/lib/auth/session";
import { assertSameOrigin, isForbiddenOriginError } from "@/lib/auth/origin";
import { parseApprovalSnapshot } from "@/domain/approval-snapshot";
import { resolveArcaEnvironment } from "@/lib/emission/environment";
import { EmissionConfigurationError } from "@/adapters/arca/emissions";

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
  try { const body = await req.json(); expected = parseApprovalSnapshot(body?.expected); }
  catch { return errorJson(400, "Se requiere confirmar los datos actuales del comprobante.", correlationId); }
  try {
    const environment = resolveArcaEnvironment(process.env);
    if (environment === "production") assertPilotApprovalSnapshot(expected, process.env, id);
    const db = getDb();
    const approved = await approveInvoice(db, buildArcaGateway(db), id, undefined, expected, environment);
    return NextResponse.json({ id: approved.id, status: approved.status });
  } catch (err) {
    if (err instanceof PilotApprovalError) return errorJson(409, err.message, correlationId);
    if (err instanceof EmissionConfigurationError) {
      return NextResponse.json({ error: err.publicMessage, correlationId, code: err.code, status: "deshabilitada" }, { status: err.status });
    }
    if (err instanceof InvoiceStateError) return errorJson(409, err.publicMessage ?? "Invoice is not in an approvable state", correlationId);
    console.error(`[approve] ${correlationId} failed`, err);
    return errorJson(500, "Approval failed", correlationId);
  }
}
