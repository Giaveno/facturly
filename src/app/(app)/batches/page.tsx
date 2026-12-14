import React from "react";
import { isInvoiceImportSetupRequired } from "@/lib/invoice-import/http";
import SetupRequired from "../invoice-import/setup-required";
import Link from "next/link";
import { getDb } from "@/lib/db/client";
import { listBatchIdsWithPdfs } from "@/lib/batch-pdf/candidates";
import { listBatches } from "@/lib/batches/batches";
import BatchList from "./batch-list";
import { resolveExplicitArcaEnvironment } from "@/lib/emission/presentation-environment";
import { ArrowUpFromLine } from "lucide-react";
import styles from "./batch-list.module.css";

export const dynamic = "force-dynamic";

export default async function BatchesPage() {
  let batches, downloadableBatchIds;
  try {
    const db = getDb();
    [batches, downloadableBatchIds] = await Promise.all([listBatches(db), listBatchIdsWithPdfs(db)]);
  }
  catch (error) { if (isInvoiceImportSetupRequired(error)) return <SetupRequired />; throw error; }
  return <main className={`page-content ${styles.page}`}>
    <div className={`page-heading ${styles.heading}`}><div><h1>Lotes</h1><p className="lede">Cada grupo de trabajo, con su empresa y su avance.</p></div><Link className={styles.primary} href="/"><ArrowUpFromLine size={16} aria-hidden="true" />Cargar comprobantes</Link></div>
    <BatchList batches={batches} downloadableBatchIds={downloadableBatchIds} environment={resolveExplicitArcaEnvironment(process.env)} />
  </main>;
}
