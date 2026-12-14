import { historyImportPost } from "@/lib/history-import/http";
export const runtime = "nodejs";
export async function POST(req: Request, context: { params: Promise<{ id: string }> }) {
  return historyImportPost(req, context, "preview");
}
