import { isUuid } from "@/lib/upload/guard";
import { reviewQueues, type ReviewQueue } from "./queue";
export type ReviewSearchParams = Record<string, string | string[] | undefined>;
export interface ReviewQuery {
  page: number;
  status: ReviewQueue;
  q: string;
  company: string;
  batch: string;
  from: string;
  to: string;
  ticket: string;
  selected: string;
  invalid: boolean;
}
export const REVIEW_PAGE_SIZE = 25;
const scalar = (value: string | string[] | undefined) => typeof value === "string" ? value : "";
function date(value: string): string {
  return /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value ? value : "";
}
export function parseReviewQuery(params: ReviewSearchParams): ReviewQuery {
  const page = Number(scalar(params.page));
  const status = scalar(params.status);
  const company = scalar(params.company);
  const batch = scalar(params.batch);
  const ticket = scalar(params.ticket);
  const selected = scalar(params.selected);
  const from = date(scalar(params.from));
  const to = date(scalar(params.to));
  return { page: Number.isSafeInteger(page) && page > 0 ? page : 1, status: reviewQueues.find(queue => queue === status) ?? "pending", q: scalar(params.q).trim().slice(0, 200), company, batch, from, to, ticket, selected, invalid: [company, batch, ticket, selected].some(id => id !== "" && !isUuid(id)) || !!(from && to && from > to) };
}
export function reviewHref(query: ReviewQuery, changes: Partial<ReviewQuery> = {}): string {
  const next = { ...query, ...changes };
  const params = new URLSearchParams();
  for (const key of ["q", "company", "batch", "from", "to", "ticket", "selected"] as const) if (next[key]) params.set(key, next[key]);
  params.set("status", next.status);
  params.set("page", String(next.page));
  return `/review?${params}`;
}
