"use client";
import { emissionDiagnostic, emissionPhaseLabels, comprobanteStatusLabel } from "@/domain/emission-diagnostic";
import React, { useEffect, useState } from "react";
import { AppSelect } from "@/components/ui/app-select";
import styles from "./invoices.module.css";
import { MonthlyReport } from "../report-download";
import { Download, ExternalLink, Files, SearchCheck, Undo2 } from "lucide-react";
interface Company { id: string; razonSocial: string; }
interface Comprobante { id: string; empresaId: string; estado: string; resultado?: string | null; cbteTipo?: number | null; cbteNro?: number | null; cae?: string | null; caeVto?: string | null; errores?: string | null }
export function canAnnulComprobante(row: Pick<Comprobante, "estado" | "cbteTipo" | "cae">): boolean {
  return row.estado === "aprobado" && Boolean(row.cae) && [1, 6, 11].includes(row.cbteTipo ?? 0);
}
export function VerificationAction({ estado, disabled, verifying, onVerify }: { estado: string; disabled: boolean; verifying: boolean; onVerify: () => void }) {
  return estado === "incierto" ? <button type="button" className={styles.action} aria-busy={verifying} disabled={disabled} onClick={onVerify}><SearchCheck size={16} aria-hidden="true" />{verifying ? "Verificando..." : "Verificar en ARCA"}</button> : null;
}
export function KnownArcaCause({ estado, errores }: Pick<Comprobante, "estado" | "errores">) {
  const diagnostic = emissionDiagnostic(errores);
  return <>{diagnostic.phase && <strong>Fase: {emissionPhaseLabels[diagnostic.phase] ?? diagnostic.phase}. </strong>}{diagnostic.cause || (estado === "incierto" ? "Autorización pendiente de verificar en ARCA; no vuelva a emitir." : "-")}</>;
}
type Origins = { originalTickets?: Record<string, string>; originalBatches?: Record<string, { id: string; name: string }> };

export function rowsForIssuer(data: unknown, empresaId: string): Comprobante[] {
  const list: unknown = Array.isArray(data) ? data :
    data && typeof data === "object" && "comprobantes" in data ? data.comprobantes : null;
  if (!Array.isArray(list)) throw new Error("Invalid invoice list");
  return list.filter((row): row is Comprobante => !!row && typeof row === "object" &&
    row.empresaId === empresaId && typeof row.id === "string" && typeof row.estado === "string");
}

export default function ComprobantesList({ originalTickets = {}, originalBatches = {} }: Origins) {
  const [companies, setCompanies] = useState<Company[]>([]);
  const [empresaId, setEmpresaId] = useState("");
  const [companyStatus, setCompanyStatus] = useState<"loading" | "ready" | "error">("loading");
  useEffect(() => {
    const controller = new AbortController();
    void fetch("/api/clients", { cache: "no-store", signal: controller.signal }).then(async response => {
      if (!response.ok) throw new Error();
      const data = await response.json();
      const list: Company[] = Array.isArray(data) ? data : data.clients ?? [];
      if (controller.signal.aborted) return;
      setCompanies(list);
      setEmpresaId(list[0]?.id ?? "");
      setCompanyStatus("ready");
    }).catch(() => { if (!controller.signal.aborted) setCompanyStatus("error"); });
    return () => controller.abort();
  }, []);
  return <section className={`page-section invoice-section ${styles.list}`} aria-labelledby="comprobantes-title">
    <div className="invoice-toolbar"><div><h2 id="comprobantes-title">Comprobantes</h2><p>Estado fiscal y documentación por empresa emisora.</p></div>
      <label className="invoice-company">Empresa emisora<AppSelect value={empresaId} disabled={companyStatus !== "ready"} onValueChange={setEmpresaId} options={[{ value: "", label: "Selecciona una empresa" }, ...companies.map(company => ({ value: company.id, label: company.razonSocial }))]} /></label>
    </div>
    {empresaId && <MonthlyReport key={empresaId} companyId={empresaId} />}
    {empresaId ? <IssuerComprobantes key={empresaId} empresaId={empresaId} originalTickets={originalTickets} originalBatches={originalBatches} /> :
      <p className={styles.guidance} role="status">{companyStatus === "loading" ? "Cargando empresas…" : companyStatus === "error" ? "No se pudieron cargar las empresas." : "Seleccioná una empresa para consultar sus comprobantes."}</p>}
  </section>;
}

const documentFilters = [
  { key: "all", label: "Todos", types: null },
  { key: "invoice", label: "Facturas", types: [1, 6, 11] },
  { key: "credit", label: "Notas de crédito", types: [3, 8, 13] },
  { key: "debit", label: "Notas de débito", types: [2, 7, 12] },
] as const;

type DocumentFilter = typeof documentFilters[number]["key"];

export async function issueCreditNote(id: string, empresaId: string, { setError, setFilter, reloadList }: {
  setError: (message: string) => void;
  setFilter: (filter: DocumentFilter) => void;
  reloadList: () => void;
}) {
  setError("");
  try {
    const response = await fetch(`/api/comprobantes/${id}/credit-note`, { method: "POST", headers: { "x-empresa-id": empresaId } });
    if (!response.ok) { setError("No se pudo emitir la nota de crédito."); return; }
  } catch {
    setError("No se pudo confirmar el resultado de la nota de crédito. Consulte el listado antes de reintentar.");
    return;
  }
  setFilter("all");
  reloadList();
}

function IssuerComprobantes({ empresaId, originalTickets = {}, originalBatches = {} }: Origins & { empresaId: string }) {
  const [rows, setRows] = useState<Comprobante[] | null>(null);
  const [loadError, setLoadError] = useState(false);
  const [error, setError] = useState("");
  const [reload, setReload] = useState(0);
  const listUrl = `/api/comprobantes?empresaId=${encodeURIComponent(empresaId)}`;
  useEffect(() => {
    const controller = new AbortController();
    void fetch(listUrl, { cache: "no-store", signal: controller.signal }).then(async response => {
      if (!response.ok) throw new Error();
      const result = rowsForIssuer(await response.json(), empresaId);
      if (!controller.signal.aborted) setRows(result);
    }).catch(() => { if (!controller.signal.aborted) setLoadError(true); });
    return () => controller.abort();
  }, [empresaId, listUrl, reload]);
  const [verifying, setVerifying] = useState<string | null>(null);
  const [filter, setFilter] = useState<DocumentFilter>("all");
  const types: readonly number[] | null | undefined = documentFilters.find(item => item.key === filter)?.types;
  const visibleRows = types ? rows?.filter(row => types.includes(row.cbteTipo ?? 0)) : rows;
  const verify = async (id: string) => {
    setError(""); setVerifying(id);
    try {
      const response = await fetch(`/api/comprobantes/${id}/verify`, { method: "POST", headers: { "x-empresa-id": empresaId } });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error ?? "No se pudo verificar el comprobante.");
      setRows(current => current?.map(row => row.id === id ? { ...row, ...data, id: row.id, empresaId: row.empresaId } : row) ?? null);
    } catch (cause) { setError(cause instanceof Error ? cause.message : "No se pudo verificar el comprobante."); }
    finally { setVerifying(null); }
  };
  const reloadList = () => { setLoadError(false); setRows(null); setReload(value => value + 1); };
  return <div className={styles.issuerResults} aria-busy={rows === null && !loadError}>
    {error && <p role="alert">{error}</p>}
    {!!rows?.length && <div className={styles.filters} role="group" aria-label="Tipo de comprobante">
      {documentFilters.map(({ key, label }) => <button type="button" key={key} className={styles.action}
        onClick={() => setFilter(key)} aria-pressed={filter === key}>{label}</button>)}
    </div>}
    {!!visibleRows?.length && <p className={styles.scrollHint}>Desplazá la tabla hacia la derecha para ver la documentación y las acciones.</p>}
    {rows === null ? <div className={styles.guidance}>
      <p role="status">{loadError ? "No se pudo cargar el listado de comprobantes." : "Cargando comprobantes…"}</p>
      {loadError && <button type="button" className={styles.action} onClick={reloadList}>Volver a cargar</button>}
    </div> : rows.length === 0 ? <p className={styles.guidance} role="status">Esta empresa no tiene comprobantes.</p> :
      !visibleRows?.length ? <p className={styles.guidance} role="status">No hay comprobantes de este tipo. Seleccioná Todos para ver el listado completo.</p> :
      <div className="table-wrap" role="region" aria-label="Comprobantes de la empresa emisora" tabIndex={0}><table><thead><tr><th scope="col">Estado</th><th scope="col">Tipo / número</th><th scope="col">CAE</th><th scope="col">Vencimiento</th><th scope="col">Detalle ARCA</th><th scope="col">Documentación</th><th scope="col">Acciones</th></tr></thead><tbody>{visibleRows.map((row) => <tr key={row.id}><td><span className={`status-pill ${row.estado === "aprobado" ? "status-ready" : row.estado === "incierto" ? "status-warning" : "status-muted"}`}>{comprobanteStatusLabel(row)}</span></td><td className="numeric">{row.cbteTipo ?? "-"} / {row.cbteNro ?? "-"}</td><td className="numeric">{row.cae ?? "-"}</td><td className="numeric">{row.caeVto ?? "-"}</td><td><KnownArcaCause estado={row.estado} errores={row.errores} /></td><td><div className={styles.actionGroup}>{row.estado === "aprobado" && row.cae ? <a className={styles.action} href={`/api/comprobantes/${row.id}/pdf?empresaId=${encodeURIComponent(row.empresaId)}`}><Download size={16} aria-hidden="true" />Descargar PDF</a> : null}{originalTickets[row.id] ? <a className={styles.quiet} href={`/review?ticket=${encodeURIComponent(originalTickets[row.id]??"")}`}><ExternalLink size={16} aria-hidden="true" />Ver ticket original</a> : null}{originalBatches[row.id] ? <a className={styles.quiet} href={`/review?batch=${encodeURIComponent(originalBatches[row.id]?.id ?? "")}`}><Files size={16} aria-hidden="true" />{originalBatches[row.id]?.name}</a> : null}{!(row.estado === "aprobado" && row.cae) && !originalTickets[row.id] && !originalBatches[row.id] ? "-" : null}</div></td><td>{row.estado === "incierto" ? <VerificationAction estado={row.estado} disabled={verifying !== null} verifying={verifying === row.id} onVerify={() => verify(row.id)} /> : canAnnulComprobante(row) ? <button type="button" className={styles.danger} onClick={() => issueCreditNote(row.id, empresaId, { setError, setFilter, reloadList })}><Undo2 size={16} aria-hidden="true" />Anular / Nota de crédito</button> : "-"}</td></tr>)}</tbody></table></div>}</div>;
}

