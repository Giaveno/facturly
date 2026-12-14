import { isUuid } from "@/lib/uuid";
import { parseReviewQuery, reviewHref } from "@/lib/review/query";

interface PendingCompanyNavigation { href: string; restoreIndex: number; restoreDelta?: number; traversalDelta?: number }
export interface CompanyNavigationState {
  acceptedUrl: string;
  currentUrl: string;
  entries: string[];
  index: number;
  awaitingUrl: string | null;
  pending: PendingCompanyNavigation | null;
}
export type CompanyNavigationEvent =
  | { type: "request"; href: string; dirty: boolean; blocked: boolean }
  | { type: "observe"; href: string; dirty: boolean; changed: boolean; blocked?: boolean }
  | { type: "history"; href: string; dirty: boolean; blocked: boolean }
  | { type: "cancel" }
  | { type: "accept" };
type NavigationEffect = { kind: "push" | "replace"; href: string } | { kind: "traverse"; href: string; delta: number };
interface CompanyNavigationResult { state: CompanyNavigationState; clearTemporary: boolean; navigation?: NavigationEffect }
export function createCompanyNavigation(url: string): CompanyNavigationState {
  return { acceptedUrl: url, currentUrl: url, entries: [url], index: 0, awaitingUrl: null, pending: null };
}
function pushCompanyNavigation(state: CompanyNavigationState, href: string): CompanyNavigationResult {
  return {
    state: { ...state, acceptedUrl: href, entries: [...state.entries.slice(0, state.index + 1), href], index: state.index + 1, awaitingUrl: href, pending: null },
    clearTemporary: true,
    navigation: { kind: "push", href },
  };
}
export function transitionCompanyNavigation(state: CompanyNavigationState, event: CompanyNavigationEvent): CompanyNavigationResult {
  const unchanged = { state, clearTemporary: false };
  if (event.type === "observe") {
    if (state.pending) return unchanged;
    if (state.awaitingUrl) return event.href === state.awaitingUrl.split("#")[0] ? { state: { ...state, currentUrl: event.href, awaitingUrl: null }, clearTemporary: false } : unchanged;
    if (event.href === state.currentUrl) return unchanged;
  }
  if (event.type === "history" || (event.type === "observe" && event.blocked)) {
    if (event.href === state.acceptedUrl) return unchanged;
    const matches = state.entries.flatMap((href, index) => href === event.href ? [index] : []);
    const target = matches.length === 1 ? matches[0] : undefined;
    const observedPending = state.pending?.restoreDelta !== undefined && state.currentUrl === event.href ? state.pending : null;
    const restoreIndex = observedPending?.restoreIndex ?? state.index;
    const delta = target === undefined ? undefined : restoreIndex - target;
    const pending = observedPending
      ? { href: observedPending.href, restoreIndex, traversalDelta: delta === undefined ? undefined : -delta }
      : state.pending ?? (!event.blocked && event.dirty ? { href: event.href, restoreIndex, traversalDelta: delta === undefined ? undefined : -delta } : null);
    return {
      state: { ...state, ...(observedPending ? { currentUrl: state.acceptedUrl, index: restoreIndex } : {}), pending },
      clearTemporary: false,
      navigation: delta === undefined || delta === 0 ? { kind: "replace", href: state.acceptedUrl } : { kind: "traverse", href: state.acceptedUrl, delta },
    };
  }
  if (event.type === "request") {
    if (event.blocked || state.pending || state.awaitingUrl || event.href === state.acceptedUrl) return unchanged;
    return event.dirty ? { state: { ...state, pending: { href: event.href, restoreIndex: state.index } }, clearTemporary: false } : pushCompanyNavigation(state, event.href);
  }
  if (event.type === "cancel") {
    if (!state.pending) return unchanged;
    const href = state.acceptedUrl;
    if (state.currentUrl === href) return { state: { ...state, pending: null }, clearTemporary: false };
    const delta = state.pending.restoreDelta;
    return {
      state: { ...state, pending: null, awaitingUrl: href, index: delta === undefined ? 0 : state.pending.restoreIndex, entries: delta === undefined ? [href] : state.entries },
      clearTemporary: false,
      navigation: delta === undefined ? { kind: "replace", href } : { kind: "traverse", href, delta },
    };
  }
  if (event.type === "accept") {
    if (!state.pending) return unchanged;
    const href = state.pending.href;
    if (state.pending.traversalDelta !== undefined) return {
      state: { ...state, acceptedUrl: href, pending: null, index: state.index + state.pending.traversalDelta, awaitingUrl: href },
      clearTemporary: true,
      navigation: { kind: "traverse", href, delta: state.pending.traversalDelta },
    };
    return href === state.currentUrl ? { state: { ...state, acceptedUrl: href, pending: null }, clearTemporary: true } : pushCompanyNavigation(state, href);
  }
  const matches = state.entries.flatMap((href, index) => href === event.href ? [index] : []);
  const target = matches.length === 1 ? matches[0] : undefined;
  const restoreIndex = state.pending?.restoreIndex ?? state.index;
  const next = { ...state, currentUrl: event.href, index: target ?? 0, entries: target === undefined ? [event.href] : state.entries };
  if (event.changed && event.dirty) return {
    state: { ...next, pending: { href: event.href, restoreIndex, restoreDelta: target === undefined ? undefined : restoreIndex - target } },
    clearTemporary: false,
  };
  return { state: { ...next, acceptedUrl: event.href, pending: null }, clearTemporary: event.changed };
}

export type CompanyPreference = { kind: "absent" } | { kind: "invalid" } | { kind: "identity"; id: string };
export const supportsCompanyPreference = (pathname: string) => ["/", "/invoice-import", "/review"].includes(pathname);
export function readCompanyPreference(pathname: string, params: URLSearchParams): CompanyPreference {
  if (pathname.startsWith("/clients/")) {
    const id = pathname.split("/")[2] ?? "";
    return isUuid(id) ? { kind: "identity", id } : { kind: "invalid" };
  }
  if (!supportsCompanyPreference(pathname)) return { kind: "invalid" };
  if (pathname === "/review" && (params.has("ticket") || params.has("batch"))) return { kind: "invalid" };
  const values = params.getAll(pathname === "/review" ? "company" : "clientId");
  if (!values.length) return { kind: "absent" };
  const id = values[0] ?? "";
  return values.length === 1 && isUuid(id) ? { kind: "identity", id } : { kind: "invalid" };
}
export function resolveCompanyPreference(preference: CompanyPreference, clients: ReadonlyArray<{ id: string }>): string {
  if (preference.kind === "identity") return clients.some(client => client.id === preference.id) ? preference.id : "";
  return preference.kind === "absent" && clients.length === 1 ? clients[0]?.id ?? "" : "";
}
export function companyHref(pathname: string, id: string): string {
  if (!id || !supportsCompanyPreference(pathname)) return pathname;
  return pathname === "/review" ? reviewHref(parseReviewQuery({ company: id })) : `${pathname}?clientId=${encodeURIComponent(id)}`;
}
export function switchCompanyHref(pathname: string, search: string, id: string): string {
  if (pathname === "/review") {
    const params = new URLSearchParams(search);
    return reviewHref(parseReviewQuery(Object.fromEntries(params)), { company: id, ticket: "", selected: "", batch: "", page: 1 });
  }
  const params = new URLSearchParams(search);
  params.set("clientId", id);
  return `${pathname}?${params}`;
}
