import { requireAccountantSession, isUnauthorizedError } from "@/lib/auth/session";
import { getDb } from "@/lib/db/client";
import { salesLedger } from "@/lib/reports/ledger";
import { filterSales, recipient } from "@/lib/reports/filter";
import { monthlySheets, writeWorkbook } from "@/lib/reports/workbook";
import { isUuid } from "@/lib/uuid";
import { clients } from "@/lib/db/schema";
import { eq } from "drizzle-orm";

export async function GET(request: Request) {
  try {
    await requireAccountantSession();
    const params = Object.fromEntries(new URL(request.url).searchParams);
    const company = params.company;
    if (!company || !isUuid(company)) return new Response(null, { status: 400 });
    const result = await getDb().transaction(async tx => {
      const [owner] = await tx.select({ name: clients.razonSocial }).from(clients).where(eq(clients.id, company));
      if (!owner) return null;
      const rows = filterSales(await salesLedger(tx, company), params);
      if (!rows.length) return null;
      const sheets = monthlySheets(owner.name, params.month || "Selección filtrada", rows);
      sheets[1]!.rows.forEach((row, index) => {
        const entry = rows[index]!;
        row.Destinatario = recipient(entry);
        row.Lote = entry.detail?.batchName ?? null;
        row.Origen = entry.detail ? "Emitido" : "Importado";
      });
      return writeWorkbook(sheets);
    }, { isolationLevel: "repeatable read", accessMode: "read only" });
    if (!result) return new Response(null, { status: 404 });
    return new Response(result, { headers: {
      "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "Content-Disposition": 'attachment; filename="ventas-' + company + '.xlsx"',
      "Cache-Control": "private, no-store",
    } });
  } catch (error) {
    if (!isUnauthorizedError(error) && !(error instanceof RangeError)) console.error("Sales workbook unavailable");
    return new Response(null, { status: isUnauthorizedError(error) ? 401 : error instanceof RangeError ? 400 : 500 });
  }
}
