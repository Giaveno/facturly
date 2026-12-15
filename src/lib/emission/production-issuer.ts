import { and, eq } from "drizzle-orm";
import { isValidCuit } from "@/domain/cuit";
import { clients, delegations } from "@/lib/db/schema";
import type { Db } from "@/lib/db/types";
import type { CertificateInfo } from "@/lib/credentials/pem";

export class IssuerIdentityError extends Error {}

export function assertCurrentCertificate(cert: CertificateInfo | null, fingerprint: string, now = Date.now()) {
  if (!cert || !fingerprint || cert.fingerprint !== fingerprint ||
      !(Date.parse(cert.notBefore) <= now && now < Date.parse(cert.notAfter))) {
    throw new IssuerIdentityError("El certificado cambió o está fuera de vigencia. Revisá las credenciales de producción.");
  }
  return cert;
}

type Selection = { clientId: string } | { cuit: string; ptoVta: number };

/**
 * This installation operates on behalf of clients. A local delegation records
 * operator intent only. WSFE still has to authorize the represented CUIT.
 */
export async function requireRepresentedIssuer(db: Db, holder: string | null, selection: Selection) {
  if (!holder || !isValidCuit(holder)) {
    throw new IssuerIdentityError("No se pudo identificar al titular del certificado de producción.");
  }
  const [issuer] = await db.select({
    id: clients.id, cuit: clients.cuit, ptoVta: clients.ptoVta,
    enabled: delegations.enabled, delegatedCuit: delegations.cuit,
  }).from(clients).leftJoin(delegations, eq(delegations.clientId, clients.id))
    .where("clientId" in selection ? eq(clients.id, selection.clientId) :
      and(eq(clients.cuit, selection.cuit), eq(clients.ptoVta, selection.ptoVta)));
  if (!issuer || !isValidCuit(issuer.cuit) || !Number.isInteger(issuer.ptoVta) ||
      issuer.ptoVta < 1 || issuer.ptoVta > 99999) {
    throw new IssuerIdentityError("Revisá la empresa emisora y su punto de venta.");
  }
  if (issuer.cuit === holder) {
    throw new IssuerIdentityError("Seleccioná la empresa representada. El CUIT elegido pertenece al titular del certificado.");
  }
  if (!issuer.enabled || issuer.delegatedCuit !== issuer.cuit) {
    throw new IssuerIdentityError("Revisá la delegación de la empresa emisora en Facturly.");
  }
  return { clientId: issuer.id, issuerCuit: issuer.cuit, ptoVta: issuer.ptoVta };
}
