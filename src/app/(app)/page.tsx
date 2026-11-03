import Link from "next/link";
import { ArrowUpRight } from "lucide-react";
import UploadForm from "../upload-form";
import styles from "../upload-form.module.css";
import { getDb } from "@/lib/db/client";
import { listBatches } from "@/lib/batches/batches";
import { listClients } from "@/lib/clients/clients";

export const dynamic = "force-dynamic";

export default async function Home() {
  const db = getDb();
  const clients = await listClients(db);
  const batches = await listBatches(db);
  return (
    <main className={`page-content ${styles.page}`}>
      <div className={`page-heading ${styles.heading}`}>
        <div><h1>Cargar comprobantes</h1>
          <p className="lede">Subí los comprobantes para registrar sus datos y revisarlos antes de continuar.</p></div>
      </div>
      <UploadForm batches={batches} clients={clients.map(({ id, razonSocial, cuit }) => ({ id, razonSocial, cuit }))} />
      <p className="page-footer-link"><Link href="/review">Ver comprobantes para revisar <ArrowUpRight size={14} aria-hidden="true" /></Link></p>
    </main>
  );
}
