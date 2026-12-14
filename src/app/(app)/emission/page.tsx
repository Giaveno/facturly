import { resolveArcaEnvironment } from "@/lib/emission/environment";
import EmissionForm from "./emission-form";
import { getDb } from "@/lib/db/client";
import { listClients } from "@/lib/clients/clients";
import Link from "next/link";
import styles from "./emission-form.module.css";

export const dynamic = "force-dynamic";

export default async function EmissionPage() {
  const environment = resolveArcaEnvironment(process.env);
  if (environment === "production") {
    return <main className={`page-content ${styles.page}`}>
      <div className={`page-heading ${styles.heading}`}><h1>Nuevo comprobante</h1></div>
      <section className={styles.productionNotice} aria-labelledby="production-emission-title">
        <span>Producción · Emisión fiscal real</span>
        <h2 id="production-emission-title">Emití desde Revisión</h2>
        <p>La emisión directa no está habilitada en producción. Revisá y aprobá tus comprobantes antes de solicitar la emisión individual o por lote.</p>
        <Link href="/review?status=ready">Ir a Revisión</Link>
      </section>
    </main>;
  }
  const companies = await listClients(getDb());
  return <main className={`page-content ${styles.page}`}>
    <div className={`page-heading ${styles.heading}`}><div><h1>Nuevo comprobante</h1><p className="lede">Completá los datos para emitir un comprobante de prueba.</p></div><strong className="homologation-banner">Homologación: sin validez fiscal</strong></div>
    <EmissionForm environment={environment} companies={companies.map(({ id, razonSocial, cuit }) => ({ id, razonSocial, cuit }))} />
  </main>;
}
