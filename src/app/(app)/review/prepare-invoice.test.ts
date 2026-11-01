import { beforeEach, describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ headers: vi.fn(), session: vi.fn(), materialize: vi.fn() }));
vi.mock("next/headers", () => ({ headers: mocks.headers }));
vi.mock("@/lib/auth/session", () => ({ requireAccountantSession: mocks.session }));
vi.mock("@/lib/db/client", () => ({ getDb: () => ({}) }));
vi.mock("@/lib/review/workflow", () => ({ materializeInvoice: mocks.materialize }));
import { prepareReviewInvoice } from "./prepare-invoice";
const rowId = "00000000-0000-4000-8000-000000000000";
describe("explicit invoice preparation", () => {
  beforeEach(() => { vi.resetAllMocks(); mocks.headers.mockResolvedValue(new Headers()); mocks.session.mockResolvedValue({}); mocks.materialize.mockResolvedValue({ id: "invoice", status: "PENDING" }); });
  it("prepares only the requested row after authentication using the existing workflow", async () => {
    expect(await prepareReviewInvoice(rowId)).toBe("invoice");
    expect(mocks.materialize).toHaveBeenCalledExactlyOnceWith({}, rowId);
    expect(mocks.session).toHaveBeenCalledOnce();
  });
  it("rejects invalid IDs, unauthenticated calls and cross-origin calls without writes", async () => {
    await expect(prepareReviewInvoice("bad")).rejects.toThrow("Invalid row id");
    expect(mocks.materialize).not.toHaveBeenCalled();
    mocks.session.mockRejectedValueOnce(new Error("Authentication required"));
    await expect(prepareReviewInvoice(rowId)).rejects.toThrow("Authentication required");
    expect(mocks.materialize).not.toHaveBeenCalled();
    mocks.headers.mockResolvedValue(new Headers({ origin: "https://evil.invalid", host: "localhost" }));
    await expect(prepareReviewInvoice(rowId)).rejects.toThrow("Cross-origin request rejected");
    expect(mocks.materialize).not.toHaveBeenCalled();
  });
});
