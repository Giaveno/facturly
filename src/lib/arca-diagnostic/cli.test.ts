import { describe, expect, it, vi } from "vitest";
import { runCli, HELP } from "./cli";
import { execFile } from "node:child_process";
import { tmpdir } from "node:os";
import { DiagnosticError, type DiagnosticReport } from "./production-connectivity";

export const validArgs = ["--environment", "production", "--certificate", "synthetic-cert", "--private-key", "synthetic-key", "--represented-cuit", "20123456786", "--point-of-sale", "2"];

describe("production diagnostic CLI", () => {
  it.each([
    [], validArgs.slice(0, -1), [...validArgs, "--unknown", "x"], [...validArgs, "--environment", "production"],
    validArgs.map(v => v === "production" ? "homologacion" : v),
    validArgs.map(v => v === "20123456786" ? "20123456780" : v),
    validArgs.map(v => v === "synthetic-cert" ? " " : v),
    ...["0", "100000", "2.5", "-2"].map(p => validArgs.map(v => v === "2" ? p : v)),
    [...validArgs, "--help"],
  ])("rejects invalid input before any runtime access: %j", async (...args) => {
    const execute = vi.fn();
    expect(await runCli(args, execute)).toEqual({ exitCode: 2, stdout: "", stderr: "Invalid arguments. Use --help.\n" });
    expect(execute).not.toHaveBeenCalled();
  });
  it("help never initializes runtime", async () => {
    const execute = vi.fn();
    expect(await runCli(["--help"], execute)).toEqual({ exitCode: 0, stdout: HELP, stderr: "" });
    expect(execute).not.toHaveBeenCalled();
    expect(HELP).toContain("EmisionTipo value: ASCII-safe JSON string only at UTF-16 length 0-32, otherwise omitted.\n");
  });
  it.each([
    [2, "DATABASE_URL is required."],
    [3, "Local certificate validation failed."],
    [3, "Authentication or representation failed."],
    [4, "Production connectivity failed at wsaa."],
    [4, "Production connectivity failed at wsfe."],
  ] as const)("maps safe failure %s %s", async (exitCode, message) => {
    expect(await runCli(validArgs, async () => { throw new DiagnosticError(exitCode, message); })).toEqual({ exitCode, stdout: "", stderr: `${message}\n` });
  });
  it.each([
    [["--help"], 0, HELP, ""],
    [[], 2, "", "Invalid arguments. Use --help.\n"],
    [validArgs, 2, "", "DATABASE_URL is required.\n"],
  ] as const)("entrypoint safe preparation paths have exact streams", async (args, exitCode, stdout, stderr) => {
    const tempRoot = tmpdir();
    // Keep DATABASE_URL absent while preserving the runner's temporary directory boundary.
    const env: NodeJS.ProcessEnv = { NODE_ENV: "test", TEMP: tempRoot, TMP: tempRoot, TMPDIR: tempRoot, TSX_DISABLE_CACHE: "1" };
    const result = await new Promise<{ code: number; stdout: string; stderr: string }>(resolve => {
      execFile(process.execPath, ["--import", "tsx", "scripts/production-connectivity-diagnostic.ts", ...args], { env, timeout: 10000, encoding: "utf8" }, (error, out, err) => {
        resolve({ code: error && typeof error.code === "number" ? error.code : error ? -1 : 0, stdout: out, stderr: err });
      });
    });
    expect(result).toEqual({ code: exitCode, stdout, stderr });
  });
  it("suppresses unexpected errors", async () => {
    expect(await runCli(validArgs, async () => { throw new Error("SECRET_SENTINEL"); })).toEqual({ exitCode: 4, stdout: "", stderr: "Diagnostic failed.\n" });
  });
  it.each< { report: { classification: DiagnosticReport["classification"]; point: Omit<NonNullable<DiagnosticReport["point"]>, "emissionObservation"> | null }; exitCode: number; stdout: string; stderr: string }>([
    { report: { classification: "available_cae", point: { emissionType: "CAE", emissionCode: "CAE", blocked: false, deregisteredOn: null, deregistrationMarker: "absent" } }, exitCode: 0,
      stdout: "Production connectivity: configured point of sale available for CAE.\nEmission type: CAE\nBlocked: no\nDeregistration date: none\nFchBaja marker: absent\nEmission code: CAE\n", stderr: "" },
    { report: { classification: "not_returned", point: null }, exitCode: 5, stdout: "",
      stderr: "Production connectivity: configured point of sale not_returned.\nPoint details: unavailable\n" },
    { report: { classification: "not_available_cae", point: { emissionType: "CAEA", emissionCode: "CAEA", blocked: true, deregisteredOn: "2025-01-01", deregistrationMarker: "date" } }, exitCode: 5, stdout: "",
      stderr: "Production connectivity: configured point of sale not_available_cae.\nEmission type: CAEA\nBlocked: yes\nDeregistration date: 2025-01-01\nFchBaja marker: date\nEmission code: CAEA\n" },
    { report: { classification: "not_available_cae", point: { emissionType: "unknown", emissionCode: null, blocked: null, deregisteredOn: null, deregistrationMarker: "unknown" } }, exitCode: 5, stdout: "",
      stderr: "Production connectivity: configured point of sale not_available_cae.\nEmission type: unknown\nBlocked: unknown\nDeregistration date: unknown\nFchBaja marker: unknown\nEmission code: unknown\n" },
    { report: { classification: "not_available_cae", point: { emissionType: "unknown", emissionCode: "CAEM", blocked: false, deregisteredOn: null, deregistrationMarker: "NULL" } }, exitCode: 5, stdout: "",
      stderr: "Production connectivity: configured point of sale not_available_cae.\nEmission type: unknown\nBlocked: no\nDeregistration date: unknown\nFchBaja marker: NULL\nEmission code: CAEM\n" },
    { report: { classification: "not_available_cae", point: { emissionType: "CAE", emissionCode: "CAE", blocked: false, deregisteredOn: null, deregistrationMarker: "NULL" } }, exitCode: 5, stdout: "",
      stderr: "Production connectivity: configured point of sale not_available_cae.\nEmission type: CAE\nBlocked: no\nDeregistration date: unknown\nFchBaja marker: NULL\nEmission code: CAE\n" },
  ])("reports exact sanitized streams: $report.classification", async ({ report, exitCode, stdout, stderr }) => {
    const code = report.point?.emissionCode;
    const emissionObservation = code ? { present: true, type: "string", length: code.length, escapedValue: JSON.stringify(code) } satisfies NonNullable<DiagnosticReport["point"]>["emissionObservation"] : { present: false, type: "missing" } satisfies NonNullable<DiagnosticReport["point"]>["emissionObservation"];
    const details = report.point ? `EmisionTipo present: ${code ? "yes" : "no"}\nEmisionTipo type: ${code ? "string" : "missing"}\nEmisionTipo length: ${code ? code.length : "omitted"}\nEmisionTipo value: ${code ? JSON.stringify(code) : "omitted"}\n` : "";
    const observedReport: DiagnosticReport = { ...report, point: report.point ? { ...report.point, emissionObservation } : null };
    expect(await runCli(validArgs, async () => observedReport)).toEqual({ exitCode, stdout: stdout ? stdout + details : "", stderr: stderr ? stderr + details : "" });
  });
});
