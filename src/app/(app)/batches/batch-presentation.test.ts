import { describe, expect, it } from "vitest";
import { batchProgress, filterBatches } from "./batch-presentation";

const counts = { pending: 4, reviewed: 2, ready: 3, processing: 1, problems: 1, rejected: 2, history: 7 };

describe("batch presentation", () => {
  it("uses terminal and ready counts against the complete ticket total", () => {
    expect(batchProgress({ counts, ticketCount: 20 })).toEqual({ finished: 9, approved: 3, finishedWidth: 45, approvedWidth: 15 });
  });
  it("keeps legitimate empty progress at zero", () => {
    expect(batchProgress({ counts: { ...counts, history: 0, rejected: 0, ready: 0 }, ticketCount: 0 })).toEqual({ finished: 0, approved: 0, finishedWidth: 0, approvedWidth: 0 });
  });
  it("filters the entire supplied array without sorting or mutating it", () => {
    const batches = [{ id: "z", closed: false }, { id: "b", closed: true }, { id: "a", closed: false }];
    expect(filterBatches(batches, "all")).toEqual(batches);
    expect(filterBatches(batches, "open")).toEqual([batches[0], batches[2]]);
    expect(filterBatches(batches, "closed")).toEqual([batches[1]]);
    expect(batches.map(batch => batch.id)).toEqual(["z", "b", "a"]);
    expect(filterBatches([], "closed")).toEqual([]);
    expect(filterBatches(batches.filter(batch => !batch.closed), "closed")).toEqual([]);
  });
});
