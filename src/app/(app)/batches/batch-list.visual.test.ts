import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const css = readFileSync(new URL("./batch-list.module.css", import.meta.url), "utf8");
const page = readFileSync(new URL("./page.tsx", import.meta.url), "utf8");

describe("source-derived batch geometry (not pixel proof)", () => {
  it("matches the original header copy", () => {
    expect(page).toContain("Cada grupo de trabajo, con su empresa y su avance.");
  });
  it("retains the responsive three/two/one card grid", () => {
    expect(css).toMatch(/\.grid\s*\{[^}]*grid-template-columns: repeat\(3, minmax\(0, 1fr\)\);[^}]*gap: 19px;/);
    expect(css).toMatch(/@media \(max-width: 1250px\)[\s\S]*?\.grid\s*\{[^}]*repeat\(2, minmax\(0, 1fr\)\)/);
    expect(css).toMatch(/@media \(max-width: 760px\)[\s\S]*?\.grid\s*\{[^}]*grid-template-columns: minmax\(0, 1fr\)/);
  });
  it("matches source card, progress, footer and final theme tokens", () => {
    for (const token of ["padding: 21px", "border-radius: 11px", "width: 37px", "height: 37px", "border-radius: 9px", "font-size: 15px", "font-size: 10px", "line-height: 1.7", "height: 5px", "margin: 20px 0 9px", "font-size: 9px", "padding-top: 13px", "gap: 8px", "#ece6f2", "#edf7ff", "#8ba8c5", "#f0edf5", "#e30b21", "#b6e0f6", "#eaf6fd", "#5083a0", "#f2eff5", "#938499", "#e3d8ed", "#a184b7", "#e7f3ff", "#cfe2f4", "#6287ad"]) expect(css).toContain(token);
  });
});
