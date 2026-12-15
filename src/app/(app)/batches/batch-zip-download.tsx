"use client";

import React, { useRef, useState } from "react";
import { Download, LoaderCircle } from "lucide-react";
import styles from "./batch-list.module.css";

function zipFilename(disposition: string) {
  const encoded = /;\s*filename\*=UTF-8''([^;]+)/i.exec(disposition)?.[1];
  const plain = /;\s*filename="([A-Za-z0-9-]+\.zip)"/i.exec(disposition)?.[1];
  const name = encoded ? decodeURIComponent(encoded) : plain;
  if (!name || !/^[\p{L}\p{M}\p{N}-]+\.zip$/u.test(name)) throw new Error("Invalid ZIP filename");
  return name;
}

export function BatchZipDownload({ batchId }: { batchId: string }) {
  const inFlight = useRef(false);
  const [status, setStatus] = useState<"idle" | "pending" | "error">("idle");
  const pending = status === "pending";

  async function download(event: React.MouseEvent<HTMLButtonElement>) {
    if (inFlight.current || event.detail > 1) return;
    inFlight.current = true;
    setStatus("pending");

    try {
      const response = await fetch("/api/batches/" + encodeURIComponent(batchId) + "/pdf-zip");
      if (!response.ok || response.headers.get("content-type") !== "application/zip") {
        throw new Error("ZIP response failed");
      }
      const filename = zipFilename(response.headers.get("content-disposition") ?? "");
      const url = URL.createObjectURL(await response.blob());
      const link = document.createElement("a");
      try {
        link.href = url;
        link.download = filename;
        document.body.append(link);
        link.click();
      } finally {
        link.remove();
        // Give the browser time to start reading the download.
        setTimeout(() => URL.revokeObjectURL(url), 30_000);
      }
      setStatus("idle");
    } catch {
      setStatus("error");
    } finally {
      inFlight.current = false;
    }
  }

  return <div className={styles.download}>
    <button type="button" className={styles.downloadButton} disabled={pending} aria-busy={pending} onClick={download}>
      {pending ? <LoaderCircle className={styles.downloadSpinner} size={14} aria-hidden="true" /> : <Download size={14} aria-hidden="true" />}
      Descargar facturas ZIP
    </button>
    <p className={styles.downloadFeedback} role="status">{pending ? "Generando ZIP…" : ""}</p>
    {status === "error" && <p className={styles.downloadError} role="alert">No se pudo descargar el ZIP. Volvé a intentarlo.</p>}
  </div>;
}