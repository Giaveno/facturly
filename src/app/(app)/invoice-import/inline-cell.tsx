"use client";

import React, { useId, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import type { EditableInvoiceField, InvoiceEditableDraft } from "@/lib/invoice-import/contract";
import styles from "./import-form.module.css";

const options: Partial<Record<EditableInvoiceField, { value: string; label: string }[]>> = {
  recipientMode: [{ value: "consumer_final", label: "Consumidor final" }, { value: "identified", label: "Identificado" }],
  concept: [{ value: "1", label: "Productos" }, { value: "2", label: "Servicios" }, { value: "3", label: "Productos y servicios" }],
  taxRate: [{ value: "", label: "Sin discriminar IVA" }, { value: "10.5", label: "10,5%" }, { value: "21", label: "21%" }, { value: "27", label: "27%" }],
};
export type InlineApply = (field: EditableInvoiceField, value: string) => void | Promise<void>;
export function InlineCell({ draft, field, label, readOnly, busy, invalid, onEditing, onApply }: { draft: InvoiceEditableDraft; field: EditableInvoiceField; label: string; readOnly: boolean; busy: boolean; invalid: boolean; onEditing: (active: boolean) => void; onApply: InlineApply }) {
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState(draft[field]);
  const finished = useRef(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const errorId = useId();
  const choices = options[field];
  const raw = draft[field];
  const money = (field === "unitPrice" || field === "total") && /^\d+(\.\d{1,2})?$/.test(raw);
  const display = choices?.find(option => option.value === raw)?.label ?? (money ? new Intl.NumberFormat("es-AR", { style: "currency", currency: "ARS" }).format(Number(raw)) : raw || (field === "quantity" ? "1" : "—"));
  function finish(apply: boolean, focus: boolean, next = value) {
    if (finished.current) return;
    finished.current = true;
    setEditing(false); onEditing(false);
    const validation = apply && next !== draft[field] ? onApply(field, next) : undefined;
    if (!focus) return;
    const restore = () => requestAnimationFrame(() => {
      const button = trigger.current;
      if (!button?.isConnected || button.disabled) return;
      if (validation) {
        const dialog = button.closest('[role="dialog"][data-state="open"]');
        const { activeElement, body } = button.ownerDocument;
        // The dialog may have taken fallback focus while the cell was disabled.
        // Never steal it back from a control the operator reached meanwhile.
        if (!dialog || (activeElement !== dialog && activeElement !== body)) return;
      }
      button.focus({ preventScroll: true });
    });
    if (validation) void validation.then(restore, restore);
    else restore();
  }
  const name = `${label} de fila ${draft.row}`;
  const error = invalid ? <span id={errorId} className={styles.srOnly}>Valor inválido: revise {label}.</span> : null;
  if (readOnly) return <span className={styles.readOnly} title={`${display} · solo lectura`}>{display}</span>;
  if (!editing) return <><Button ref={trigger} variant="ghost" type="button" className={styles.cellValue} disabled={busy} title={display} aria-label={`Editar ${name}`} data-invalid={invalid || undefined} aria-describedby={invalid ? errorId : undefined} onClick={() => { finished.current = false; setValue(draft[field]); setEditing(true); onEditing(true); }}>{display}</Button>{error}</>;
  if (choices) return <><Select open value={value || "empty"} onOpenChange={open => { if (!open) finish(false, true); }} onValueChange={next => finish(true, true, next === "empty" ? "" : next)} disabled={busy}><SelectTrigger autoFocus className={styles.cellInput} aria-label={name} aria-invalid={invalid || undefined} aria-describedby={invalid ? errorId : undefined}><SelectValue /></SelectTrigger><SelectContent onEscapeKeyDown={() => finish(false, true)}>{!choices.some(option => option.value === value) && <SelectItem value={value || "empty"}>{value || "—"}</SelectItem>}{choices.map(option => <SelectItem key={option.value} value={option.value || "empty"}>{option.label}</SelectItem>)}</SelectContent></Select>{error}</>;
  return <><Input aria-label={name} aria-invalid={invalid || undefined} aria-describedby={invalid ? errorId : undefined} disabled={busy} autoFocus value={value} className={styles.cellInput} onChange={event => setValue(event.target.value)} onBlur={() => finish(true, false)} onKeyDown={event => { if (event.key === "Enter" || event.key === "Escape") { event.preventDefault(); finish(event.key === "Enter", true); } }} />{error}</>;
}
