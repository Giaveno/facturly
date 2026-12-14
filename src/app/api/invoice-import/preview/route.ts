import { invoiceImportHttp } from "@/lib/invoice-import/http";
export const runtime = "nodejs";
export async function POST(req: Request) { return invoiceImportHttp(req, "preview"); }
