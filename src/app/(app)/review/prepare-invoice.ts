"use server";
import { headers } from "next/headers";
import { assertSameOrigin } from "@/lib/auth/origin";
import { requireAccountantSession } from "@/lib/auth/session";
import { getDb } from "@/lib/db/client";
import { isUuid } from "@/lib/upload/guard";
import { materializeInvoice } from "@/lib/review/workflow";
export async function prepareReviewInvoice(rowId: string): Promise<string> {
  if (!isUuid(rowId)) throw new Error("Invalid row id");
  assertSameOrigin(new Request("https://review.invalid", { headers: new Headers(await headers()) }));
  await requireAccountantSession();
  const invoice = await materializeInvoice(getDb(), rowId);
  return invoice.id;
}
