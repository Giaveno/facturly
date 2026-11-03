import { DiagnosticError, validInput, type DiagnosticReport, type DiagnosticInput } from "./production-connectivity";

export const HELP = `Production ARCA connectivity diagnostic (no issuance)
Usage: pnpm arca:production-connectivity --environment production --certificate <path> --private-key <path> --represented-cuit <11 digits> --point-of-sale <1-99999>
       pnpm arca:production-connectivity --help
Requires DATABASE_URL in the process environment; no automatic .env loading.
Uses production WSAA loginCms (if needed) and WSFE FEParamGetPtosVenta only.
May persist/renew a technical ticket in the existing database cache.
Reports only the requested point's public emission, blocking, and deregistration fields.
Emission code is 1-16 uppercase alphanumeric characters, or unknown.
EmisionTipo present: yes/no; type: missing/string/object/array/number/boolean/null.
EmisionTipo length: string UTF-16 length, otherwise omitted.
EmisionTipo value: ASCII-safe JSON string only at UTF-16 length 0-32, otherwise omitted.
This field observation preserves spaces/case; no raw response or extra requests.
Does not replace stored credentials or enable production issuance.
Does not prove recipient Padron permissions or full fiscal readiness.
`;
interface Result { exitCode: number; stdout: string; stderr: string }
export async function runCli(args: string[], execute: (input: DiagnosticInput) => Promise<DiagnosticReport>): Promise<Result> {
  if (args.length === 1 && args[0] === "--help") return { exitCode: 0, stdout: HELP, stderr: "" };
  const flags = ["--environment", "--certificate", "--private-key", "--represented-cuit", "--point-of-sale"];
  const values = new Map<string, string>();
  const invalid = (): Result => ({ exitCode: 2, stdout: "", stderr: "Invalid arguments. Use --help.\n" });
  for (let i = 0; i < args.length; i += 2) {
    const flag = args[i];
    const value = args[i + 1];
    if (!flag || !flags.includes(flag) || values.has(flag) || !value?.trim() || value.startsWith("--")) return invalid();
    values.set(flag, value);
  }
  if (values.size !== flags.length) return invalid();
  const pv = values.get("--point-of-sale") ?? "";
  const input: DiagnosticInput = {
    environment: values.get("--environment") ?? "", certificate: values.get("--certificate") ?? "",
    privateKey: values.get("--private-key") ?? "", representedCuit: values.get("--represented-cuit") ?? "", pointOfSale: Number(pv),
  };
  if (!/^\d{1,5}$/.test(pv) || !validInput(input)) return invalid();
  try {
    const { classification, point } = await execute(input);
    const observed = point?.emissionObservation;
    const observationDetails = !observed ? "" :
      `EmisionTipo present: ${observed.present ? "yes" : "no"}\nEmisionTipo type: ${observed.type}\n` +
      `EmisionTipo length: ${observed.type === "string" ? observed.length : "omitted"}\n` +
      `EmisionTipo value: ${observed.type === "string" ? observed.escapedValue ?? "omitted" : "omitted"}\n`;
    const details = !point ? "Point details: unavailable\n" :
      `Emission type: ${point.emissionType}\nBlocked: ${point.blocked === true ? "yes" : point.blocked === false ? "no" : "unknown"}\n` +
      `Deregistration date: ${point.deregisteredOn ?? (["absent", "empty"].includes(point.deregistrationMarker) ? "none" : "unknown")}\n` +
      `FchBaja marker: ${point.deregistrationMarker}\nEmission code: ${point.emissionCode ?? "unknown"}\n${observationDetails}`;
    return classification === "available_cae" ? { exitCode: 0, stdout: `Production connectivity: configured point of sale available for CAE.\n${details}`, stderr: "" } :
      { exitCode: 5, stdout: "", stderr: `Production connectivity: configured point of sale ${classification}.\n${details}` };
  } catch (error) {
    return { exitCode: error instanceof DiagnosticError ? error.exitCode : 4, stdout: "", stderr: `${error instanceof DiagnosticError ? error.message : "Diagnostic failed."}\n` };
  }
}
