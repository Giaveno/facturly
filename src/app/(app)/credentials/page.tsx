import { resolveArcaEnvironment } from "@/lib/emission/environment";
import type { ArcaEnvironment } from "@/adapters/arca/constants";
import { getDb } from "@/lib/db/client";
import { getCredentialInfo } from "@/lib/credentials/service";
import CredentialsForm from "./credentials-form";
import styles from "./credentials.module.css";

export const dynamic = "force-dynamic";

/**
 * ARCA credentials page — the "plug in ARCA" step. Shows the currently loaded
 * certificate's PUBLIC metadata (subject, CUIT, expiry) and a form to upload
 * (or replace) the certificate + private key. The private key is encrypted at
 * rest and is NEVER shown here.
 */
export default async function CredentialsPage() {
  let environment: ArcaEnvironment | null;
  try { environment = resolveArcaEnvironment(process.env); }
  catch { environment = null; }
  const info = await getCredentialInfo(getDb());

  return (
    <main className={`page-content ${styles.page}`}>
      <div className={`page-heading ${styles.heading}`}><div><h1>Credenciales ARCA</h1><p className={styles.lede}>Administrá el certificado público y la clave privada usados por el servicio.</p></div></div>

      <section className={styles.summary} aria-labelledby="certificate-heading">
        <h2 id="certificate-heading">Certificado cargado</h2>
        {info ? (
          <dl className={styles.metadata}>
            <div><dt>Titular</dt><dd>{info.subjectCn}</dd></div>
            <div><dt>CUIT</dt><dd>{info.cuit ?? "No identificado en el certificado"}</dd></div>
            <div><dt>Válido desde</dt><dd>{info.notBefore}</dd></div>
            <div><dt>Vencimiento</dt><dd>{info.notAfter}</dd></div>
            <div className={styles.fingerprint}><dt>Huella SHA-256</dt><dd>{info.fingerprint}</dd></div>
          </dl>
        ) : (
          <div className={styles.empty}><strong>No hay un certificado cargado.</strong><p>Subí el certificado y su clave privada para continuar con la configuración.</p></div>
        )}
        <p className={styles.notice}>Los datos mostrados corresponden al certificado público del representante, que puede diferir del CUIT de la empresa emisora autorizada. La clave privada nunca se vuelve a mostrar.</p>
      </section>

      <section className={styles.upload} aria-labelledby="upload-heading">
        <h2 id="upload-heading">{info ? "Reemplazar certificado y clave" : "Cargar certificado y clave"}</h2>
        <p className={styles.environment}>Entorno configurado: {environment === "homologacion" ? "homologación" : environment === "production" ? "producción" : "no válido (prueba deshabilitada)"}. El modo de desarrollo de la aplicación no determina el ambiente fiscal de ARCA.</p>
        <CredentialsForm key={environment} initialCertificate={info} environment={environment} />
      </section>
    </main>
  );
}
