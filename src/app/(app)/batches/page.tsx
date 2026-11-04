import React from "react";
import Link from "next/link";
import { getDb } from "@/lib/db/client";
import { listBatches } from "@/lib/batches/batches";
import BatchList from "./batch-list";
import { ArrowUpFromLine } from "lucide-react";
import styles from "./batch-list.module.css";

export const dynamic = "force-dynamic";

export default async function BatchesPage() {
  const batches = await listBatches(getDb());
  return <main className={`page-content ${styles.page}`}>
    <div className={`page-heading ${styles.heading}`}><div><h1>Lotes</h1><p className="lede">Retomá las cargas de cada empresa y consultá qué falta revisar.</p></div><Link className={styles.primary} href="/"><ArrowUpFromLine size={16} aria-hidden="true" />Cargar comprobantes</Link></div>
    <BatchList batches={batches} />
  </main>;
}
