import type { listBatches } from "@/lib/batches/batches";

export type BatchFilter = "all" | "open" | "closed";
type Batch = Awaited<ReturnType<typeof listBatches>>[number];

export const batchFilters: { value: BatchFilter; label: string }[] = [
  { value: "all", label: "Todos los lotes" },
  { value: "open", label: "Abiertos" },
  { value: "closed", label: "Cerrados" },
];

export function filterBatches<T extends { closed: boolean }>(batches: T[], filter: BatchFilter): T[] {
  return batches.filter(batch => filter === "all" || (filter === "closed" ? batch.closed : !batch.closed));
}

export function batchProgress(batch: Pick<Batch, "counts" | "ticketCount">) {
  const finished = batch.counts.history + batch.counts.rejected;
  const approved = batch.counts.ready;
  return {
    finished,
    approved,
    finishedWidth: batch.ticketCount === 0 ? 0 : finished / batch.ticketCount * 100,
    approvedWidth: batch.ticketCount === 0 ? 0 : approved / batch.ticketCount * 100,
  };
}
