import { isValidCuit } from "@/domain/cuit";
import type { FiscalProfile, FiscalProfileData } from "./fiscal-profile";
import type { ArcaEnvironment } from "@/adapters/arca/constants";

export function isLookupEnvironment(value: unknown): value is ArcaEnvironment {
  return value === "homologacion" || value === "production";
}
export interface PadronLookupReport extends FiscalProfileData {
  cuit: string;
  environment: ArcaEnvironment;
  source: "ws_sr_constancia_inscripcion";
  fingerprint: string;
  checkedAt: string;
  authentication: "authenticated";
  dataResponse: "received";
}
function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
function isDescription(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= 500 && !/[\u0000-\u001f\u007f]/.test(value);
}
function isPeriod(value: unknown): value is string {
  return typeof value === "string" && /^[1-9]\d{3}(0[1-9]|1[0-2])$/.test(value);
}
function isId(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value > 0 && value <= 999999999;
}
export function isFiscalProfile(value: unknown): value is FiscalProfile {
  if (!isRecord(value) || !Array.isArray(value.activities)) return false;
  const category = value.monotributoCategory;
  if (category !== null && (!isRecord(category) || typeof category.category !== "string" || !/^[A-K]$/.test(category.category) || !isId(category.id) || !isPeriod(category.period) || !isDescription(category.description) || category.description.split(/\s+/)[0] !== category.category)) return false;
  return value.activities.every((activity: unknown) => isRecord(activity) && isId(activity.id) && isPeriod(activity.period) && (activity.description === undefined || isDescription(activity.description)));
}
export function isPadronLookupReport(value: unknown): value is PadronLookupReport {
  if (!isRecord(value) || !isLookupEnvironment(value.environment) || value.source !== "ws_sr_constancia_inscripcion" || !isFiscalProfile(value.fiscalProfile)) return false;
  if (typeof value.cuit !== "string" || !normalizeLookupCuit(value.cuit) || typeof value.fingerprint !== "string" || !/^[a-f0-9]{64}$/.test(value.fingerprint) || value.authentication !== "authenticated" || value.dataResponse !== "received" || typeof value.checkedAt !== "string" || !Number.isFinite(Date.parse(value.checkedAt))) return false;
  if (value.razonSocial !== undefined && (typeof value.razonSocial !== "string" || value.razonSocial.length > 401 || /[\u0000-\u001f\u007f]/.test(value.razonSocial))) return false;
  if (value.status === "not_found") return value.condition === "no-determinada" && value.reason === "not_found" && value.fiscalProfile.monotributoCategory === null && value.fiscalProfile.activities.length === 0;
  return value.status === "found" && ((value.reason === "explicit_tax" && (value.condition === "ri" || value.condition === "monotributista" || value.condition === "exento")) || (value.condition === "no-determinada" && (value.reason === "no_supported_tax" || value.reason === "ambiguous_data")));
}
export const HOMOLOGATION_DISCLAIMER = "Homologación: datos de prueba; no acredita situación fiscal real";
export function normalizeLookupCuit(value: unknown): string | null {
  if (typeof value !== "string" || value.length > 32 || !/^[\d\s-]+$/.test(value)) return null;
  const normalized = value.replace(/[\s-]/g, "");
  return isValidCuit(normalized) ? normalized : null;
}
