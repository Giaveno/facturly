import { and, count, eq, gte, isNotNull, lte, sql } from "drizzle-orm";
import type { ArcaEnvironment } from "@/adapters/arca/constants";
import { getCredentialInfo } from "@/lib/credentials/service";
import { InvalidPemError, type CertificateInfo } from "@/lib/credentials/pem";
import { clients, comprobantes, emissionRequests, emissionSeriesClaims } from "@/lib/db/schema";
import type { Db } from "@/lib/db/types";

type Alert = { code: string; severity: "critical" | "warning"; message: string };
const day = 86400000;

export function certificateAlert(cert: Pick<CertificateInfo, "notBefore" | "notAfter"> | null, now: number): Alert | null {
  if (!cert) return { code: "missing", severity: "critical", message: "Falta configurar el certificado de ARCA." };
  const start = Date.parse(cert.notBefore);
  const end = Date.parse(cert.notAfter);
  if (!(start < end)) return { code: "invalid", severity: "critical", message: "No se pudo validar la vigencia del certificado." };
  if (now < start) return { code: "future", severity: "critical", message: "El certificado todavía no está vigente." };
  if (now >= end) return { code: "expired", severity: "critical", message: "Certificado vencido. Renovalo antes de continuar." };
  const days = Math.ceil((end - now) / day);
  if (days > 30) return null;
  return { code: "expiring", severity: days <= 7 ? "critical" : "warning",
    message: `El certificado vence en ${days === 1 ? "24 horas o menos" : days + " días o menos"}. Prepará la renovación.` };
}

export async function fiscalControl(db: Db, environment: ArcaEnvironment, date = new Date()) {
  const now = date.getTime();
  const alerts: Alert[] = [];
  let expires: string | null = null;
  try {
    const cert = await getCredentialInfo(db);
    const alert = certificateAlert(cert, now);
    if (alert) alerts.push(alert);
    if (cert && alert?.code !== "invalid") expires = new Date(cert.notAfter).toISOString();
  } catch (error) {
    if (!(error instanceof InvalidPemError)) throw error;
    alerts.push({ code: "invalid", severity: "critical", message: "No se pudo leer el certificado. Revisá las credenciales." });
  }
  const scope = eq(comprobantes.ambiente, environment === "production" ? "produccion" : "homologacion");
  const since = new Date(now - day);
  const [stats, failures, blocked, companies] = await Promise.all([
    db.select({
      uncertain: count(sql`case when ${comprobantes.estado} = 'incierto' then 1 end`),
      stalled: count(sql`case when ${comprobantes.estado} = 'pendiente' and ${lte(comprobantes.updatedAt, new Date(now - 600000))} then 1 end`),
      rejected: count(sql`case when ${comprobantes.estado} = 'rechazado' and ${gte(comprobantes.updatedAt, since)} then 1 end`),
    }).from(comprobantes).where(scope),
    db.select({ n: count() }).from(emissionRequests).where(and(eq(emissionRequests.confirmedEnvironment, environment),
      gte(emissionRequests.failedAt, since))),
    db.select({ n: count() }).from(emissionSeriesClaims).where(and(
      sql`${emissionSeriesClaims.seriesKey} like ${'["' + environment + '",%'}`,
      sql`(${emissionSeriesClaims.uncertain} or (${isNotNull(emissionSeriesClaims.owner)} and ${lte(emissionSeriesClaims.leaseExpiresAtMs, now)}))`)),
    db.select({ id: clients.id, name: clients.razonSocial }).from(clients).orderBy(clients.razonSocial),
  ]);
  const add = (code: string, n: number, severity: Alert["severity"], message: string) => {
    if (n) alerts.push({ code, severity, message: `${message} (${n})` });
  };
  add("uncertain", stats[0]!.uncertain, "critical", "Comprobantes inciertos. Consultá ARCA antes de reintentar.");
  add("stalled", stats[0]!.stalled, "critical", "Reservas pendientes hace al menos 10 minutos. Verificá su estado.");
  add("blocked", blocked[0]!.n, "critical", "Series bloqueadas o con reserva vencida. Revisá la conciliación.");
  add("rejected", stats[0]!.rejected, "warning", "Rechazos locales o de ARCA en las últimas 24 horas.");
  add("failed", failures[0]!.n, "warning", "Solicitudes fallidas en las últimas 24 horas.");
  return { environment, checkedAt: date.toISOString(), expires, alerts, companies };
}
