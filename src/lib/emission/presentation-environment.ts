import type { ArcaEnvironment } from "@/adapters/arca/constants";

export function isExplicitArcaEnvironment(value: unknown): value is ArcaEnvironment {
  return value === "homologacion" || value === "production";
}

export function resolveExplicitArcaEnvironment(env: Record<string, string | undefined>): ArcaEnvironment | undefined {
  return isExplicitArcaEnvironment(env.ARCA_ENV) ? env.ARCA_ENV : undefined;
}
