import React from "react";
import { isUuid } from "@/lib/uuid";
import { isInvoiceImportSetupRequired } from "@/lib/invoice-import/http";
import SetupRequired from "../invoice-import/setup-required";
import { getDb } from "@/lib/db/client";
import { listReviewPage } from "@/lib/review/pagination";
import { parseReviewQuery, reviewHref, type ReviewSearchParams } from "@/lib/review/query";
import { resolveExplicitArcaEnvironment } from "@/lib/emission/presentation-environment";
import { prepareReviewInvoice } from "./prepare-invoice";
import ReviewWorkbench from "./review-workbench";
export const dynamic = "force-dynamic";
interface ReviewPageProps { searchParams?: Promise<ReviewSearchParams> }
export default function ReviewPage(): Promise<React.JSX.Element>;
export default function ReviewPage(props: ReviewPageProps): Promise<React.JSX.Element>;
export default async function ReviewPage(props?: ReviewPageProps) {
  const params = await props?.searchParams ?? {};
  const explicitIdentity = [params.ticket, params.batch].some(value => typeof value === "string" && isUuid(value));
  const query = parseReviewQuery(explicitIdentity ? { ...params, company: undefined } : params);
  if (query.invalid) return <main className="page-content"><h1>Filtros inválidos</h1><a href="/review">Volver a Revisión</a></main>;
  let pagination;
  try { pagination = await listReviewPage(getDb(), query); }
  catch (error) { if (isInvoiceImportSetupRequired(error)) return <SetupRequired />; throw error; }
  if (pagination.missingTicket) return <main className="page-content"><h1>Comprobante no encontrado</h1><a href="/review">Volver a Revisión</a></main>;
  return <ReviewWorkbench key={reviewHref(pagination.query, { selected: "", ticket: "" })} rows={pagination.rows} pagination={pagination} batchId={pagination.query.batch || undefined} selectedRowId={pagination.selectedRowId} prepareInvoice={prepareReviewInvoice} environment={resolveExplicitArcaEnvironment(process.env)} />;
}
