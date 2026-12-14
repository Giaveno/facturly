import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { ModuleKind, transpileModule } from "typescript";
import { createElement, type ComponentProps, type Dispatch, type SetStateAction } from "react";
import type { CompanyNavigationState } from "@/lib/company-context";
import { createCompanyNavigation, transitionCompanyNavigation } from "@/lib/company-context";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
const location = vi.hoisted(() => ({ pathname: "/", search: "" }));
const effects = vi.hoisted(() => ({ callbacks: new Array<() => void | (() => void)>(), updates: new Array<unknown>() }));
const seed = vi.hoisted((): { navigation: CompanyNavigationState | null } => ({ navigation: null }));
vi.mock("@/lib/company-context", async importOriginal => {
  const actual = await importOriginal<typeof import("@/lib/company-context")>();
  return { ...actual, createCompanyNavigation: (url: string) => seed.navigation ?? actual.createCompanyNavigation(url) };
});
const dialog = vi.hoisted((): { onOpenChange: ((open: boolean) => void) | undefined; content: ComponentProps<typeof import("@/components/ui/alert-dialog").AlertDialogContent> | null } => ({ onOpenChange: undefined, content: null }));
vi.mock("@/components/ui/alert-dialog", async importOriginal => {
  const actual = await importOriginal<typeof import("@/components/ui/alert-dialog")>();
  const react = await import("react");
  return { ...actual, AlertDialog: (props: Parameters<typeof actual.AlertDialog>[0]) => {
    dialog.onOpenChange = props.onOpenChange;
    return react.createElement(actual.AlertDialog, props);
  }, AlertDialogContent: (props: Parameters<typeof actual.AlertDialogContent>[0]) => {
    dialog.content = props;
    return react.createElement(actual.AlertDialogContent, props);
  } };
});
const router = vi.hoisted(() => ({ push: vi.fn(), replace: vi.fn() }));
vi.mock("react", async importOriginal => {
  const react = await importOriginal<typeof import("react")>();
  return {
    ...react,
    useEffect: (callback: () => void | (() => void)) => { effects.callbacks.push(callback); },
    useState: <T,>(initial: T | (() => T)): [T, Dispatch<SetStateAction<T>>] => {
      const [value, setValue] = react.useState(initial);
      return [value, next => { effects.updates.push(next); setValue(next); }];
    },
  };
});
vi.mock("next/navigation", () => ({ usePathname: () => location.pathname, useSearchParams: () => new URLSearchParams(location.search), useRouter: () => router }));
import { CompanyContextControl, CompanyContextProvider, useCompanyGuard } from "./company-context";
import UploadForm from "../upload-form";
import ImportForm from "./invoice-import/import-form";
const a = { id: "11111111-1111-4111-8111-111111111111", razonSocial: "Empresa A", cuit: "20123456786" };
const b = { id: "22222222-2222-4222-8222-222222222222", razonSocial: "Empresa B", cuit: "20123456786" };
beforeEach(() => { location.pathname = "/"; location.search = ""; effects.callbacks = []; effects.updates = []; seed.navigation = null; vi.clearAllMocks(); });
afterEach(() => { vi.unstubAllGlobals(); });
function render(form: ReturnType<typeof createElement>) {
  return renderToStaticMarkup(createElement(CompanyContextProvider, null, createElement(CompanyContextControl), form));
}
it("does not invent a default or use an unvalidated URL issuer while the authenticated list is loading", () => {
  for (const search of ["", `clientId=${b.id}`]) {
    location.search = search;
    const upload = render(createElement(UploadForm, { clients: [a] }));
    expect(upload).toContain('href="/invoice-import"');
    location.pathname = "/invoice-import";
    const excel = render(createElement(ImportForm, { clients: [a, b] }));
    expect(excel).not.toContain("/api/invoice-import/template?clientId=");
    location.pathname = "/";
  }
});
it.each(["clientId=", "clientId=unknown", `clientId=${a.id}&clientId=${a.id}`, `clientId=${b.id}`])("does not invent a sole issuer for rejected context %s", search => {
  location.search = search;
  const upload = render(createElement(UploadForm, { clients: [a] }));
  expect(upload).toContain('href="/invoice-import"');
  expect(upload).toContain("Seleccioná una empresa");
  location.pathname = "/invoice-import";
  const excel = render(createElement(ImportForm, { clients: [a] }));
  expect(excel).not.toContain("/api/invoice-import/template?clientId=");
});
it("keeps the navigation list loading explicit without inventing an issuer", () => {
  const html = render(createElement(UploadForm, { clients: [] }));
  expect(html).toContain("Cargando empresas…");
  expect(html).toContain("No es un filtro global");
  expect(html).toContain("Primero necesitás registrar una empresa emisora");
});
class ConfirmationContent extends EventTarget {
  cancel = { disabled: true, focus: vi.fn() };
  focus = vi.fn();
  querySelector = vi.fn((selector: string) => selector === '[data-slot="alert-dialog-cancel"]' ? this.cancel : null);
}
it("focuses the confirmation content instead of a disabled Cancel without navigating or changing pending work", () => {
  render(createElement("main"));
  const content = new ConfirmationContent();
  vi.stubGlobal("HTMLElement", ConfirmationContent);
  const event = new Event("focusScope.autoFocusOnMount", { cancelable: true });
  content.dispatchEvent(event);
  const before = effects.updates.slice();
  dialog.content?.onOpenAutoFocus?.(event);
  expect(event.defaultPrevented).toBe(true);
  expect(content.focus).toHaveBeenCalledExactlyOnceWith();
  expect(content.cancel.focus).not.toHaveBeenCalled();
  expect(content.cancel.disabled).toBe(true);
  expect(dialog.content?.tabIndex).toBe(-1);
  expect(effects.updates).toEqual(before);
  expect(router.push).not.toHaveBeenCalled();
  expect(router.replace).not.toHaveBeenCalled();
});
it("leaves enabled Cancel initial focus to AlertDialog for ordinary confirmation consumers", () => {
  render(createElement("main"));
  const content = new ConfirmationContent();
  content.cancel.disabled = false;
  vi.stubGlobal("HTMLElement", ConfirmationContent);
  const event = new Event("focusScope.autoFocusOnMount", { cancelable: true });
  content.dispatchEvent(event);
  const before = effects.updates.slice();
  dialog.content?.onOpenAutoFocus?.(event);
  expect(event.defaultPrevented).toBe(false);
  expect(content.focus).not.toHaveBeenCalled();
  expect(content.cancel.focus).not.toHaveBeenCalled();
  expect(content.cancel.disabled).toBe(false);
  expect(effects.updates).toEqual(before);
  expect(router.push).not.toHaveBeenCalled();
  expect(router.replace).not.toHaveBeenCalled();
});
class HistoryEvents {
  private listeners: { type: string; listener: EventListenerOrEventListenerObject; capture: boolean }[] = [];
  addEventListener(type: string, listener: EventListenerOrEventListenerObject, options?: boolean | AddEventListenerOptions) {
    this.listeners.push({ type, listener, capture: typeof options === "boolean" ? options : options?.capture ?? false });
  }
  removeEventListener(type: string, listener: EventListenerOrEventListenerObject) {
    this.listeners = this.listeners.filter(entry => entry.type !== type || entry.listener !== listener);
  }
  dispatchEvent(event: Event) {
    let stopped = false;
    Object.defineProperty(event, "stopImmediatePropagation", { value: () => { stopped = true; } });
    for (const capture of [true, false]) {
      for (const entry of this.listeners.filter(entry => entry.type === event.type && entry.capture === capture)) {
        if (stopped) return !event.defaultPrevented;
        if (typeof entry.listener === "function") entry.listener(event);
        else entry.listener.handleEvent(event);
      }
    }
    return !event.defaultPrevented;
  }
}
function fixtureRouter(windowTarget: HistoryEvents, browserLocation: { pathname: string; search: string }, history: { pushState: (state: object, unused: string, href: string) => void; replaceState: (state: object, unused: string, href: string) => void }) {
  const source = readFileSync("scripts/verify-company-context.mjs", "utf8").match(/const routerModule = `([\s\S]*?)`;/)?.[1];
  if (!source) throw new Error("Missing actual fixture router module");
  const routerSource: unknown = runInNewContext("`" + source + "`", { traceDirtyBack: false });
  if (typeof routerSource !== "string") throw new Error("Invalid actual fixture router module");
  const api: { usePathname?: () => string; useSearchParams?: () => URLSearchParams; navigate?: (href: string, replace?: boolean) => void } = {};
  const notifications = vi.fn();
  runInNewContext(transpileModule(routerSource, { compilerOptions: { module: ModuleKind.CommonJS } }).outputText, {
    exports: api, window: windowTarget, location: browserLocation, history, URL, URLSearchParams, Event,
    require: () => ({ useSyncExternalStore: (subscribe: (listener: () => void) => () => void, snapshot: () => string) => { subscribe(notifications); return snapshot(); } }),
  });
  api.usePathname?.();
  api.useSearchParams?.();
  return { api, notifications };
}
function mountPublicGuard(blocked = false, sourceId = a.id, withFixtureRouter = false) {
  const temporary = { files: ["synthetic.png"], preview: "edited preview", batch: "synthetic-batch", company: sourceId, cells: ["edited cell"] };
  const clear = vi.fn(() => { temporary.files = []; temporary.preview = ""; temporary.batch = ""; temporary.cells = []; });
  function Form() { useCompanyGuard({ dirty: true, blocked, clear }); return createElement("form"); }
  const focus = vi.fn();
  class Anchor extends EventTarget {
    focus = focus;
    href = "http://fixture.test/invoice-import?clientId=" + a.id;
    target = "";
    download = false;
    closest(selector?: string) { return selector === "dialog" ? null : this; }
    hasAttribute() { return this.download; }
  }
  const documentTarget = new EventTarget();
  const windowTarget = new HistoryEvents();
  location.search = `clientId=${sourceId}`;
  const browserLocation = { origin: "http://fixture.test", href: `http://fixture.test/?clientId=${sourceId}`, pathname: "/", search: `?clientId=${sourceId}` };
  function moveTo(href: string) {
    const next = new URL(href, browserLocation.origin);
    browserLocation.href = next.href;
    browserLocation.pathname = next.pathname;
    browserLocation.search = next.search;
  }
  const entries = seed.navigation?.entries.slice() ?? [browserLocation.pathname + browserLocation.search];
  let historyIndex = seed.navigation?.index ?? 0;
  const queuedTraversals: number[] = [];
  function traverse(delta: number) {
    const href = entries[historyIndex + delta];
    if (!href) throw new Error("History model traversal out of bounds");
    historyIndex += delta;
    moveTo(href);
    windowTarget.dispatchEvent(new Event("popstate"));
  }
  const history = { go: vi.fn((delta: number) => { queuedTraversals.push(delta); }), pushState: vi.fn((_state: object, _unused: string, href: string) => moveTo(href)), replaceState: vi.fn((_state: object, _unused: string, href: string) => moveTo(href)), state: { entry: "source opaque state" } };
  const fixture = withFixtureRouter ? fixtureRouter(windowTarget, browserLocation, history) : null;
  vi.stubGlobal("Element", Anchor);
  vi.stubGlobal("HTMLAnchorElement", Anchor);
  vi.stubGlobal("HTMLElement", Anchor);
  vi.stubGlobal("document", Object.assign(documentTarget, { activeElement: null }));
  vi.stubGlobal("window", Object.assign(windowTarget, { location: browserLocation, history }));
  vi.stubGlobal("fetch", vi.fn(() => new Promise(() => {})));
  render(createElement(Form));
  const cleanups = effects.callbacks.map(effect => effect());
  const unmount = vi.fn(() => { temporary.files = []; temporary.preview = "unmounted"; });
  documentTarget.addEventListener("click", event => { if (!event.defaultPrevented) unmount(); });
  windowTarget.addEventListener("popstate", () => { if (!fixture || fixture.api.usePathname?.() !== "/") unmount(); });
  function click(options: { ctrlKey?: boolean; metaKey?: boolean; shiftKey?: boolean; altKey?: boolean; button?: number; href?: string; target?: string; download?: boolean } = {}) {
    const anchor = new Anchor();
    if (options.href) anchor.href = options.href;
    anchor.target = options.target ?? "";
    anchor.download = options.download ?? false;
    const event = new Event("click", { cancelable: true });
    Object.defineProperties(event, { target: { value: anchor }, button: { value: options.button ?? 0 }, ctrlKey: { value: options.ctrlKey }, metaKey: { value: options.metaKey }, shiftKey: { value: options.shiftKey }, altKey: { value: options.altKey } });
    documentTarget.dispatchEvent(event);
    return event;
  }
  return {
    temporary, clear, click, history, unmount, browserLocation, windowTarget, fixture, focus,
    back: () => traverse(-1),
    historyIndex: () => historyIndex,
    flushRestoration: () => { const delta = queuedTraversals.shift(); if (delta === undefined) throw new Error("No restoration traversal queued"); traverse(delta); },
    cleanup: () => cleanups.forEach(cleanup => cleanup?.()),
  };
}
it("preserves close-autofocus restoration to the public navigation trigger without discarding source work", () => {
  const mounted = mountPublicGuard();
  const before = structuredClone(mounted.temporary);
  expect(mounted.click().defaultPrevented).toBe(true);
  const decisions = effects.updates.slice();
  const event = new Event("focusScope.autoFocusOnUnmount", { cancelable: true });
  dialog.content?.onCloseAutoFocus?.(event);
  expect(event.defaultPrevented).toBe(true);
  expect(mounted.focus).toHaveBeenCalledExactlyOnceWith();
  expect(mounted.temporary).toEqual(before);
  expect(effects.updates).toEqual(decisions);
  expect(mounted.clear).not.toHaveBeenCalled();
  expect(router.push).not.toHaveBeenCalled();
  expect(router.replace).not.toHaveBeenCalled();
  mounted.cleanup();
});
it.each([false, true])("intercepts public same-company cross-screen links before a dirty/busy form can unmount (busy=%s)", blocked => {
  const mounted = mountPublicGuard(blocked);
  const before = structuredClone(mounted.temporary);
  expect(mounted.click().defaultPrevented).toBe(true);
  expect(mounted.unmount).not.toHaveBeenCalled();
  expect(router.push).not.toHaveBeenCalled();
  expect(mounted.clear).not.toHaveBeenCalled();
  expect(mounted.temporary).toEqual(before);
  expect(fetch).toHaveBeenCalledExactlyOnceWith("/api/clients", { signal: expect.any(AbortSignal) });
  mounted.cleanup();
});
it.each([false, true])("intercepts dirty/busy back/forward before the router can unmount (busy=%s)", blocked => {
  const mounted = mountPublicGuard(blocked);
  const before = structuredClone(mounted.temporary);
  mounted.browserLocation.pathname = "/invoice-import";
  mounted.history.state = { entry: "destination opaque state" };
  mounted.windowTarget.dispatchEvent(new Event("popstate"));
  expect(mounted.unmount).not.toHaveBeenCalled();
  expect(mounted.history.replaceState).toHaveBeenCalledWith({ entry: "source opaque state" }, "", `/?clientId=${a.id}`);
  expect(mounted.clear).not.toHaveBeenCalled();
  expect(mounted.temporary).toEqual(before);
  mounted.cleanup();
});
it.each([false, true])("keeps the real fixture router committed to B through captured dirty/busy back and consumed restoration (busy=%s)", blocked => {
  const first = `/?clientId=${a.id}`;
  const second = `/?clientId=${b.id}`;
  let navigation = createCompanyNavigation(first);
  navigation = transitionCompanyNavigation(navigation, { type: "request", href: second, dirty: false, blocked: false }).state;
  seed.navigation = transitionCompanyNavigation(navigation, { type: "observe", href: second, dirty: false, changed: true }).state;
  const mounted = mountPublicGuard(blocked, b.id, true);
  const before = structuredClone(mounted.temporary);
  mounted.back();
  expect(mounted.historyIndex()).toBe(0);
  expect(mounted.history.go).toHaveBeenCalledExactlyOnceWith(1);
  expect(mounted.fixture?.notifications).not.toHaveBeenCalled();
  expect(mounted.unmount).not.toHaveBeenCalled();
  const decisions = effects.updates.filter(value => typeof value === "object" && value !== null && "acceptedUrl" in value);
  expect(decisions.at(-1)).toMatchObject({ acceptedUrl: second, pending: blocked ? null : { href: first } });
  expect(mounted.fixture?.api.useSearchParams?.().get("clientId")).toBe(b.id);
  mounted.flushRestoration();
  expect(mounted.historyIndex()).toBe(1);
  expect(mounted.browserLocation.search).toBe(`?clientId=${b.id}`);
  expect(mounted.fixture?.notifications).not.toHaveBeenCalled();
  expect(mounted.unmount).not.toHaveBeenCalled();
  expect(effects.updates.filter(value => typeof value === "object" && value !== null && "acceptedUrl" in value)).toEqual(decisions);
  expect(effects.updates.at(-1)).toBe(false);
  expect(mounted.temporary).toEqual(before);
  expect(mounted.clear).not.toHaveBeenCalled();
  mounted.cleanup();
});
it("guards a second Back after restored dirty Back and public dialog cancellation without changing source work or opaque state", () => {
  const first = `/?clientId=${a.id}`;
  const second = `/?clientId=${b.id}`;
  let navigation = createCompanyNavigation(first);
  navigation = transitionCompanyNavigation(navigation, { type: "request", href: second, dirty: false, blocked: false }).state;
  for (const href of [second, first, second]) navigation = transitionCompanyNavigation(navigation, { type: "observe", href, dirty: false, changed: true }).state;
  seed.navigation = navigation;
  const mounted = mountPublicGuard(false, b.id, true);
  const before = structuredClone(mounted.temporary);
  const opaqueState = mounted.history.state;
  for (let attempt = 0; attempt < 2; attempt++) {
    mounted.back();
    const decisions = effects.updates.filter(value => typeof value === "object" && value !== null && "acceptedUrl" in value);
    expect(decisions.at(-1)).toMatchObject({ acceptedUrl: second, currentUrl: second, pending: { href: first, traversalDelta: -1 } });
    mounted.flushRestoration();
    expect(mounted.historyIndex()).toBe(1);
    expect(mounted.browserLocation.search).toBe(`?clientId=${b.id}`);
    expect(mounted.fixture?.api.useSearchParams?.().get("clientId")).toBe(b.id);
    expect(mounted.temporary).toEqual(before);
    expect(mounted.clear).not.toHaveBeenCalled();
    expect(mounted.unmount).not.toHaveBeenCalled();
    expect(mounted.history.replaceState).not.toHaveBeenCalled();
    expect(mounted.history.state).toBe(opaqueState);
    expect(dialog.onOpenChange).toBeTypeOf("function");
    dialog.onOpenChange?.(false);
    const cancelled = effects.updates.filter(value => typeof value === "object" && value !== null && "acceptedUrl" in value);
    expect(cancelled.at(-1)).toMatchObject({ acceptedUrl: second, currentUrl: second, pending: null });
  }
  expect(mounted.history.go).toHaveBeenCalledTimes(2);
  expect(router.push).not.toHaveBeenCalled();
  expect(router.replace).not.toHaveBeenCalled();
  mounted.cleanup();
});
it("replays router observation before capture without replacing A, and publishes restoration before cancelling and repeating Back", () => {
  const first = `/?clientId=${a.id}`;
  const second = `/?clientId=${b.id}`;
  let state = createCompanyNavigation(first);
  state = transitionCompanyNavigation(state, { type: "request", href: second, dirty: false, blocked: false }).state;
  for (const href of [second, first, second]) state = transitionCompanyNavigation(state, { type: "observe", href, dirty: false, changed: true }).state;
  seed.navigation = transitionCompanyNavigation(state, { type: "observe", href: first, dirty: true, changed: true }).state;
  const mounted = mountPublicGuard(false, b.id, true);
  const before = structuredClone(mounted.temporary);
  const opaqueState = mounted.history.state;
  mounted.browserLocation.search = `?clientId=${a.id}`;
  mounted.windowTarget.dispatchEvent(new Event("fixture:navigate"));
  expect(mounted.fixture?.api.useSearchParams?.().get("clientId")).toBe(a.id);
  mounted.windowTarget.dispatchEvent(new Event("popstate"));
  expect(mounted.history.replaceState).not.toHaveBeenCalled();
  expect(mounted.history.go).toHaveBeenCalledExactlyOnceWith(1);
  mounted.flushRestoration();
  expect(mounted.historyIndex()).toBe(1);
  expect(mounted.fixture?.api.useSearchParams?.().get("clientId")).toBe(b.id);
  expect(mounted.history.state).toBe(opaqueState);
  dialog.onOpenChange?.(false);
  expect(mounted.history.go).toHaveBeenCalledTimes(1);
  const cancelled = effects.updates.filter(value => typeof value === "object" && value !== null && "acceptedUrl" in value);
  expect(cancelled.at(-1)).toMatchObject({ acceptedUrl: second, currentUrl: second, pending: null, awaitingUrl: null });
  mounted.back();
  const repeated = effects.updates.filter(value => typeof value === "object" && value !== null && "acceptedUrl" in value);
  expect(repeated.at(-1)).toMatchObject({ acceptedUrl: second, pending: { href: first, traversalDelta: -1 } });
  expect(mounted.history.go).toHaveBeenCalledTimes(2);
  mounted.flushRestoration();
  expect(mounted.temporary).toEqual(before);
  expect(mounted.clear).not.toHaveBeenCalled();
  expect(mounted.unmount).not.toHaveBeenCalled();
  expect(mounted.history.replaceState).not.toHaveBeenCalled();
  expect(router.push).not.toHaveBeenCalled();
  expect(router.replace).not.toHaveBeenCalled();
  mounted.cleanup();
});
it("keeps fixture push/replace notifications distinct from browser popstate and preserves clean back/forward", () => {
  const windowTarget = new HistoryEvents();
  const browserLocation = { pathname: "/", search: `?clientId=${a.id}` };
  const history = {
    pushState: vi.fn((_state: object, _unused: string, href: string) => { const next = new URL(href, "http://fixture.test"); browserLocation.pathname = next.pathname; browserLocation.search = next.search; }),
    replaceState: vi.fn((_state: object, _unused: string, href: string) => { const next = new URL(href, "http://fixture.test"); browserLocation.pathname = next.pathname; browserLocation.search = next.search; }),
  };
  const fixture = fixtureRouter(windowTarget, browserLocation, history);
  const popstate = vi.fn();
  windowTarget.addEventListener("popstate", popstate);
  fixture.api.navigate?.(`/?clientId=${b.id}`);
  expect(popstate).not.toHaveBeenCalled();
  expect(fixture.api.useSearchParams?.().get("clientId")).toBe(b.id);
  fixture.api.navigate?.(`/invoice-import?clientId=${b.id}`, true);
  expect(popstate).not.toHaveBeenCalled();
  expect(fixture.api.usePathname?.()).toBe("/invoice-import");
  browserLocation.pathname = "/";
  browserLocation.search = `?clientId=${a.id}`;
  windowTarget.dispatchEvent(new Event("popstate"));
  expect(fixture.api.useSearchParams?.().get("clientId")).toBe(a.id);
  browserLocation.search = `?clientId=${b.id}`;
  windowTarget.dispatchEvent(new Event("popstate"));
  expect(fixture.api.useSearchParams?.().get("clientId")).toBe(b.id);
  expect(popstate).toHaveBeenCalledTimes(2);
});
it("leaves modified, external, new-tab, download and same-document link semantics to the browser", () => {
  const mounted = mountPublicGuard();
  for (const options of [{ ctrlKey: true }, { metaKey: true }, { shiftKey: true }, { altKey: true }, { button: 1 }, { target: "_blank" }, { href: "https://external.test/" }, { download: true }, { href: `http://fixture.test/?clientId=${a.id}#workspace-content` }]) expect(mounted.click(options).defaultPrevented).toBe(false);
  expect(router.push).not.toHaveBeenCalled();
  expect(mounted.clear).not.toHaveBeenCalled();
  mounted.cleanup();
});
it("does not advertise company filtering on unsupported screens", () => {
  for (const pathname of ["/dashboard", "/invoices", "/emission", "/batches", "/clients", `/clients/${a.id}`, "/cuit-lookup", "/credentials"]) {
    location.pathname = pathname;
    expect(render(createElement("main", null, "Contenido"))).not.toContain("Empresa para navegar");
  }
});
