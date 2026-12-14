import { expect, it } from "vitest";
import { classifyReviewState, emptyReviewCounts, projectInvoiceStatus } from "./queue";

it("separates pending issuance from explicit queued and processing work", () => {
  expect(classifyReviewState("APPROVED", "CORRECTED")).toBe("ready");
  expect(classifyReviewState("QUEUED", "CORRECTED")).toBe("processing");
  expect(classifyReviewState("EMITTING", "CORRECTED")).toBe("processing");
  expect(emptyReviewCounts()).toEqual({ pending: 0, reviewed: 0, ready: 0, processing: 0, problems: 0, rejected: 0, history: 0 });
});
it("preserves receipt extraction, review, failure, rejection and canonical history queues", () => {
  expect(classifyReviewState("PENDING", "PENDING")).toBe("processing");
  expect(classifyReviewState("PENDING", "BLOCKED")).toBe("pending");
  expect(classifyReviewState("REVIEWED", "CORRECTED")).toBe("reviewed");
  expect(classifyReviewState("PENDING", "FAILED")).toBe("problems");
  expect(classifyReviewState("REJECTED", "CONFIDENT")).toBe("rejected");
  expect(classifyReviewState(projectInvoiceStatus("APPROVED", "aprobado"), "CORRECTED")).toBe("history");
  expect(classifyReviewState(projectInvoiceStatus("APPROVED", "incierto"), "CORRECTED")).toBe("problems");
});
