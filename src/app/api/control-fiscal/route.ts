import { requireAccountantSession, isUnauthorizedError } from "@/lib/auth/session";
import { assertSameOrigin, isForbiddenOriginError } from "@/lib/auth/origin";
import { getDb } from "@/lib/db/client";
import { resolveExplicitArcaEnvironment } from "@/lib/emission/presentation-environment";
import { fiscalControl } from "@/lib/emission/fiscal-alerts";
import { DebitPreviewError, previewDebitNote } from "@/lib/emission/debit-note";
import { ComprobanteValidationError } from "@/domain/comprobantes";

const json = (value: unknown, status = 200) => Response.json(value, { status, headers: { "Cache-Control": "private, no-store" } });
async function control(req?: Request) {
  try {
    if (req) {
      if (!req.headers.get("origin")) return json({ error: "Falta el origen de la consulta." }, 403);
      assertSameOrigin(req);
    }
    await requireAccountantSession();
    const environment = resolveExplicitArcaEnvironment(process.env);
    if (!environment) return json({ error: "Revisá el ambiente de ARCA." }, 409);
    if (!req) return json(await fiscalControl(getDb(), environment));
    if (req.headers.get("x-fiscal-environment") !== environment) return json({ error: "Cambió el ambiente. Actualizá la pantalla." }, 409);
    let body: unknown;
    try { body = await req.json(); } catch { return json({ error: "Datos inválidos." }, 400); }
    return json(await previewDebitNote(getDb(), environment, body));
  } catch (error) {
    if (isUnauthorizedError(error)) return json({ error: "Iniciá sesión para continuar." }, 401);
    if (isForbiddenOriginError(error)) return json({ error: "Origen inválido." }, 403);
    if (error instanceof DebitPreviewError) return json({ error: error.message }, 422);
    if (error instanceof ComprobanteValidationError) return json({ error: "Revisá los datos fiscales de la factura original." }, 422);
    return json({ error: "No se pudo consultar el estado fiscal." }, 500);
  }
}
export async function GET() { return control(); }
export async function POST(req: Request) { return control(req); }
