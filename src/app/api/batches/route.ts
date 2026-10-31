import { NextResponse } from "next/server";
import { getDb } from "@/lib/db/client";
import { isUnauthorizedError, requireAccountantSession } from "@/lib/auth/session";
import { assertSameOrigin, isForbiddenOriginError } from "@/lib/auth/origin";
import { isUuid } from "@/lib/upload/guard";
import { BatchError, closeBatch, listBatches, renameBatch } from "@/lib/batches/batches";

function failure(error: unknown) {
  if (isUnauthorizedError(error)) return NextResponse.json({ error: "Authentication required" }, { status: 401 });
  if (isForbiddenOriginError(error)) return NextResponse.json({ error: "Cross-origin request rejected" }, { status: 403 });
  if (error instanceof BatchError) return NextResponse.json({ error: error.message }, { status: error.status });
  return NextResponse.json({ error: "Batch operation failed" }, { status: 500 });
}
export async function GET() {
  try {
    await requireAccountantSession();
    return NextResponse.json(await listBatches(getDb()));
  } catch (error) { return failure(error); }
}
export async function POST(request: Request) {
  try {
    assertSameOrigin(request);
    await requireAccountantSession();
    let body: unknown;
    try { body = await request.json(); }
    catch { throw new BatchError(400, "Invalid JSON body"); }
    if (!body || typeof body !== "object" || !("id" in body) || typeof body.id !== "string" || !isUuid(body.id)) {
      throw new BatchError(400, "id must be a valid UUID");
    }
    if (!("action" in body)) throw new BatchError(400, "Invalid batch action");
    if (body.action === "close") await closeBatch(getDb(), body.id);
    else if (body.action === "rename") {
      if (!("name" in body) || typeof body.name !== "string") throw new BatchError(400, "Invalid batch name");
      await renameBatch(getDb(), body.id, body.name);
    } else throw new BatchError(400, "Invalid batch action");
    return NextResponse.json({ ok: true });
  } catch (error) { return failure(error); }
}
