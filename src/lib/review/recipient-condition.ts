import { getCredentialInfo } from "@/lib/credentials/service";
import type { Db } from "@/lib/db/types";
import { createPadronLookup, lookupCuit, type PadronLookupReport } from "@/lib/padron/lookup";
import { DrizzleCredentialsRepository } from "@/lib/db/credentials-repository";
import { DrizzleTaCacheStore } from "@/lib/db/ta-cache-store";
import type { VerifiedRecipientCondition } from "@/domain/review-fiscal-data";

/** Same explicit fiscal evidence as Consulta de CUIT. */
export async function lookupVerifiedRecipientCondition(db: Db, cuit: string, env: Record<string, string | undefined> = process.env): Promise<VerifiedRecipientCondition | "unresolved"> {
  const certificate = await getCredentialInfo(db);
  if (!certificate) return "unresolved";
  const result = await lookupCuit(db, env, cuit, certificate.fingerprint);
  return verifiedCondition(result);
}

function verifiedCondition(result: PadronLookupReport): VerifiedRecipientCondition | "unresolved" {
  return result.reason === "explicit_tax" && result.condition !== "no-determinada" ? result.condition : "unresolved";
}

export interface RecipientEvidence {
  condition?: VerifiedRecipientCondition;
  name?: string;
  problem?: string;
}

const reasons = {
  not_found: "Padrón no encontró este CUIT.",
  ambiguous_data: "Los datos fiscales son insuficientes o contradictorios.",
  no_supported_tax: "Sin inscripción de IVA activa reconocida por Facturly.",
  explicit_tax: "Padrón no confirmó la condición de IVA.",
};

const failures: Record<string, string> = {
  credentials: "Revisá el certificado de ARCA.",
  changed: "Cambió el certificado. Volvé a consultar.",
  timeout: "Padrón tardó demasiado en responder.",
  cooldown: "Esperá unos segundos y volvé a intentar.",
  invalid_cuit: "CUIT inválido.",
  environment: "Revisá el entorno de ARCA.",
};

export interface PreviewLookupOptions {
  scope: string;
  progress: (done: number, total: number) => void;
  signal: AbortSignal;
}

// Only successful preview results are reusable. Confirmation always queries again.
const previews = new Map<string, { expires: number; results: Map<string, RecipientEvidence> }>();
function previewCache(scope: string) {
  const now = Date.now();
  for (const [key, entry] of previews) if (entry.expires <= now) previews.delete(key);
  const previous = previews.get(scope);
  if (previous) return previous.results;
  if (previews.size >= 8) previews.delete(previews.keys().next().value!);
  const results = new Map<string, RecipientEvidence>();
  previews.set(scope, { expires: now + 5 * 60_000, results });
  return results;
}

export async function lookupExcelRecipients(db: Db, cuits: string[], environment: "production" | "homologacion", options?: PreviewLookupOptions) {
  const results = new Map<string, RecipientEvidence>();
  const targets = new Set(cuits);
  if (!targets.size) return results;
  const certificate = await getCredentialInfo(db).catch(() => null);
  if (!certificate) {
    for (const cuit of targets) results.set(cuit, { problem: "No hay un certificado de ARCA disponible." });
    options?.progress(targets.size, targets.size);
    return results;
  }
  const cache = options && previewCache([environment, certificate.fingerprint, options.scope].join(":"));
  const pending = [...targets].filter(cuit => {
    const cached = cache?.get(cuit);
    if (cached) results.set(cuit, cached);
    return !cached;
  });
  const repository = new DrizzleCredentialsRepository(db);
  const store = new DrizzleTaCacheStore(db);
  const env = { ...process.env, ARCA_ENV: environment };
  const queue = pending.values();
  let done = 0;
  options?.progress(0, pending.length);
  async function worker(fingerprint: string) {
    for (const cuit of queue) {
      options?.signal.throwIfAborted();
      try {
        const lookup = createPadronLookup({ repository, store, env });
        const report = await lookup(cuit, fingerprint);
        const condition = verifiedCondition(report);
        const name = report.razonSocial && report.razonSocial.length <= 200 ? report.razonSocial : undefined;
        const evidence = condition === "unresolved" ? { problem: reasons[report.reason], name } : { condition, name };
        results.set(cuit, evidence);
        if (condition !== "unresolved") cache?.set(cuit, evidence);
      } catch (error) {
        const code = error instanceof Error ? error.message : "";
        const problem = Object.hasOwn(failures, code) ? failures[code] : "Falló la comunicación con Padrón.";
        results.set(cuit, { problem });
      }
      options?.progress(++done, pending.length);
    }
  }
  await Promise.all(Array.from({ length: Math.min(4, pending.length) }, () => worker(certificate.fingerprint)));
  return results;
}
