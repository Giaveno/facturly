import { randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import { isUnauthorizedError, requireAccountantSession } from "@/lib/auth/session";
import { buildBatchPdfZip } from "@/lib/batch-pdf";
import { getDb } from "@/lib/db/client";
import { isUuid } from "@/lib/upload/guard";

export const runtime = "nodejs";

function errorJson(status: number, error: string, correlationId: string) {
  return NextResponse.json({ error, correlationId }, { status });
}

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ id: string }> },
): Promise<Response> {
  const { id } = await params;
  const correlationId = randomUUID();
  if (!isUuid(id)) return errorJson(400, "Invalid batch id", correlationId);

  try {
    await requireAccountantSession();
    const zip = await buildBatchPdfZip(getDb(), id);
    if (zip === null) return errorJson(404, "Batch not found", correlationId);

    return new NextResponse(zip, {
      headers: {
        "Content-Type": "application/zip",
        "Content-Disposition": 'attachment; filename="batch-' + id + '.zip"',
        "Cache-Control": "private, no-store",
      },
    });
  } catch (error) {
    if (isUnauthorizedError(error)) return errorJson(401, "Authentication required", correlationId);
    console.error("[batch-pdf] " + correlationId + " failed", error);
    return errorJson(500, "PDF ZIP generation failed", correlationId);
  }
}
