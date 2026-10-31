import React from "react";
import Link from "next/link";
import { getDb } from "@/lib/db/client";
import { listBatches } from "@/lib/batches/batches";
import BatchList from "./batch-list";

export const dynamic = "force-dynamic";

export default async function BatchesPage() {
  const batches = await listBatches(getDb());
  return <main className="page-content">
    <div className="page-heading"><div><p className="eyebrow">Organización del trabajo</p><h1>Lotes</h1><p className="lede">Retomá las cargas de cada empresa y consultá qué falta revisar.</p></div><Link className="button" href="/">Cargar comprobantes</Link></div>
    <BatchList batches={batches} />
  </main>;
}
