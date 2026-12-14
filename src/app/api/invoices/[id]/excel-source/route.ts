import { eq } from "drizzle-orm";
import { invoices } from "@/lib/db/schema";
import { getDb } from "@/lib/db/client";
import { assertSameOrigin } from "@/lib/auth/origin";
import { requireAccountantSession } from "@/lib/auth/session";
import { isUuid } from "@/lib/uuid";
import { loadExcelReviewSource } from "@/lib/invoice-import/source";
import { saveExcelCorrections, deleteExcelRow } from "@/lib/invoice-import/review";
import { importFailure, importJson } from "@/lib/invoice-import/http";
import { InvoiceImportError } from "@/lib/invoice-import/service";
async function handle(req: Request, context: { params: Promise<{ id: string }> }) {
  try {
    if (!req.headers.get("origin")) return importJson({ error: "Se requiere un origen válido." }, 403);
    assertSameOrigin(req);
    await requireAccountantSession();
    const { id } = await context.params;
    if (!isUuid(id)) throw new InvoiceImportError(400, "Identificador inválido.");
    const db = getDb();
    const [existing] = await db.select({ excelRowId: invoices.excelRowId }).from(invoices).where(eq(invoices.id, id));
    if (!existing?.excelRowId) throw new InvoiceImportError(404, "Fila Excel inexistente.");
    if (req.method === "DELETE") {
      return importJson(await deleteExcelRow(db, existing.excelRowId));
    }
    if (!await loadExcelReviewSource(db, existing.excelRowId)) throw new InvoiceImportError(404, "Fila Excel inexistente.");
    let input: unknown;
    try { input = await req.json(); } catch { throw new InvoiceImportError(400, "Datos inválidos."); }
    return importJson(await saveExcelCorrections(db, id, input));
  } catch (error) { return importFailure(error); }
}
export const POST = handle;
export const DELETE = handle;
