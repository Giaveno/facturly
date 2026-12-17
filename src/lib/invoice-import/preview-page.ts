import type { InvoiceImportIssue } from "./contract";

export function previewPage<T extends { row: number }>(rows: T[], index: number, target?: number) {
  const size = 50;
  const pages = Math.max(1, Math.ceil(rows.length / size));
  const requested = target === undefined ? index : Math.floor(rows.findIndex(row => row.row === target) / size);
  const page = Math.max(0, Math.min(requested, pages - 1));
  return { page, pages, items: rows.slice(page * size, (page + 1) * size) };
}

export function issueText(issues: Pick<InvoiceImportIssue, "row" | "header" | "message">[]) {
  return issues.map(issue => (issue.row === null ? "Archivo" : "Fila " + issue.row) +
    (issue.header ? " · " + issue.header : "") + ": " + issue.message).join("\r\n");
}
