"use client";

import React, { useCallback, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import styles from "./import-form.module.css";

interface PreviewFocusState {
  previousBusy: boolean;
  busy: boolean;
  open: boolean;
  editing: boolean;
  connected: boolean;
  visible: boolean;
  owned: boolean;
  activeFocus: "body" | "disabled-owned" | "enabled-inside" | "container" | "other-scope" | "disabled-other";
}

export function shouldRecoverSalesPreviewFocus(state: PreviewFocusState) {
  return state.previousBusy !== state.busy && state.open && !state.editing && state.connected && state.visible && state.owned
    && (state.activeFocus === "body" || state.activeFocus === "disabled-owned");
}

interface PreviewPresentation {
  busy: boolean;
  editing: boolean;
  fileName: string;
  issuer: string;
  feedback: ReactNode;
  children: ReactNode;
  footer: ReactNode;
}

export function SalesPreviewContent({ busy, editing, fileName, issuer, feedback, children, footer, onDismiss }: PreviewPresentation & { onDismiss: () => void }) {
  return <>
    <DialogHeader className={styles.modalHeader}>
      <DialogTitle>Vista previa · Ventas nuevas</DialogTitle>
      <Button type="button" variant="ghost" size="icon" disabled={busy || editing} aria-label="Cerrar vista previa" onClick={onDismiss}><X size={18} aria-hidden="true" /></Button>
    </DialogHeader>
    <div className={styles.modalBody}>
      <DialogDescription className={styles.identity}><strong>{fileName}</strong> · {issuer}</DialogDescription>
      {feedback}
      {children}
    </div>
    <DialogFooter className={styles.modalFooter}>
      <Button type="button" variant="outline" disabled={busy || editing} onClick={onDismiss}>Volver</Button>
      {footer}
    </DialogFooter>
  </>;
}

function SalesPreviewSession(props: PreviewPresentation) {
  const [open, setOpen] = useState(true);
  const contentRef = useRef<HTMLDivElement | null>(null);
  const ownedFocus = useRef<HTMLElement | null>(null);
  const previousBusy = useRef(props.busy);
  const captureContent = useCallback((content: HTMLDivElement | null) => {
    contentRef.current = content;
    ownedFocus.current = null;
  }, []);
  useLayoutEffect(() => {
    const wasBusy = previousBusy.current;
    previousBusy.current = props.busy;
    const content = contentRef.current;
    if (wasBusy === props.busy || !open || props.editing || !content?.isConnected) return;
    const active = content.ownerDocument.activeElement;
    const owned = ownedFocus.current;
    const disabled = active?.matches(":disabled");
    const activeFocus: PreviewFocusState["activeFocus"] = active === content.ownerDocument.body ? "body"
      : active === content ? "container"
      : disabled ? active === owned ? "disabled-owned" : "disabled-other"
      : active && content.contains(active) ? "enabled-inside" : "other-scope";
    if (shouldRecoverSalesPreviewFocus({
      previousBusy: wasBusy,
      busy: props.busy,
      open,
      editing: props.editing,
      connected: content.isConnected,
      visible: !content.closest('[hidden], [inert], [aria-hidden="true"], [data-state="closed"]')
        && content.getClientRects().length > 0 && content.ownerDocument.defaultView?.getComputedStyle(content).visibility === "visible",
      owned: !!owned?.isConnected && content.contains(owned),
      activeFocus,
    })) content.focus({ preventScroll: true });
  }, [props.busy, props.editing, open]);
  const locked = props.busy || props.editing;
  function changeOpen(next: boolean) {
    if (!locked) setOpen(next);
  }
  return <>
    {!open && props.feedback}
    <Dialog open={open} onOpenChange={changeOpen}>
      <DialogTrigger asChild><Button type="button" variant="outline" disabled={locked}>Reabrir vista previa</Button></DialogTrigger>
      <DialogContent ref={captureContent} tabIndex={-1} onFocusCapture={event => {
        ownedFocus.current = event.target instanceof HTMLElement && event.currentTarget.contains(event.target) ? event.target : null;
      }} onBlurCapture={event => {
        if (event.relatedTarget instanceof Node && !event.currentTarget.contains(event.relatedTarget)) ownedFocus.current = null;
      }} className={`${styles.page} ${styles.modal}`} showCloseButton={false} onEscapeKeyDown={event => { if (locked) event.preventDefault(); }} onPointerDownOutside={event => { if (locked) event.preventDefault(); }} onInteractOutside={event => { if (locked) event.preventDefault(); }}>
        <SalesPreviewContent {...props} onDismiss={() => changeOpen(false)} />
      </DialogContent>
    </Dialog>
  </>;
}

export function SalesPreviewDialog({ available, ...props }: PreviewPresentation & { available: boolean }) {
  return available ? <SalesPreviewSession {...props} /> : <>{props.feedback}</>;
}
