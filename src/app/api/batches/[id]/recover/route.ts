import { NextResponse } from "next/server";
import { assertSameOrigin, isForbiddenOriginError } from "@/lib/auth/origin";
import { requireAccountantSession, isUnauthorizedError } from "@/lib/auth/session";
import { getDb } from "@/lib/db/client";
import { buildArcaGateway } from "@/lib/emission/gateway";
import { isExplicitArcaEnvironment } from "@/lib/emission/presentation-environment";
import { recoverBatch } from "@/lib/emission/recover-batch";
import { EmissionRequestError } from "@/lib/emission/request-emission";
import { isUuid } from "@/lib/uuid";

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const fail = (status: number, error: string) => NextResponse.json({ error }, { status });
  try {
    if (!req.headers.get("origin")) return fail(403, "Se requiere un origen válido.");
    assertSameOrigin(req);
    await requireAccountantSession();
    const { id: batchId } = await params;
    const body = await req.json().catch(() => null);
    if (!isUuid(batchId) || body?.confirmRecovery !== true ||
        typeof body.requestId !== "string" || !isUuid(body.requestId) ||
        typeof body.attempt !== "string" || !isUuid(body.attempt) ||
        !isExplicitArcaEnvironment(body.environment)) {
      return fail(400, "Confirmá el lote, el intento y el entorno para recuperar.");
    }
    const db = getDb();
    const env = { ...process.env };
    const result = await recoverBatch({ db, env, gateway: () => buildArcaGateway(db, env) }, {
      batchId, requestId: body.requestId, attempt: body.attempt, environment: body.environment,
    });
    return NextResponse.json(result, { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    if (isUnauthorizedError(error)) return fail(401, "Iniciá sesión para continuar.");
    if (isForbiddenOriginError(error)) return fail(403, "Origen no permitido.");
    if (error instanceof EmissionRequestError) return fail(error.status, error.message);
    return fail(503, "No se pudo completar la recuperación. Actualizá el estado del lote.");
  }
}
