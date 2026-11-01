import { NextResponse } from "next/server";
import { randomUUID } from "node:crypto";
import { getDb } from "@/lib/db/client";
import { classifyDbError } from "@/lib/db/errors";
import { BatchError, validateBatchName } from "@/lib/batches/batches";
import { queueUpload } from "@/lib/pipeline/ingest";
import { inngest } from "@/lib/inngest/client";
import { dispatchOcrRow } from "@/lib/ocr/recovery";
import { enqueueReceiptCleanup } from "@/lib/review/delete";
import { LocalReceiptStorage, ReceiptStorageWriteError } from "@/adapters/storage/local-receipt-storage";
import {
  isUnauthorizedError,
  requireAccountantSession,
} from "@/lib/auth/session";
import {
  assertSameOrigin,
  isForbiddenOriginError,
} from "@/lib/auth/origin";
import {
  MAX_TOTAL_BYTES,
  isUuid,
  validateUploadPhotos,
} from "@/lib/upload/guard";

function errorJson(status: number, message: string, correlationId: string) {
  return NextResponse.json({ error: message, correlationId }, { status });
}

function errorCategory(error: unknown): string {
  return error instanceof Error ? error.name.replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 40) || "Error" : "UnknownError";
}

/**
 * POST /api/upload — accepts receipt photos grouped under one client.
 *
 * Body: multipart/form-data
 *   - `clientId` (text) — a UUID identifying the target client company
 *   - `photos` (file, repeated) — the receipt images
 *
 * The ONLY untrusted boundary of the app: every request is size/type/magic-byte
 * validated BEFORE its bytes are buffered. Errors are logged server-side with a
 * correlation id and an opaque message is returned to the client (no DB detail,
 * no stack trace, no paths).
 *
 * OCR is ASYNC (C4): rows are persisted PENDING and one `ocr/row.pending`
 * Inngest event is sent per row; `processOcrRowJob` promotes them out of the
 * request path. The production multimodal-LLM adapter is slice-5 wiring.
 */
export async function POST(req: Request): Promise<Response> {
  const correlationId = randomUUID();
  try {
    // Pre-check the total body size from Content-Length before buffering the
    // whole multipart body via formData().
    const contentLength = Number(req.headers.get("content-length") ?? "NaN");
    if (Number.isFinite(contentLength) && contentLength > MAX_TOTAL_BYTES) {
      return errorJson(
        413,
        "Upload exceeds the total size limit",
        correlationId,
      );
    }

    // W2: same-origin (CSRF) check — the upload costs OCR money and writes rows.
    try {
      assertSameOrigin(req);
    } catch (err) {
      if (isForbiddenOriginError(err)) {
        return errorJson(403, "Cross-origin request rejected", correlationId);
      }
      throw err;
    }

    // C6: server-side auth — the middleware matcher is NOT the enforcement
    // point; this route must deny on its own even if the matcher ever regresses.
    try {
      await requireAccountantSession();
    } catch (err) {
      if (isUnauthorizedError(err)) {
        return errorJson(401, "Authentication required", correlationId);
      }
      throw err;
    }

    const form = await req.formData();

    const rawClientId = form.get("clientId");
    if (typeof rawClientId !== "string" || !isUuid(rawClientId.trim())) {
      return errorJson(400, "clientId must be a valid UUID", correlationId);
    }
    const clientId = rawClientId.trim();
    const rawBatchId = form.get("batchId");
    const rawBatchName = form.get("batchName");
    if (rawBatchId !== null && (typeof rawBatchId !== "string" || !isUuid(rawBatchId))) {
      return errorJson(400, "batchId must be a valid UUID", correlationId);
    }
    if (rawBatchName !== null && typeof rawBatchName !== "string") {
      return errorJson(400, "Invalid batch name", correlationId);
    }
    if (rawBatchId !== null && rawBatchName !== null) {
      return errorJson(400, "Cannot name an existing batch during upload", correlationId);
    }
    const selection = {
      batchId: typeof rawBatchId === "string" ? rawBatchId : undefined,
      name: typeof rawBatchName === "string" ? validateBatchName(rawBatchName) : undefined,
    };

    const files: File[] = [];
    for (const value of form.values()) {
      if (value instanceof File) files.push(value);
    }

    const guarded = await validateUploadPhotos(files);
    if (!guarded.ok) {
      return errorJson(guarded.status, guarded.message, correlationId);
    }

    // Store privately before persisting references. If queueUpload fails, no
    // DB references were committed; only then is deleting the objects safe.
    const storage = new LocalReceiptStorage();
    const stored: string[] = [];
    const db = getDb();
    let result: Awaited<ReturnType<typeof queueUpload>> | undefined;
    try {
      for (const item of guarded.images) {
        const ext = item.storageKey.split(".").at(-1);
        const type = ext === "jpg" ? "image/jpeg" : `image/${ext}`;
        await storage.put(item.storageKey, item.image, type);
        stored.push(item.storageKey);
      }
      result = await queueUpload(clientId, guarded.images, { db }, selection);
    } catch (error) {
      if (error instanceof ReceiptStorageWriteError) stored.push(error.storageKey);
      for (const key of stored) {
        try { await storage.delete(key); }
        catch { await enqueueReceiptCleanup(db, randomUUID(), key); }
      }
      throw error;
    }
    try {
      for (const row of result.rows) {
        await dispatchOcrRow(db, row.id, event => inngest.send(event));
      }
    } catch (error) {
      console.error(`[upload] ${correlationId} dispatch failed (${errorCategory(error)})`);
      return NextResponse.json({ error: "Upload was saved, but processing could not be fully scheduled. Open Review to recover scheduling; do not upload it again.", correlationId, saved: true, batchId: result.batchId, rows: result.rows }, { status: 503 });
    }

    return NextResponse.json(result, { status: 201 });
  } catch (err) {
    if (err instanceof BatchError) return errorJson(err.status, err.message, correlationId);
    const status = classifyDbError(err);
    console.error(`[upload] ${correlationId} failed (${errorCategory(err)})`);
    const message =
      status === 400
        ? "Upload could not be processed (unknown client or invalid reference)"
        : "Upload failed";
    return errorJson(status, message, correlationId);
  }
}
