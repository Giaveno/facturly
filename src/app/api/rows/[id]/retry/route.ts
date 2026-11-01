import { randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import { requireAccountantSession, isUnauthorizedError } from "@/lib/auth/session";
import { assertSameOrigin, isForbiddenOriginError } from "@/lib/auth/origin";
import { isUuid } from "@/lib/upload/guard";
import { BatchError } from "@/lib/batches/batches";
import { getDb } from "@/lib/db/client";
import { inngest } from "@/lib/inngest/client";
import { retryOcrRow } from "@/lib/ocr/recovery";

export async function POST(req: Request, context: { params: Promise<{ id: string }> }): Promise<Response> {
  const correlationId = randomUUID();
  const error = (status: number, message: string) => NextResponse.json({ error: message, correlationId }, { status });
  const { id } = await context.params;
  if (!isUuid(id)) return error(400, "Invalid row id");
  try {
    assertSameOrigin(req);
    await requireAccountantSession();
    return NextResponse.json(await retryOcrRow(getDb(), id, event => inngest.send(event)));
  } catch (cause) {
    if (isForbiddenOriginError(cause)) return error(403, "Cross-origin request rejected");
    if (isUnauthorizedError(cause)) return error(401, "Authentication required");
    if (cause instanceof BatchError) return error(cause.status, cause.message);
    return error(503, "OCR scheduling could not be confirmed. The ticket is saved; retry from Review without uploading again.");
  }
}
