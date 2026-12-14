import { desc, inArray } from "drizzle-orm";
import { auditLog } from "@/lib/db/schema";
import type { Db } from "@/lib/db/types";

export interface DashboardActivityEvent {
  id: string;
  action: "invoice.approved" | "invoice.rejected" | "batch.renamed" | "batch.closed";
  createdAt: string;
}

export type DashboardActivityResult =
  | { status: "ready"; events: DashboardActivityEvent[] }
  | { status: "unavailable" };

function isBusinessAction(action: unknown): action is DashboardActivityEvent["action"] {
  return action === "invoice.approved" || action === "invoice.rejected"
    || action === "batch.renamed" || action === "batch.closed";
}

export async function getDashboardActivity(db: Db): Promise<DashboardActivityResult> {
  try {
    const rows: unknown = await db
      .select({ id: auditLog.id, action: auditLog.action, createdAt: auditLog.createdAt })
      .from(auditLog)
      .where(inArray(auditLog.action, ["invoice.approved", "invoice.rejected", "batch.renamed", "batch.closed"]))
      .orderBy(desc(auditLog.createdAt), desc(auditLog.id))
      .limit(3);
    if (!Array.isArray(rows) || rows.length > 3) return { status: "unavailable" };
    const events: DashboardActivityEvent[] = [];
    for (const row of rows) {
      if (typeof row !== "object" || row === null
        || !("id" in row) || typeof row.id !== "string" || row.id.length === 0
        || !("action" in row) || !isBusinessAction(row.action)
        || !("createdAt" in row) || !(row.createdAt instanceof Date)
        || !Number.isFinite(row.createdAt.getTime())) return { status: "unavailable" };
      events.push({ id: row.id, action: row.action, createdAt: row.createdAt.toISOString() });
    }
    return { status: "ready", events };
  } catch {
    return { status: "unavailable" };
  }
}
