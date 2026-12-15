import { requireAccountantSession, isUnauthorizedError } from "@/lib/auth/session";
import { getDb } from "@/lib/db/client";
import { batchReport, monthlyReport } from "@/lib/reports/read";
import { writeWorkbook } from "@/lib/reports/workbook";
import { isUuid } from "@/lib/upload/guard";

export async function GET(request: Request) {
  const params = new URL(request.url).searchParams;
  const batch = params.get("batchId");
  const company = params.get("companyId");
  const month = params.get("month") ?? "";
  const byBatch = params.size === 1 && batch && isUuid(batch);
  const byMonth = params.size === 2 && company && isUuid(company) && /^\d{4}-(0[1-9]|1[0-2])$/.test(month);
  if (!byBatch && !byMonth) return Response.json({ error: "Invalid report parameters" }, { status: 400 });

  try {
    await requireAccountantSession();
    const report = await getDb().transaction(async tx =>
      byBatch ? batchReport(tx, batch!) : monthlyReport(tx, company!, month),
    { isolationLevel: "repeatable read", accessMode: "read only" });
    if (!report) return Response.json({ error: "No documents" }, { status: 404 });
    if ("conflict" in report) return Response.json({ error: "Invalid fiscal records" }, { status: 409 });
    return new Response(writeWorkbook(report.sheets), {
      headers: {
        "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "Content-Disposition": 'attachment; filename="' + report.filename + '"',
        "Cache-Control": "private, no-store",
      },
    });
  } catch (error) {
    if (isUnauthorizedError(error)) return Response.json({ error: "Authentication required" }, { status: 401 });
    return Response.json({ error: "Report generation failed" }, { status: 500 });
  }
}
