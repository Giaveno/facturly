import { describe, expect, it } from "vitest";
import http, { request } from "node:http";
import https from "node:https";
import net from "node:net";
import tls from "node:tls";
import dgram from "node:dgram";
import dns from "node:dns";
import { PGlite } from "@electric-sql/pglite";
import { clearApplicationEnvironment } from "./offline-setup";

const blocked = "External network is disabled in offline tests";

describe("offline test boundary", () => {
  it("removes inherited database configuration and application secrets without retaining values", () => {
    const env: NodeJS.ProcessEnv = {
      TEST_DATABASE_URL: "synthetic", DATABASE_URL: "synthetic", AES_KEY: "synthetic",
      AUTH_SECRET: "synthetic", GEMINI_API_KEY: "synthetic", INNGEST_SIGNING_KEY: "synthetic",
      ARCA_ENV: "production", ARCA_CERT_PATH: "synthetic", OCR_ADAPTER: "prod",
      PATH: "runtime-path", NODE_ENV: "test",
    };
    clearApplicationEnvironment(env);
    expect(env).toEqual({ PATH: "runtime-path", NODE_ENV: "test" });
    expect(process.env.TEST_DATABASE_URL).toBeUndefined();
    expect(process.env.DATABASE_URL).toBeUndefined();
  });

  it("denies fetch before dispatch", async () => {
    await expect(fetch("https://offline.invalid")).rejects.toThrow(blocked);
  });

  it("denies HTTP, HTTPS, TCP, TLS, UDP and DNS including named builtin imports", () => {
    const attempts = [
      () => http.request("http://offline.invalid"),
      () => request("http://offline.invalid"),
      () => http.get("http://offline.invalid"),
      () => https.request("https://offline.invalid"),
      () => https.get("https://offline.invalid"),
      () => net.connect(443, "offline.invalid"),
      () => net.createConnection(443, "offline.invalid"),
      () => new net.Socket().connect(443, "offline.invalid"),
      () => tls.connect(443, "offline.invalid"),
      () => dgram.createSocket("udp4"),
      () => dns.lookup("offline.invalid", () => {}),
      () => dns.promises.lookup("offline.invalid"),
      () => new dns.Resolver().resolve4("offline.invalid", () => {}),
      () => new dns.promises.Resolver().resolve4("offline.invalid"),
    ];
    for (const attempt of attempts) expect(attempt).toThrow(blocked);
  });

  it("allows an in-memory PGlite database without a network connection", async () => {
    const db = new PGlite();
    try {
      const result = await db.query<{ value: number }>("select 1::integer as value");
      expect(result.rows).toEqual([{ value: 1 }]);
    } finally {
      await db.close();
    }
  });
});
