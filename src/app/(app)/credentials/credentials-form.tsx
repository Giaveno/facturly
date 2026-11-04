"use client";

import type { ArcaEnvironment } from "@/adapters/arca/constants";
import React, { useEffect, useRef, useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import type { CertificateInfo } from "@/lib/credentials/pem";
import { createCredentialsWorkflow, initialCredentialsState } from "./credentials-workflow";
import styles from "./credentials.module.css";

const STATUS_LABELS = { ok: "Autenticación verificada", failure: "No se pudo autenticar", timeout: "Tiempo de espera agotado", not_configured: "Credenciales no configuradas o no disponibles" };

export default function CredentialsForm({ initialCertificate = null, environment = "homologacion" }: { initialCertificate?: CertificateInfo | null; environment?: ArcaEnvironment | null }) {
  const environmentLabel = environment === "production" ? "producción" : environment === "homologacion" ? "homologación" : "ambiente no válido";
  const router = useRouter();
  const [state, setState] = useState(() => initialCredentialsState(initialCertificate));
  const workflow = useRef<ReturnType<typeof createCredentialsWorkflow> | null>(null);
  if (!workflow.current) workflow.current = createCredentialsWorkflow(initialCertificate, setState, { request: (...args) => fetch(...args), saved: () => router.refresh() }, environment);
  const flow = workflow.current;
  useEffect(() => { flow.updateCertificate(initialCertificate); }, [flow, initialCertificate]);
  useEffect(() => () => flow.dispose(), [flow]);

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    void flow.save({ certPem: String(data.get("certPem") ?? ""), keyPem: String(data.get("keyPem") ?? "") }, () => form.reset());
  }

  return (
    <div className={styles.editor}>
      <form className={`form-stack ${styles.pemForm}`} aria-label="Certificado y clave privada" onSubmit={onSubmit}>
        <div className={styles.fields}>
          <label>Certificado público (PEM)<textarea name="certPem" rows={6} required /></label>
          <label>Clave privada (PEM)<textarea name="keyPem" rows={8} required autoComplete="off" /></label>
        </div>
        <button type="submit" disabled={state.saving}>{state.saving ? "Guardando…" : "Guardar credenciales"}</button>
        {state.savedMessage ? <p role="status">{state.savedMessage}</p> : null}
        {state.saveError ? <p role="alert">{state.saveError}</p> : null}
      </form>
      <section className={styles.connection} aria-labelledby="connection-check-heading">
        <h3 id="connection-check-heading">Autenticación en {environmentLabel}</h3>
        <p className={styles.explanation}>Esta prueba solo verifica la autenticación WSAA para WSFE y Padrón A5; no emite comprobantes. El punto de venta, el emisor y las validaciones fiscales se comprueban por separado.</p>
        <button className="button secondary" type="button" disabled={!environment || state.saving || state.checking || !state.certificate} onClick={() => void flow.check()}>
          {state.checking ? "Probando conexión…" : `Probar conexión en ${environmentLabel}`}
        </button>
        <div className={styles.report} aria-live="polite" aria-busy={state.checking}>
          {state.checking ? <p role="status">Verificando autenticación en {environmentLabel}…</p> : null}
          {state.report ? <>
            <p>Entorno comprobado: {state.report.environment === "production" ? "producción" : "homologación"}. Certificado: {state.report.certificate?.subjectCn}; huella SHA-256: {state.report.certificate?.fingerprint}.</p>
            <ul>{state.report.services.map(result => <li key={result.service}>{result.service}: {STATUS_LABELS[result.status]}</li>)}</ul>
          </> : null}
          {state.checkError ? <p role="alert">{state.checkError}</p> : null}
        </div>
      </section>
    </div>
  );
}
