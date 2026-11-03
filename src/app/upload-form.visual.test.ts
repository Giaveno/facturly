import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import UploadForm from "./upload-form";

const client = { id: "company-1", razonSocial: "Empresa real", cuit: "30710145764" };

describe("upload page hierarchy", () => {
  it("groups the upload into three named, ordered sections", () => {
    const html = renderToStaticMarkup(createElement(UploadForm, { clients: [client] }));
    expect(html).toMatch(/<section[^>]*aria-labelledby="upload-company"/);
    expect(html).toMatch(/<h2 id="upload-company">.*Empresa<\/h2>/);
    expect(html).toMatch(/<section[^>]*aria-labelledby="upload-batch"/);
    expect(html).toMatch(/<h2 id="upload-batch">.*Lote<\/h2>/);
    expect(html).toMatch(/<section[^>]*aria-labelledby="upload-files"/);
    expect(html).toMatch(/<h2 id="upload-files">.*Archivos<\/h2>/);
    expect(html.indexOf('id="upload-company"')).toBeLessThan(html.indexOf('id="upload-batch"'));
    expect(html.indexOf('id="upload-batch"')).toBeLessThan(html.indexOf('id="upload-files"'));
  });

  it("keeps supporting guidance named and privacy collapsed", () => {
    const html = renderToStaticMarkup(createElement(UploadForm, { clients: [client] }));
    expect(html).toMatch(/<aside[^>]*aria-labelledby="upload-help"/);
    expect(html).toContain('id="upload-help"');
    expect(html).toMatch(/<details[^>]*><summary>Privacidad y procesamiento de imágenes<\/summary>/);
    expect(html).toContain('aria-label="Fotos de comprobantes"');
    expect(html).toMatch(/<button(?=[^>]*type="submit")(?=[^>]*disabled)[^>]*>/);
  });
});
