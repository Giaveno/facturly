import { expect, it } from "vitest";
import { previewPage, issueText } from "./preview-page";

it.each([500, 1000])("limits preview and jumps to issues across %i rows", size => {
  const rows = Array.from({length:size}, (_, index) => ({row:index + 3}));
  const result = previewPage(rows, 0, size + 2);
  expect(result.items).toHaveLength(50);
  expect(result.items.at(-1)?.row).toBe(size + 2);
  expect(previewPage(rows.slice(0,1), result.page).page).toBe(0);
});

it("keeps plain text observations traceable to their cells", () => {
  expect(issueText([{row:77, header:"CUIT", message:"Inválido"}])).toBe("Fila 77 · CUIT: Inválido");
});
