import { CompanyContextLink } from "./company-context";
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
          <p className="lede">De una imagen al próximo paso. Seleccioná la empresa y organizá tus cobros.</p></div>
      </div>
      <UploadForm batches={batches} clients={clients.map(({ id, razonSocial, cuit }) => ({ id, razonSocial, cuit }))} />
      <p className="page-footer-link"><CompanyContextLink href="/review">Ver comprobantes para revisar <ArrowUpRight size={14} aria-hidden="true" /></CompanyContextLink></p>
    </main>
  );
}
