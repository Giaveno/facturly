"use client";

import React, { useImperativeHandle, useState } from "react";
import type { previewInvoiceImport } from "@/lib/invoice-import/service";
import styles from "./import-form.module.css";

type Preview = Awaited<ReturnType<typeof previewInvoiceImport>>;
type Progress = { done: number; total: number };
export type ReportProgress = (value: Progress) => void;

export function RegistryProgress({ ref }: { ref: React.Ref<ReportProgress> }) {
  const [progress, setProgress] = useState<Progress>();
  useImperativeHandle(ref, () => setProgress, []);
  if (!progress?.total) return <span role="status">Validando Excel…</span>;
  return <div className={styles.progress} role="status">
    Padrón · {progress.done} de {progress.total} CUIT consultados
    <progress aria-label="Consultas a Padrón" value={progress.done} max={progress.total} />
  </div>;
}

export async function readPreview(response: Response, report: ReportProgress): Promise<Preview | { error: string }> {
  if (!response.headers.get("content-type")?.includes("application/x-ndjson")) return response.json();
  if (!response.body) throw new Error("Vista previa vacía");
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = "";
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) throw new Error("Vista previa incompleta");
      buffer += value;
      const lines = buffer.split("\n");
      buffer = lines.pop() ?? "";
      for (const line of lines) {
        const event = JSON.parse(line);
        if (event.preview) return event.preview;
        if (event.error) return { error: event.error };
        report(event);
      }
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
}
