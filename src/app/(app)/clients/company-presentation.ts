import type { ClientWithDelegation } from "@/lib/clients/clients";

export function filterCompanies<T extends Pick<ClientWithDelegation, "razonSocial" | "cuit">>(companies: readonly T[], query: string): T[] {
  const text = query.trim().toLocaleLowerCase("es-AR");
  const digits = text.replace(/\D/g, "");
  const isCuitQuery = digits.length > 0 && /^[\d\s\p{P}]+$/u.test(text);
  return companies.filter(company => !text || company.razonSocial.toLocaleLowerCase("es-AR").includes(text) || (isCuitQuery && company.cuit.replace(/\D/g, "").includes(digits)));
}

export function formatCompanyCuit(cuit: string): string {
  const digits = cuit.replace(/\D/g, "");
  return digits.length === 11 ? `${digits.slice(0, 2)}-${digits.slice(2, 10)}-${digits.slice(10)}` : cuit;
}

export function companyInitials(name: string): string {
  return name.trim().split(/\s+/).slice(0, 2).map(word => Array.from(word)[0] ?? "").join("").toLocaleUpperCase("es-AR");
}
