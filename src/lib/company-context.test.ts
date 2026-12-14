import { describe, expect, it } from "vitest";
import { companyHref, readCompanyPreference, resolveCompanyPreference, createCompanyNavigation, transitionCompanyNavigation, switchCompanyHref } from "./company-context";
const a = "11111111-1111-4111-8111-111111111111";
const b = "22222222-2222-4222-8222-222222222222";
const clients = [{ id: a }, { id: b }];
describe("company navigation decisions", () => {
  const first = `/?clientId=${a}`;
  const middle = `/?clientId=${b}`;
  const last = `/?clientId=${b}&view=files`;
  function visited() {
    let state = createCompanyNavigation(first);
    for (const href of [middle, last]) {
      state = transitionCompanyNavigation(state, { type: "request", href, dirty: false, blocked: false }).state;
      state = transitionCompanyNavigation(state, { type: "observe", href, dirty: false, changed: true }).state;
    }
    return state;
  }
  it("cancels a multi-step observed traversal without changing acceptedURL or clearing temporary work", () => {
    const original = visited();
    const observed = transitionCompanyNavigation(original, { type: "observe", href: first, dirty: true, changed: true });
    expect(observed.clearTemporary).toBe(false);
    expect(observed.state.acceptedUrl).toBe(last);
    const cancel = transitionCompanyNavigation(observed.state, { type: "cancel" });
    expect(cancel.clearTemporary).toBe(false);
    expect(cancel.state.acceptedUrl).toBe(last);
    expect(cancel.navigation).toEqual({ kind: "traverse", href: last, delta: 2 });
    const restored = transitionCompanyNavigation(cancel.state, { type: "observe", href: last, dirty: true, changed: false });
    expect(restored.state.acceptedUrl).toBe(last);
    expect(restored.clearTemporary).toBe(false);
    expect(restored.state.entries).toEqual([first, middle, last]);
  });
  it("cancels a multi-step observed forward traversal without replacing history", () => {
    const atStart = transitionCompanyNavigation(visited(), { type: "observe", href: first, dirty: false, changed: true }).state;
    const forward = transitionCompanyNavigation(atStart, { type: "observe", href: last, dirty: true, changed: true });
    expect(forward.state.acceptedUrl).toBe(first);
    expect(forward.clearTemporary).toBe(false);
    const cancel = transitionCompanyNavigation(forward.state, { type: "cancel" });
    expect(cancel.navigation).toEqual({ kind: "traverse", href: first, delta: -2 });
    expect(cancel.state.acceptedUrl).toBe(first);
    expect(cancel.clearTemporary).toBe(false);
  });
  it("accepts a traversal once and clears temporary work only on acceptance", () => {
    const observed = transitionCompanyNavigation(visited(), { type: "observe", href: first, dirty: true, changed: true });
    const accept = transitionCompanyNavigation(observed.state, { type: "accept" });
    expect(accept.state.acceptedUrl).toBe(first);
    expect(accept.clearTemporary).toBe(true);
    expect(accept.navigation).toBeUndefined();
    expect(transitionCompanyNavigation(accept.state, { type: "accept" }).clearTemporary).toBe(false);
  });
  it("preserves the accepted issuer during local cancellation and pending router pushes", () => {
    const initial = createCompanyNavigation(first);
    const pending = transitionCompanyNavigation(initial, { type: "request", href: middle, dirty: true, blocked: false });
    expect(pending.state.acceptedUrl).toBe(first);
    expect(pending.clearTemporary).toBe(false);
    const cancel = transitionCompanyNavigation(pending.state, { type: "cancel" });
    expect(cancel.state.acceptedUrl).toBe(first);
    expect(cancel.clearTemporary).toBe(false);
    expect(cancel.navigation).toBeUndefined();
    const accept = transitionCompanyNavigation(pending.state, { type: "accept" });
    expect(accept.clearTemporary).toBe(true);
    expect(accept.navigation).toEqual({ kind: "push", href: middle });
    expect(transitionCompanyNavigation(accept.state, { type: "observe", href: first, dirty: false, changed: true }).state.acceptedUrl).toBe(middle);
  });
  it("leaves same-context screen/query navigation unchanged and does not reset temporary data", () => {
    const next = "/invoice-import?clientId=" + a + "&tab=details";
    const result = transitionCompanyNavigation(createCompanyNavigation(first), { type: "observe", href: next, dirty: true, changed: false });
    expect(result.state.acceptedUrl).toBe(next);
    expect(result.clearTemporary).toBe(false);
    expect(result.navigation).toBeUndefined();
    expect(result.state.pending).toBeNull();
    for (const href of [first, middle]) expect(transitionCompanyNavigation(createCompanyNavigation(first), { type: "request", href, dirty: true, blocked: true }).clearTemporary).toBe(false);
  });
  it("does not invent a traversal distance for unknown history entries", () => {
    const observed = transitionCompanyNavigation(visited(), { type: "observe", href: "/?clientId=unknown", dirty: true, changed: true });
    const cancel = transitionCompanyNavigation(observed.state, { type: "cancel" });
    expect(cancel.clearTemporary).toBe(false);
    expect(cancel.state.acceptedUrl).toBe(last);
    expect(cancel.navigation).toEqual({ kind: "replace", href: last });
  });
  it("preserves unrelated intake query arrays when changing only the issuer", () => {
    expect(switchCompanyHref("/invoice-import", `clientId=${a}&tag=x&tag=y`, b)).toBe(`/invoice-import?clientId=${b}&tag=x&tag=y`);
  });
});
describe("pre-router history interception", () => {
  const source = `/?clientId=${a}`;
  const destination = `/invoice-import?clientId=${a}`;
  function history() {
    let state = createCompanyNavigation(destination);
    state = transitionCompanyNavigation(state, { type: "request", href: source, dirty: false, blocked: false }).state;
    return transitionCompanyNavigation(state, { type: "observe", href: source, dirty: false, changed: false }).state;
  }
  it("restores the source before a same-company cross-screen decision without clearing its mounted work", () => {
    const original = history();
    const result = transitionCompanyNavigation(original, { type: "history", href: destination, dirty: true, blocked: false });
    expect(result.navigation).toEqual({ kind: "traverse", href: source, delta: 1 });
    expect(result.clearTemporary).toBe(false);
    expect(result.state.acceptedUrl).toBe(source);
    expect(result.state.currentUrl).toBe(source);
    expect(result.state.pending?.href).toBe(destination);
    const cancel = transitionCompanyNavigation(result.state, { type: "cancel" });
    expect(cancel.clearTemporary).toBe(false);
    expect(cancel.navigation).toBeUndefined();
    expect(cancel.state.acceptedUrl).toBe(source);
    const accept = transitionCompanyNavigation(result.state, { type: "accept" });
    expect(accept.clearTemporary).toBe(true);
    expect(accept.navigation).toEqual({ kind: "traverse", href: destination, delta: -1 });
    expect(transitionCompanyNavigation(accept.state, { type: "accept" }).clearTemporary).toBe(false);
  });
  it("blocks busy history without offering a discard bypass or clearing temporary work", () => {
    const result = transitionCompanyNavigation(history(), { type: "history", href: destination, dirty: true, blocked: true });
    expect(result.navigation).toEqual({ kind: "traverse", href: source, delta: 1 });
    expect(result.state.pending).toBeNull();
    expect(result.state.acceptedUrl).toBe(source);
    expect(result.clearTemporary).toBe(false);
  });
  it("restores unknown history URLs without discarding work and ignores rapid replacement of the decision", () => {
    const original = history();
    const pending = transitionCompanyNavigation(original, { type: "history", href: "/clients", dirty: true, blocked: false });
    expect(pending.navigation).toEqual({ kind: "replace", href: source });
    expect(pending.clearTemporary).toBe(false);
    expect(pending.state.pending?.href).toBe("/clients");
    const rapid = transitionCompanyNavigation(pending.state, { type: "request", href: "/invoices", dirty: true, blocked: false });
    expect(rapid.state).toBe(pending.state);
    expect(rapid.clearTemporary).toBe(false);
  });
  it("preserves source work for repeated history URLs without inventing a distance or reloading the same URL", () => {
    let state = history();
    for (const href of [destination, source]) {
      state = transitionCompanyNavigation(state, { type: "request", href, dirty: false, blocked: false }).state;
      state = transitionCompanyNavigation(state, { type: "observe", href, dirty: false, changed: false }).state;
    }
    const repeated = transitionCompanyNavigation(state, { type: "history", href: destination, dirty: true, blocked: false });
    expect(repeated.navigation).toEqual({ kind: "replace", href: source });
    expect(repeated.state.entries).toEqual(state.entries);
    expect(repeated.clearTemporary).toBe(false);
    const cancel = transitionCompanyNavigation(repeated.state, { type: "cancel" });
    expect(cancel.state.acceptedUrl).toBe(source);
    expect(cancel.navigation).toBeUndefined();
    expect(cancel.clearTemporary).toBe(false);
    const same = transitionCompanyNavigation(state, { type: "history", href: source, dirty: true, blocked: true });
    expect(same.state).toBe(state);
    expect(same.navigation).toBeUndefined();
    expect(same.clearTemporary).toBe(false);
  });
  it("ignores rapid requests until a hash-bearing accepted route is observed", () => {
    const initial = createCompanyNavigation(source);
    const requested = transitionCompanyNavigation(initial, { type: "request", href: destination + "#preview", dirty: false, blocked: false });
    const rapid = transitionCompanyNavigation(requested.state, { type: "request", href: "/clients", dirty: true, blocked: false });
    expect(rapid.state).toBe(requested.state);
    expect(rapid.clearTemporary).toBe(false);
    const stale = transitionCompanyNavigation(requested.state, { type: "observe", href: source, dirty: true, changed: false });
    expect(stale.state).toBe(requested.state);
    expect(stale.clearTemporary).toBe(false);
    const observed = transitionCompanyNavigation(requested.state, { type: "observe", href: destination, dirty: false, changed: false });
    expect(observed.state.awaitingUrl).toBeNull();
    expect(observed.state.acceptedUrl).toBe(destination + "#preview");
    expect(observed.clearTemporary).toBe(false);
  });
  it.each(["history", "request"])("keeps a %s decision pending through stale target and restored-source React observations", type => {
    const targetUrl = `/?clientId=${a}`;
    const sourceUrl = `/?clientId=${b}`;
    const pushed = transitionCompanyNavigation(createCompanyNavigation(targetUrl), { type: "request", href: sourceUrl, dirty: false, blocked: false });
    const original = transitionCompanyNavigation(pushed.state, { type: "observe", href: sourceUrl, changed: true, dirty: false }).state;
    const pending = transitionCompanyNavigation(original, { type: type === "history" ? "history" : "request", href: targetUrl, dirty: true, blocked: false });
    let state = pending.state;
    const observations = [{ href: targetUrl, changed: true }, { href: sourceUrl, changed: false }];
    for (const observation of observations) {
      const observed = transitionCompanyNavigation(state, { type: "observe", ...observation, dirty: true, blocked: false });
      expect(observed.clearTemporary).toBe(false);
      expect(observed.navigation).toBeUndefined();
      state = observed.state;
    }
    expect(state.pending?.href).toBe(targetUrl);
    expect(state).toBe(pending.state);
    const cancelled = transitionCompanyNavigation(state, { type: "cancel" });
    expect(cancelled.state.pending).toBeNull();
    expect(cancelled.state.acceptedUrl).toBe(sourceUrl);
    expect(cancelled.clearTemporary).toBe(false);
    expect(cancelled.navigation).toBeUndefined();
  });
  it("restores the accepted history position when router observation precedes capture, then supports cancel, repeated Back and acceptance", () => {
    const first = `/?clientId=${a}`;
    const second = `/?clientId=${b}`;
    let state = createCompanyNavigation(first);
    state = transitionCompanyNavigation(state, { type: "request", href: second, dirty: false, blocked: false }).state;
    for (const href of [second, first, second]) state = transitionCompanyNavigation(state, { type: "observe", href, dirty: false, changed: true }).state;
    const entries = state.entries;
    for (let attempt = 0; attempt < 2; attempt++) {
      const observed = transitionCompanyNavigation(state, { type: "observe", href: first, dirty: true, changed: true });
      expect(observed.clearTemporary).toBe(false);
      expect(observed.state).toMatchObject({ acceptedUrl: second, currentUrl: first, index: 0, pending: { restoreIndex: 1, restoreDelta: 1 } });
      const captured = transitionCompanyNavigation(observed.state, { type: "history", href: first, dirty: true, blocked: false });
      expect(captured.navigation).toEqual({ kind: "traverse", href: second, delta: 1 });
      expect(captured.clearTemporary).toBe(false);
      expect(captured.state).toMatchObject({ acceptedUrl: second, currentUrl: second, index: 1, pending: { href: first, restoreIndex: 1, traversalDelta: -1 } });
      expect(captured.state.pending?.restoreDelta).toBeUndefined();
      const restored = transitionCompanyNavigation(captured.state, { type: "observe", href: second, changed: false, dirty: true });
      expect(restored.clearTemporary).toBe(false);
      expect(restored.state.entries).toBe(entries);
      if (attempt === 0) {
        const cancelled = transitionCompanyNavigation(restored.state, { type: "cancel" });
        expect(cancelled.navigation).toBeUndefined();
        expect(cancelled.clearTemporary).toBe(false);
        expect(cancelled.state).toMatchObject({ acceptedUrl: second, currentUrl: second, index: 1, pending: null, awaitingUrl: null });
        state = cancelled.state;
      } else {
        const accepted = transitionCompanyNavigation(restored.state, { type: "accept" });
        expect(accepted.navigation).toEqual({ kind: "traverse", href: first, delta: -1 });
        expect(accepted.clearTemporary).toBe(true);
        expect(accepted.state).toMatchObject({ acceptedUrl: first, index: 0, pending: null });
        expect(transitionCompanyNavigation(accepted.state, { type: "accept" }).clearTemporary).toBe(false);
      }
    }
  });
  it("rejects blocked observed history even if company identity did not change", () => {
    const result = transitionCompanyNavigation(history(), { type: "observe", href: destination, changed: false, dirty: true, blocked: true });
    expect(result.state.acceptedUrl).toBe(source);
    expect(result.state.pending).toBeNull();
    expect(result.clearTemporary).toBe(false);
    expect(result.navigation).toEqual({ kind: "traverse", href: source, delta: 1 });
  });
});
describe("URL company navigation preference", () => {
  it("validates known A/B, absent, zero, sole, unknown, malformed and duplicate identities without fallback", () => {
    for (const id of [a, b]) expect(resolveCompanyPreference(readCompanyPreference("/", new URLSearchParams({ clientId: id })), clients)).toBe(id);
    expect(resolveCompanyPreference(readCompanyPreference("/", new URLSearchParams()), [clients[0]!])).toBe(a);
    expect(resolveCompanyPreference(readCompanyPreference("/", new URLSearchParams()), clients)).toBe("");
    expect(resolveCompanyPreference(readCompanyPreference("/", new URLSearchParams()), [])).toBe("");
    for (const query of [`clientId=bad`, `clientId=${b}`, `clientId=`, `clientId=${a}&clientId=${a}`]) expect(resolveCompanyPreference(readCompanyPreference("/", new URLSearchParams(query)), [clients[0]!])).toBe("");
  });
  it("adapts review company without allowing ambient preference to identify a batch or ticket", () => {
    expect(resolveCompanyPreference(readCompanyPreference("/review", new URLSearchParams({ company: a })), clients)).toBe(a);
    for (const identity of ["ticket", "batch"]) expect(resolveCompanyPreference(readCompanyPreference("/review", new URLSearchParams({ company: a, [identity]: b })), clients)).toBe("");
    expect(resolveCompanyPreference(readCompanyPreference(`/clients/${b}`, new URLSearchParams({ clientId: a })), clients)).toBe(b);
  });
  it("keeps every unsupported destination and no-query link unchanged", () => {
    for (const route of ["/", "/invoice-import", "/review", "/dashboard", "/batches", "/invoices", "/emission", "/clients", "/cuit-lookup", "/credentials"]) {
      expect(companyHref(route, "")).toBe(route);
      if (!["/", "/invoice-import", "/review"].includes(route)) expect(companyHref(route, a)).toBe(route);
    }
    expect(companyHref("/", a)).toBe(`/?clientId=${a}`);
    expect(companyHref("/invoice-import", b)).toBe(`/invoice-import?clientId=${b}`);
    expect(companyHref("/review", a)).toBe(`/review?company=${a}&status=pending&page=1`);
  });
});
