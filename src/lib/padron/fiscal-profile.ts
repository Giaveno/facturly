import { XMLParser } from "fast-xml-parser";
import { parsePadronLookup, type PadronLookupData } from "@/adapters/arca/padron-lookup";

export type MonotributoCategoryLetter = "A" | "B" | "C" | "D" | "E" | "F" | "G" | "H" | "I" | "J" | "K";
export interface MonotributoCategory {
  category: MonotributoCategoryLetter;
  id: number;
  description: string;
  period: string;
}
export interface FiscalActivity {
  id: number;
  description?: string;
  period: string;
}
export interface FiscalProfile {
  monotributoCategory: MonotributoCategory | null;
  activities: FiscalActivity[];
}
export interface FiscalProfileData extends PadronLookupData {
  fiscalProfile: FiscalProfile;
}
function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
function record(value: unknown): Record<string, unknown> {
  return isRecord(value) ? value : {};
}
function list(value: unknown): unknown[] {
  return value === undefined ? [] : Array.isArray(value) ? value : [value];
}
export function isFiscalPeriod(value: unknown): value is string {
  return typeof value === "string" && /^[1-9]\d{3}(0[1-9]|1[0-2])$/.test(value);
}
function numericId(value: unknown): number | null {
  return typeof value === "string" && /^[1-9]\d{0,8}$/.test(value) ? Number(value) : null;
}
function description(value: unknown): string | undefined {
  return typeof value === "string" && value.trim().length > 0 && value.length <= 500 && !/[\u0000-\u001f\u007f]/.test(value) ? value.trim() : undefined;
}
function isCategoryLetter(value: unknown): value is MonotributoCategoryLetter {
  return typeof value === "string" && /^[A-K]$/.test(value);
}
function parseCategory(value: unknown): MonotributoCategory | null {
  const data = record(value);
  const id = numericId(data.idCategoria);
  const label = description(data.descripcionCategoria);
  const letter = label?.split(/\s+/)[0];
  return id !== null && label && isCategoryLetter(letter) && isFiscalPeriod(data.periodo) ? { category: letter, id, description: label, period: data.periodo } : null;
}
function parseActivity(value: unknown): FiscalActivity | null {
  const data = record(value);
  const id = numericId(data.idActividad);
  const label = description(data.descripcionActividad);
  return id !== null && isFiscalPeriod(data.periodo) ? { id, period: data.periodo, ...(label ? { description: label } : {}) } : null;
}
export function parseFiscalProfile(xml: string, targetCuit: string): FiscalProfileData {
  const data = parsePadronLookup(xml, targetCuit);
  const fiscalProfile: FiscalProfile = { monotributoCategory: null, activities: [] };
  if (data.status === "not_found") return { ...data, fiscalProfile };
  const parsed: unknown = new XMLParser({ removeNSPrefix: true, ignoreAttributes: true, parseTagValue: false }).parse(xml);
  const person = record(record(record(record(parsed).Envelope).Body).getPersona_v2Response).personaReturn;
  const mono = record(record(person).datosMonotributo);
  const general = record(record(person).datosRegimenGeneral);
  fiscalProfile.monotributoCategory = parseCategory(mono.categoriaMonotributo);
  const activities = new Map<string, FiscalActivity>();
  for (const value of [...list(mono.actividad), ...list(mono.actividadMonotributista), ...list(general.actividad)]) {
    const activity = parseActivity(value);
    if (!activity) continue;
    const key = `${activity.id}:${activity.period}`;
    const existing = activities.get(key);
    if (!existing) activities.set(key, activity);
    else if (!existing.description && activity.description) existing.description = activity.description;
  }
  fiscalProfile.activities = [...activities.values()];
  return { ...data, fiscalProfile };
}
