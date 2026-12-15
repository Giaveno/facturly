"use client";

import React from "react";
import type { EditableInvoiceField, InvoiceEditableDraft, InvoiceImportIssue } from "@/lib/invoice-import/contract";
import { TableCell } from "@/components/ui/table";
import { InlineCell, type InlineApply } from "./inline-cell";
import styles from "./import-form.module.css";

export function RowValues({ draft, errors, busy, readOnly, onEditing, onChange, registryName, filled }: { registryName?: string; filled?: boolean; draft: InvoiceEditableDraft; errors: InvoiceImportIssue[]; busy: boolean; readOnly: boolean; onEditing: (active: boolean) => void; onChange: InlineApply }) {
  function cell(field: EditableInvoiceField, label: string) {
    return <InlineCell draft={draft} field={field} label={label} busy={busy} readOnly={readOnly} invalid={errors.some(issue => issue.field === field || issue.header === label || (field === "date" && issue.header === "Fecha"))} onEditing={onEditing} onApply={onChange} />;
  }
  const identified = draft.recipientMode === "identified";
  return (
    <>
      <TableCell>{cell("date", "Fecha fiscal")}</TableCell>
      <TableCell>
        <div className={styles.cellGroup}>
          {cell("recipientMode", "Modo de destinatario")}
          {identified && (
            <>
              <div>
                <span className={styles.recipientLabel}>Nombre o razón social</span>
                {cell("recipientName", "Nombre del destinatario")}
                {filled && <small className={styles.cellHint}>Completado por ARCA</small>}
                {registryName && <div className={styles.warning}>
                  <strong>Nombre distinto en ARCA</strong>
                  <div>{registryName}</div>
                  <button className={styles.issueJump} disabled={busy || readOnly} type="button"
                    onClick={() => onChange("recipientName", registryName)}>Usar nombre de ARCA</button>
                </div>}
              </div>
              <div>
                <span className={styles.recipientLabel}>CUIT</span>
                {cell("recipientCuit", "CUIT del destinatario")}
              </div>
            </>
          )}
        </div>
      </TableCell>
      <TableCell>
        {cell("description", "Descripción")}
        <details className={styles.rowDetails}>
          <summary>Datos fiscales y destinatario</summary>
          <div className={styles.detailGrid}>
            {!identified && (
              <>
                <label>Nombre opcional{cell("recipientName", "Nombre del destinatario")}</label>
                <label>CUIT{cell("recipientCuit", "CUIT del destinatario")}</label>
              </>
            )}
            <label>Concepto{cell("concept", "Concepto")}</label>
            <label>IVA{cell("taxRate", "Alícuota IVA")}</label>
            <label>Servicio desde{cell("serviceFrom", "Servicio desde")}</label>
            <label>Servicio hasta{cell("serviceTo", "Servicio hasta")}</label>
            <label>Vencimiento{cell("paymentDue", "Vencimiento de pago")}</label>
          </div>
        </details>
      </TableCell>
      <TableCell className={styles.numeric}>{cell("quantity", "Cantidad")}</TableCell>
      <TableCell className={styles.numeric}>{cell("unitPrice", "Precio unitario (pesos)")}</TableCell>
      <TableCell className={styles.numeric}>{cell("total", "Total (pesos)")}</TableCell>
    </>
  );
}
