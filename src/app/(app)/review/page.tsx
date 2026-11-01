import React from "react";
import { getDb } from "@/lib/db/client";
import { listReviewPage } from "@/lib/review/pagination";
import { parseReviewQuery, reviewHref, type ReviewSearchParams } from "@/lib/review/query";
import { resolveArcaEnvironment } from "@/lib/emission/environment";
import { prepareReviewInvoice } from "./prepare-invoice";
import ReviewWorkbench from "./review-workbench";
export const dynamic = "force-dynamic";
interface ReviewPageProps { searchParams?: Promise<ReviewSearchParams> }
export default function ReviewPage(): Promise<React.JSX.Element>;
export default function ReviewPage(props: ReviewPageProps): Promise<React.JSX.Element>;
export default async function ReviewPage(props?: ReviewPageProps) {
  const query = parseReviewQuery(await props?.searchParams ?? {});
  if (query.invalid) return <main className="page-content"><h1>Filtros inválidos</h1><a href="/review">Volver a Revisión</a></main>;
  const pagination = await listReviewPage(getDb(), query);
  if (pagination.missingTicket) return <main className="page-content"><h1>Comprobante no encontrado</h1><a href="/review">Volver a Revisión</a></main>;
  return <ReviewWorkbench key={reviewHref(pagination.query, { selected: "", ticket: "" })} rows={pagination.rows} pagination={pagination} batchId={pagination.query.batch || undefined} selectedRowId={pagination.selectedRowId} prepareInvoice={prepareReviewInvoice} environment={resolveArcaEnvironment(process.env)} />;
}
