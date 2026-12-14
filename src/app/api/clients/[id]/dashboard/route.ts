import { NextResponse } from "next/server";
import { requireAccountantSession, isUnauthorizedError } from "@/lib/auth/session";
import { assertSameOrigin, isForbiddenOriginError } from "@/lib/auth/origin";
import { isUuid } from "@/lib/upload/guard";
import { getDb } from "@/lib/db/client";
import { getClientDashboard } from "@/lib/dashboard/service";
export const runtime = "nodejs";
function json(body: unknown, status = 200) { return NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } }); }
export async function GET(req: Request, context: { params: Promise<{ id: string }> }) {
  try {
    assertSameOrigin(req);
    await requireAccountantSession();
    const { id } = await context.params;
    if (!isUuid(id)) return json({ error: "El identificador del cliente no es válido." }, 400);
    const result = await getClientDashboard(getDb(), id);
    return json(result, result.status === "client-not-found" ? 404 : result.status === "setup-required" || result.status === "unavailable" ? 503 : 200);
  } catch (error) {
    if (isForbiddenOriginError(error)) return json({ error: "Solicitud de otro origen rechazada." }, 403);
    if (isUnauthorizedError(error)) return json({ error: "Se requiere una sesión autenticada." }, 401);
    return json({ status: "unavailable", error: "No se pudo cargar el historial." }, 503);
  }
}
