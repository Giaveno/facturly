import { invoiceImportHttp } from "@/lib/invoice-import/http";
export const runtime = "nodejs";
export async function GET(req: Request) { return invoiceImportHttp(req, "template"); }
