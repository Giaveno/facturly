import React from "react";
import { requireAccountantSession } from "@/lib/auth/session";
import { getDb } from "@/lib/db/client";
import { getClientDashboard, type ClientDashboardResult } from "@/lib/dashboard/service";
import { getCredentialInfo } from "@/lib/credentials/service";
import { isLookupEnvironment } from "@/lib/padron/contract";
import { isUuid } from "@/lib/upload/guard";
import { DashboardState } from "../../dashboard/presentation";
import CompanyDetail from "./company-detail";
export const dynamic = "force-dynamic";
export default async function ClientPage({ params }: { params: Promise<{ id: string }> }) {
  await requireAccountantSession();
  const { id } = await params;
  if (!isUuid(id)) return <main className="page-content"><DashboardState status="client-not-found" /></main>;
  let result: ClientDashboardResult;
  try { result = await getClientDashboard(getDb(), id); } catch { result = { status: "unavailable" }; }
  if (result.status !== "ready") return <main className="page-content"><DashboardState status={result.status} /></main>;
  const environment = isLookupEnvironment(process.env.ARCA_ENV) ? process.env.ARCA_ENV : null;
  let fingerprint: string | null = null;
  if (environment) {
    try { fingerprint = (await getCredentialInfo(getDb()))?.fingerprint ?? null; } catch { fingerprint = null; }
  }
  return <CompanyDetail dashboard={result} environment={environment} fingerprint={fingerprint} />;
}
