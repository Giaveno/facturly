import { expect, it } from "vitest";
import { resolveArcaEnvironment } from "./environment";

it("preserves the absent application environment default", () => {
  expect(resolveArcaEnvironment({})).toBe("homologacion");
});

it.each(["homologacion", "production"])("accepts the exact environment %s", value => {
  expect(resolveArcaEnvironment({ ARCA_ENV: value })).toBe(value);
});

it.each(["invalid", "", "production ", "PRODUCTION", "produccion"])("rejects invalid environment %j without fallback", value => {
  expect(() => resolveArcaEnvironment({ ARCA_ENV: value })).toThrow("ARCA_ENV debe ser homologacion o production.");
});
