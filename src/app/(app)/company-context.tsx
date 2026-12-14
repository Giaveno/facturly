"use client";

import React, { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import Link from "next/link";
import { AppSelect } from "@/components/ui/app-select";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { companyHref, createCompanyNavigation, readCompanyPreference, resolveCompanyPreference, supportsCompanyPreference, switchCompanyHref, transitionCompanyNavigation, type CompanyNavigationEvent, type CompanyPreference } from "@/lib/company-context";
import styles from "./company-context.module.css";

interface Company { id: string; razonSocial: string; cuit: string }
interface Guard { dirty: boolean; blocked: boolean; clear: () => void }
interface ContextValue {
  preference: CompanyPreference;
  ready: boolean;
  control: ReactNode;
  href: (pathname: string) => string;
  select: (id: string, sourceId?: string) => void;
  register: (guard: Guard) => () => void;
}
const Context = createContext<ContextValue | null>(null);
export const useCompanyContext = () => useContext(Context);
export function CompanyContextControl() { return useCompanyContext()?.control ?? null; }
export function CompanyContextLink({ href, children, ...props }: Omit<React.ComponentProps<typeof Link>, "href"> & { href: string }) {
  const company = useCompanyContext();
  return <Link href={company?.href(href) ?? href} {...props}>{children}</Link>;
}
export function useCompanyGuard({ dirty, blocked, clear }: Guard) {
  const context = useCompanyContext();
  const register = context?.register;
  useEffect(() => register?.({ dirty, blocked, clear }), [register, dirty, blocked, clear]);
}
export function CompanyContextProvider({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const search = useSearchParams().toString();
  const router = useRouter();
  const url = pathname + (search ? `?${search}` : "");
  const [navigation, setNavigation] = useState(() => createCompanyNavigation(url));
  const currentNavigation = useRef(navigation);
  const { acceptedUrl, pending } = navigation;
  const [companies, setCompanies] = useState<Company[]>([]);
  const [state, setState] = useState<"loading" | "ready" | "error">("loading");
  const guard = useRef<Guard | null>(null);
  const trigger = useRef<HTMLElement | null>(null);
  const restoring = useRef<string | null>(null);
  const restorationNeedsNotification = useRef(false);
  const allowedTraversal = useRef<string | null>(null);
  const acceptedHistoryState = useRef<unknown>(typeof window === "undefined" ? null : window.history.state);
  const [historyRestoring, setHistoryRestoring] = useState(false);
  const register = useCallback((value: Guard) => { guard.current = value; return () => { if (guard.current === value) guard.current = null; }; }, []);
  useEffect(() => {
    const controller = new AbortController();
    void fetch("/api/clients", { signal: controller.signal }).then(async response => {
      if (!response.ok) throw new Error("Client list unavailable");
      const data: unknown = await response.json();
      if (!Array.isArray(data) || !data.every((item: unknown): item is Company => typeof item === "object" && item !== null && "id" in item && typeof item.id === "string" && "razonSocial" in item && typeof item.razonSocial === "string" && "cuit" in item && typeof item.cuit === "string")) throw new Error("Invalid client list");
      if (!controller.signal.aborted) { setCompanies(data); setState("ready"); }
    }).catch(() => { if (!controller.signal.aborted) setState("error"); });
    return () => controller.abort();
  }, []);
  const accepted = new URL(acceptedUrl, "http://context.invalid");
  const preference = readCompanyPreference(accepted.pathname, accepted.searchParams);
  const selected = state === "ready" ? resolveCompanyPreference(preference, companies) : "";
  const dispatch = useCallback((event: CompanyNavigationEvent) => {
    const result = transitionCompanyNavigation(currentNavigation.current, event);
    if (event.type === "observe" && result.state.acceptedUrl.split("#")[0] === event.href) acceptedHistoryState.current = window.history.state;
    if (result.state === currentNavigation.current) return;
    const observedHistory = event.type === "history" && currentNavigation.current.currentUrl !== currentNavigation.current.acceptedUrl;
    currentNavigation.current = result.state;
    if (result.clearTemporary) guard.current?.clear();
    setNavigation(result.state);
    const effect = result.navigation;
    if (event.type === "history" && effect) {
      if (effect.kind === "traverse") {
        restoring.current = effect.href;
        restorationNeedsNotification.current = observedHistory;
        setHistoryRestoring(true);
        window.history.go(effect.delta);
      } else window.history.replaceState(acceptedHistoryState.current, "", effect.href);
    } else if (effect?.kind === "push") router.push(effect.href, { scroll: false });
    else if (effect?.kind === "replace") router.replace(effect.href, { scroll: false });
    else if (effect?.kind === "traverse") {
      allowedTraversal.current = effect.href;
      window.history.go(effect.delta);
    }
  }, [router]);
  useEffect(() => {
    function captureLink(event: MouseEvent) {
      if (event.defaultPrevented || event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
      const anchor = event.target instanceof Element ? event.target.closest("a[href]") : null;
      if (!(anchor instanceof HTMLAnchorElement) || anchor.hasAttribute("download") || (anchor.target && anchor.target !== "_self")) return;
      const target = new URL(anchor.href, window.location.href);
      if (target.origin !== window.location.origin || !["http:", "https:"].includes(target.protocol)) return;
      const href = target.pathname + target.search;
      if (href === currentNavigation.current.acceptedUrl.split("#")[0]) return;
      if (!guard.current?.dirty && !guard.current?.blocked && !currentNavigation.current.pending && !currentNavigation.current.awaitingUrl && !restoring.current) return;
      event.preventDefault();
      if (currentNavigation.current.pending || currentNavigation.current.awaitingUrl) return;
      trigger.current = anchor;
      if (!restoring.current) dispatch({ type: "request", href: href + target.hash, dirty: guard.current?.dirty ?? false, blocked: guard.current?.blocked ?? false });
    }
    function captureHistory(event: PopStateEvent) {
      const href = window.location.pathname + window.location.search;
      if (restoring.current === href) {
        if (!restorationNeedsNotification.current) event.stopImmediatePropagation();
        restorationNeedsNotification.current = false;
        restoring.current = null;
        setHistoryRestoring(false);
        return;
      }
      if (allowedTraversal.current === href) { allowedTraversal.current = null; return; }
      if (!guard.current?.dirty && !guard.current?.blocked && !currentNavigation.current.pending && !restoring.current) return;
      event.stopImmediatePropagation();
      if (!currentNavigation.current.pending) trigger.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      dispatch({ type: "history", href, dirty: guard.current?.dirty ?? false, blocked: guard.current?.blocked ?? false });
    }
    document.addEventListener("click", captureLink, true);
    window.addEventListener("popstate", captureHistory, true);
    return () => {
      document.removeEventListener("click", captureLink, true);
      window.removeEventListener("popstate", captureHistory, true);
    };
  }, [dispatch]);
  useEffect(() => {
    const next = new URL(url, "http://context.invalid");
    const before = new URL(acceptedUrl, "http://context.invalid");
    const oldId = resolveCompanyPreference(readCompanyPreference(before.pathname, before.searchParams), companies);
    const nextId = resolveCompanyPreference(readCompanyPreference(next.pathname, next.searchParams), companies);
    if (url !== navigation.currentUrl && !navigation.awaitingUrl && !pending) trigger.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    dispatch({ type: "observe", href: url, changed: oldId !== nextId, dirty: guard.current?.dirty ?? false, blocked: guard.current?.blocked ?? false });
  }, [url, acceptedUrl, companies, dispatch, navigation.currentUrl, navigation.awaitingUrl, pending]);
  function select(id: string, sourceId = "navigation-company-select") {
    if (state !== "ready" || restoring.current || currentNavigation.current.pending || currentNavigation.current.awaitingUrl || !companies.some(company => company.id === id) || id === selected) return;
    trigger.current = document.getElementById(sourceId);
    dispatch({ type: "request", href: switchCompanyHref(pathname, search, id), dirty: guard.current?.dirty ?? false, blocked: guard.current?.blocked ?? false });
  }
  const control = supportsCompanyPreference(pathname) && <div className={styles.context}>
      <label>Empresa para navegar<AppSelect aria-label="Empresa para navegar" id="navigation-company-select" value={selected} onValueChange={select} disabled={state !== "ready"} placeholder={state === "loading" ? "Cargando empresas…" : state === "error" ? "Empresas no disponibles" : "Seleccioná una empresa"} options={companies.map(company => ({ value: company.id, label: `${company.razonSocial} · ${company.cuit}` }))} /></label>
      <small>{state === "error" ? "No se pudo cargar la lista. Recargá para reintentar; no se seleccionó otra empresa." : "Preferencia de navegación para cargas, Excel y Revisión. No es un filtro global."}</small>
    </div>;
  const validatedPreference: CompanyPreference = selected ? { kind: "identity", id: selected } : { kind: "invalid" };
  return <Context.Provider value={{ preference: validatedPreference, ready: state === "ready", control, href: destination => companyHref(destination, selected), select, register }}>
    {children}
    <AlertDialog open={pending !== null} onOpenChange={open => { if (!open) dispatch({ type: "cancel" }); }}>
      <AlertDialogContent tabIndex={-1} onOpenAutoFocus={event => {
        if (event.target instanceof HTMLElement && event.target.querySelector<HTMLButtonElement>('[data-slot="alert-dialog-cancel"]')?.disabled) {
          event.preventDefault();
          event.target.focus();
        }
      }} onCloseAutoFocus={event => {
        event.preventDefault();
        const dialog = trigger.current?.closest("dialog");
        const opener = dialog && !dialog.open ? Array.from(document.querySelectorAll<HTMLElement>("[aria-controls]")).find(element => element.getAttribute("aria-controls") === dialog.id) : null;
        (opener ?? trigger.current)?.focus();
      }}>
        <AlertDialogHeader><AlertDialogTitle>¿Cambiar de empresa?</AlertDialogTitle><AlertDialogDescription>Se descartarán los archivos y la vista previa sin terminar. Los registros guardados no se borran. Podés cancelar y seguir trabajando.</AlertDialogDescription></AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={historyRestoring}>Seguir trabajando</AlertDialogCancel>
          <AlertDialogAction disabled={historyRestoring} onClick={() => { if (!guard.current?.blocked) dispatch({ type: "accept" }); }}>Descartar y cambiar</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  </Context.Provider>;
}
