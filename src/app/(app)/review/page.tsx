import React from "react";
import { getDb } from "@/lib/db/client";
import { listReviewInvoices } from "@/lib/review/read-model";
import { resolveArcaEnvironment } from "@/lib/emission/environment";
import ReviewWorkbench from "./review-workbench";
export const dynamic = "force-dynamic";
interface ReviewPageProps {searchParams?:Promise<{ticket?:string}>}
export default function ReviewPage():Promise<React.JSX.Element>;
export default function ReviewPage(props:ReviewPageProps):Promise<React.JSX.Element>;
export default async function ReviewPage(props?:ReviewPageProps) {
 const rows = await listReviewInvoices(getDb());
 const selection=await props?.searchParams;
 return <ReviewWorkbench key={selection?.ticket??"queue"} rows={rows} selectedRowId={selection?.ticket} environment={resolveArcaEnvironment(process.env)} />;
}
