import { renderToStaticMarkup } from "react-dom/server";
import type { MouseEventHandler, ReactElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BatchZipDownload } from "./batch-zip-download";

const hooks = vi.hoisted(() => ({
  active: { current: false },
  status: "idle",
}));
vi.mock("react", async importOriginal => ({
  ...await importOriginal<typeof import("react")>(),
  useRef: () => hooks.active,
  useState: () => [hooks.status, (value: string) => { hooks.status = value; }],
}));

const zip = new Blob(["PK synthetic ZIP"], { type: "application/zip" });
const filename = "Empresa-Agil-Lote-Abril-2026-04-01.zip";
const id = "batch & 1";
const fetchZip = vi.fn<typeof fetch>();
const anchor = { href: "", download: "", click: vi.fn(), remove: vi.fn() };
const append = vi.fn();
const createObjectURL = vi.spyOn(URL, "createObjectURL");
const revokeObjectURL = vi.spyOn(URL, "revokeObjectURL");

type DownloadControl = ReactElement<{ children: [ReactElement<{
  disabled: boolean;
  onClick: MouseEventHandler<HTMLButtonElement>;
}>] }>;

function render() {
  return BatchZipDownload({ batchId: id }) as DownloadControl;
}

function click(control: DownloadControl, detail = 1) {
  return control.props.children[0].props.onClick({ detail } as Parameters<MouseEventHandler<HTMLButtonElement>>[0]);
}

function response() {
  return new Response(zip, {
    headers: { "content-type": "application/zip", "content-disposition": 'attachment; filename="' + filename + '"' },
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers();
  vi.stubEnv("EMISSIONS_ENABLED", "false");
  vi.stubGlobal("fetch", fetchZip);
  vi.stubGlobal("document", { createElement: vi.fn(() => anchor), body: { append } });
  createObjectURL.mockReturnValue("blob:fixture");
  revokeObjectURL.mockImplementation(() => {});
  hooks.status = "idle";
  hooks.active.current = false;
});

afterEach(() => {
  vi.runOnlyPendingTimers();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("batch ZIP download control", () => {
  it("shows live progress and ignores a second click before React updates", async () => {
    const pending = Promise.withResolvers<Response>();
    fetchZip.mockReturnValueOnce(pending.promise);
    const control = render();
    expect(renderToStaticMarkup(control)).toContain("Descargar facturas ZIP");

    const download = click(control);
    await click(control);
    expect(fetchZip).toHaveBeenCalledExactlyOnceWith("/api/batches/batch%20%26%201/pdf-zip");
    expect(render().props.children[0].props.disabled).toBe(true);
    expect(renderToStaticMarkup(render())).toMatch(/role="status"[^>]*>Generando ZIP…/);
    expect(anchor.click).not.toHaveBeenCalled();

    pending.resolve(response());
    await download;
    await click(render(), 2);
    expect(fetchZip).toHaveBeenCalledTimes(1);

    expect(createObjectURL).toHaveBeenCalledExactlyOnceWith(expect.any(Blob));
    expect(anchor.download).toBe(filename);
    expect(anchor.href).toBe("blob:fixture");
    expect(append).toHaveBeenCalledExactlyOnceWith(anchor);
    expect(anchor.click).toHaveBeenCalledTimes(1);
    expect(anchor.remove).toHaveBeenCalledTimes(1);
    expect(render().props.children[0].props.disabled).toBe(false);
    expect(renderToStaticMarkup(render())).not.toContain("Generando ZIP…");
    vi.runOnlyPendingTimers();
    expect(revokeObjectURL).toHaveBeenCalledExactlyOnceWith("blob:fixture");
  });

  it("uses the UTF-8 filename supplied by the endpoint", async () => {
    const name = "Empresa-Ágil-Lóte-2026-04-01.zip";
    const download = response();
    download.headers.set("content-disposition", 'attachment; filename="' + filename + '"; filename*=UTF-8\'\'' + encodeURIComponent(name));
    fetchZip.mockResolvedValueOnce(download);
    await click(render());
    expect(anchor.download).toBe(name);
  });

  it.each(["bad response", "network failure", "unexpected content"])("shows a clear error and allows retry after %s", async failure => {
    if (failure === "network failure") fetchZip.mockRejectedValueOnce(new Error("Synthetic failure"));
    else if (failure === "bad response") fetchZip.mockResolvedValueOnce(new Response(null, { status: 500 }));
    else fetchZip.mockResolvedValueOnce(new Response("<html>Login</html>"));
    await click(render());

    expect(renderToStaticMarkup(render())).toMatch(/role="alert"[^>]*>No se pudo descargar el ZIP\. Volvé a intentarlo\./);
    expect(anchor.click).not.toHaveBeenCalled();
    expect(render().props.children[0].props.disabled).toBe(false);

    fetchZip.mockResolvedValueOnce(response());
    await click(render());

    expect(anchor.click).toHaveBeenCalledTimes(1);
    expect(renderToStaticMarkup(render())).not.toContain('role="alert"');
  });
});