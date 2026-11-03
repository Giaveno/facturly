import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { AppSelect } from "./app-select";

const options = [{ value: "ri", label: "Responsable Inscripto" }, { value: "exento", label: "Exento" }];

describe("AppSelect public presentation", () => {
  it("renders an accessible custom trigger and one named native form control", () => {
    const html = renderToStaticMarkup(createElement(AppSelect, { options, name: "condicionIva", id: "tax", defaultValue: "ri", "aria-label": "Condición IVA" }));
    expect(html).toContain('role="combobox"');
    expect(html).toContain('id="tax"');
    expect(html).toContain('aria-label="Condición IVA"');
    expect(html).toContain("Responsable Inscripto");
    expect(html.match(/name="condicionIva"/g)).toHaveLength(1);
    expect(html).toContain('aria-hidden="true"');
  });

  it("preserves the first uncontrolled default and disabled required semantics", () => {
    const html = renderToStaticMarkup(createElement(AppSelect, { options, name: "tax", required: true, disabled: true }));
    expect(html).toContain("Responsable Inscripto");
    expect(html).toContain('aria-required="true"');
    expect(html).toContain('disabled=""');
    expect(html).toContain('required=""');
  });

  it("displays a real empty option distinctly from a required placeholder", () => {
    const html = renderToStaticMarkup(createElement(AppSelect, { options: [{ value: "", label: "Todos los lotes" }, ...options], value: "" }));
    expect(html).toContain("Todos los lotes");
    const required = renderToStaticMarkup(createElement(AppSelect, { options, value: "", required: true, placeholder: "Seleccioná una empresa" }));
    expect(required).toContain("Seleccioná una empresa");
    expect(required).toContain('aria-required="true"');
  });
});
