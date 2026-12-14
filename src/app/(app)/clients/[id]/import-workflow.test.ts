import { expect, it } from "vitest";
import { initialImportState, importTransition, responseError, type ImportPreview } from "./import-workflow";
const preview: ImportPreview = { fileHash: "a".repeat(64), counts: { new: 8, matched: 1, conflict: 0 }, rows: [], monthTotals: [] };
it("only explicit preview enables confirmation and edits invalidate it", () => {
  expect(initialImportState.preview).toBeNull();
  const loading = importTransition(initialImportState, { type: "start", phase: "preview" });
  expect(loading.busy).toBe("preview"); expect(loading.preview).toBeNull();
  const ready = importTransition(loading, { type: "preview", preview });
  expect(ready.preview).toEqual(preview); expect(ready.busy).toBeNull();
  for (const field of ["file", "from", "to", "coverageDeclared"]) {
    const changed = importTransition(ready, { type: "change", field });
    expect(changed.preview).toBeNull(); expect(changed.message).toBeNull(); expect(changed.busy).toBeNull();
  }
});
it("failure discards preview and successful receipt cannot be silently resubmitted", () => {
  const ready = importTransition(initialImportState, { type: "preview", preview });
  expect(importTransition(ready, { type: "error", message: "Hay un conflicto." })).toEqual({ preview: null, busy: null, message: "Hay un conflicto." });
  const saved = importTransition(ready, { type: "confirmed", message: "Importación guardada." });
  expect(saved.preview).toBeNull(); expect(saved.busy).toBeNull(); expect(saved.message).toBe("Importación guardada.");
  expect(responseError({ code: "ISSUER_MISMATCH" })).toBe("No se pudo completar la operación (ISSUER_MISMATCH). Revisá los datos y volvé a previsualizar.");
  expect(responseError(null)).toBe("No se pudo completar la operación. Revisá tu sesión y volvé a intentar.");
  expect(responseError({ code: "ISSUER_MISMATCH" })).not.toContain("Martin");
  expect(responseError(null)).not.toContain("Martin");
});
