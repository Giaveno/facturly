import { expect, it } from "vitest";
import { arcaTimeouts, HOMOLOGACION_QUERY_MS, HOMOLOGACION_UI_MS } from "./timeouts";

it("allows production acquisition overhead without changing its HTTP budget", () => {
  expect(arcaTimeouts("production")).toEqual({ callMs: 20000, acquisitionMs: 30000 });
});

it("preserves homologacion budgets and sequential TA + WSFE query/UI headroom", () => {
  expect(arcaTimeouts("homologacion")).toEqual({ callMs: 25000, acquisitionMs: 30000 });
  expect(HOMOLOGACION_QUERY_MS).toBe(65000);
  expect(HOMOLOGACION_QUERY_MS).toBeGreaterThan(30000 + 25000);
  expect(HOMOLOGACION_UI_MS).toBe(70000);
  expect(HOMOLOGACION_UI_MS).toBeGreaterThan(HOMOLOGACION_QUERY_MS);
});

it.each([undefined, "", "PRODUCTION", "homologacion.example"])("preserves the fallback HTTP budget for %s", environment => {
  expect(arcaTimeouts(environment)).toEqual({ callMs: 20000, acquisitionMs: 30000 });
});
