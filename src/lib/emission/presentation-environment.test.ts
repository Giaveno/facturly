import { describe, expect, it } from "vitest";
import { resolveExplicitArcaEnvironment } from "./presentation-environment";

describe("explicit fiscal environment for issuance presentation", () => {
  it.each([undefined, "", " ", "unknown", "produccion"])("does not infer homologation for %s", value => {
    expect(resolveExplicitArcaEnvironment({ ARCA_ENV: value })).toBeUndefined();
  });
  it.each(["homologacion", "production"])("preserves the explicitly configured environment %s", value => {
    expect(resolveExplicitArcaEnvironment({ ARCA_ENV: value })).toBe(value);
  });
});
