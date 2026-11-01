import { expect, it, vi } from "vitest";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
const fault = vi.hoisted(() => ({ write: false, remove: false }));
vi.mock("node:fs/promises", async original => {
  const actual = await original<typeof import("node:fs/promises")>();
  return {
    ...actual,
    open: async (...args: Parameters<typeof actual.open>) => {
      const file = await actual.open(...args);
      if (fault.write) vi.spyOn(file, "writeFile").mockRejectedValue(new Error("Synthetic disk write failure"));
      return file;
    },
    rm: async (...args: Parameters<typeof actual.rm>) => {
      if (fault.remove && String(args[0]).endsWith(".jpg")) throw new Error("Synthetic unlink failure");
      return actual.rm(...args);
    },
  };
});
import { LocalReceiptStorage, ReceiptStorageWriteError } from "./local-receipt-storage";
it("removes only its exclusively owned file after a disk write failure", async () => {
  const root = await mkdtemp(join(tmpdir(), "facturly-write-failure-"));
  try {
    const storage = new LocalReceiptStorage(root);
    const shared = "550e8400-e29b-41d4-a716-446655440000.jpg";
    const owned = "550e8400-e29b-41d4-a716-446655440001.jpg";
    await storage.put(shared, new Uint8Array([1]), "image/jpeg");
    fault.write = true;
    await expect(storage.put(owned, new Uint8Array([2]), "image/jpeg")).rejects.toThrow("Synthetic disk write failure");
    expect(await readdir(root)).toEqual([shared]);
    expect([...await storage.get(shared)]).toEqual([1]);
    fault.remove = true;
    await expect(storage.put(owned, new Uint8Array([2]), "image/jpeg")).rejects.toMatchObject(new ReceiptStorageWriteError(owned));
  } finally { fault.write = false; fault.remove = false; await rm(root, { recursive: true, force: true }); }
});
