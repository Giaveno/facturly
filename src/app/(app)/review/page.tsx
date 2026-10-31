import React from "react";
import { isUuid } from "@/lib/upload/guard";
import { getDb } from "@/lib/db/client";
import { listReviewInvoices } from "@/lib/review/read-model";
import { resolveArcaEnvironment } from "@/lib/emission/environment";
import ReviewWorkbench from "./review-workbench";
export const dynamic = "force-dynamic";
interface ReviewPageProps {searchParams?:Promise<{ticket?:string;batch?:string}>}
export default function ReviewPage():Promise<React.JSX.Element>;
export default function ReviewPage(props:ReviewPageProps):Promise<React.JSX.Element>;
export default async function ReviewPage(props?:ReviewPageProps) {
 const selection=await props?.searchParams;
 if (selection?.batch && !isUuid(selection.batch)) return <main className="page-content"><h1>Lote inválido</h1></main>;
 const rows = await listReviewInvoices(getDb(), selection?.batch);
 return <ReviewWorkbench batchId={selection?.batch} key={`${selection?.batch??"all"}:${selection?.ticket??"queue"}`} rows={rows} selectedRowId={selection?.ticket} environment={resolveArcaEnvironment(process.env)} />;
}
