import { handleEmissionRequest } from "@/lib/emission/request-emission-route";

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  return handleEmissionRequest(req, (await params).id, "batch");
}

export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  return handleEmissionRequest(req, (await params).id, "batch");
}
