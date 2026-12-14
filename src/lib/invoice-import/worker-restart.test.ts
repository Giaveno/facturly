import { spawnSync } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";

it("recovers a pending batch reservation after an abrupt worker exit without double issuance", async () => {
  const dir = await mkdtemp(join(tmpdir(), "facturly-worker-restart-"));
  try {
    const fixture = fileURLToPath(new URL("../../test-support/worker-restart.fixture.ts", import.meta.url));
    const run = (phase: "crash" | "resume") => {
      const { error, status, signal, stderr, stdout } = spawnSync(
        process.execPath, ["--import", "tsx", fixture, phase, dir],
        {
          encoding: "utf8", timeout: 40_000, windowsHide: true,
          env: {
            SystemRoot: process.env.SystemRoot, WINDIR: process.env.WINDIR,
            PATH: process.env.PATH, TEMP: dir, TMP: dir, TMPDIR: dir,
            NODE_ENV: "test", TSX_DISABLE_CACHE: "1",
          },
        },
      );
      if (error) throw error;
      expect(status, `${phase} (${signal ?? "no signal"}):\n${stderr}\n${stdout}`).toBe(phase === "crash" ? 73 : 0);
    };
    run("crash");
    run("resume");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}, 90_000);
