import type { ArcaEnvironment } from "@/adapters/arca/constants";

const gatewayEnvironments = new WeakMap<object, ArcaEnvironment>();

export function registerGatewayEnvironment(gateway: object, environment: ArcaEnvironment): void {
  gatewayEnvironments.set(gateway, environment);
}

export function assertGatewayEnvironment(gateway: object, environment: ArcaEnvironment, requireRegistered = false): void {
  const configured = gatewayEnvironments.get(gateway);
  if ((requireRegistered || configured !== undefined) && configured !== environment) throw new Error("El ambiente ARCA de la dependencia no coincide con ARCA_ENV.");
}

export function resolveEmissionEnvironment(env: Record<string, string | undefined>, dependency?: "production" | "produccion" | "homologacion"): ArcaEnvironment {
  const environment = resolveArcaEnvironment(env);
  const normalized = dependency === "produccion" ? "production" : dependency;
  if (normalized !== undefined && normalized !== environment) throw new Error("El ambiente ARCA de la dependencia no coincide con ARCA_ENV.");
  return environment;
}

export function resolveArcaEnvironment(env: Record<string, string | undefined>): ArcaEnvironment {
  if (env.ARCA_ENV === undefined) return "homologacion";
  if (env.ARCA_ENV === "homologacion" || env.ARCA_ENV === "production") return env.ARCA_ENV;
  throw new Error("ARCA_ENV debe ser homologacion o production.");
}
