import { expect, it, vi } from "vitest";
import { createTestDb } from "@/test-support/test-db";
import { generateSelfSignedCert } from "@/test-support/pkcs7";
import { inspectCertificate } from "@/lib/credentials/pem";
import { deriveAesKey, encryptPrivateKey } from "@/lib/db/credentials";
import { DrizzleCredentialsRepository } from "@/lib/db/credentials-repository";
import { DrizzleTaCacheStore } from "@/lib/db/ta-cache-store";
import { clients, delegations } from "@/lib/db/schema";
import { checkClientPointsOfSale } from "@/lib/clients/points-of-sale";
import { listClients } from "@/lib/clients/clients";
import { WsfeClient } from "@/adapters/arca/wsfe";
import { buildArcaGateway } from "./gateway";
import { assertCurrentCertificate, IssuerIdentityError, requireRepresentedIssuer } from "./production-issuer";

it("checks the actual certificate and current delegation before accessing a shared WSFE ticket", async () => {
  const { db, close } = await createTestDb();
  try {
    const holder = "20123456786";
    const pair = generateSelfSignedCert("CUIT " + holder);
    const cert = inspectCertificate(pair.certPem);
    expect(cert.cuit).toBe(holder);
    expect(() => assertCurrentCertificate(cert, "replaced")).toThrow(IssuerIdentityError);
    expect(() => assertCurrentCertificate(cert, cert.fingerprint, Date.parse(cert.notAfter))).toThrow(IssuerIdentityError);
    expect(() => assertCurrentCertificate(cert, cert.fingerprint, Date.parse(cert.notBefore) - 1)).toThrow(IssuerIdentityError);
    const env = { ARCA_ENV: "production", EMISSIONS_ENABLED: "false", AES_KEY: "01".repeat(32) };
    vi.spyOn(DrizzleCredentialsRepository.prototype, "get").mockResolvedValue({
      certPem: pair.certPem, encryptedKey: encryptPrivateKey(pair.keyPem, deriveAesKey(env.AES_KEY)),
    });
    const ticket = vi.spyOn(DrizzleTaCacheStore.prototype, "get").mockResolvedValue({
      token: "test", sign: "test", issuedAt: Date.now(), expiresAt: Date.now() + 3600000,
    });
    const last = vi.spyOn(WsfeClient.prototype, "ultimoAutorizado").mockResolvedValue(1);
    const [issuer] = await db.insert(clients).values({
      cuit: "20329642330", razonSocial: "Simulación", condicionIva: "monotributista", ptoVta: 2,
    }).returning();
    const clientId = issuer!.id;
    const cuit = issuer!.cuit;
    const gateway = buildArcaGateway(db, env);
    const read = () => gateway.ultimoAutorizado(cuit, 2, 11);
    await expect(read()).rejects.toBeInstanceOf(IssuerIdentityError);
    await db.insert(delegations).values({ clientId, cuit: holder });
    expect((await listClients(db))[0]?.delegationEnabled).toBe(false);
    await expect(read()).rejects.toBeInstanceOf(IssuerIdentityError);
    await db.update(delegations).set({ cuit });
    for (const invalid of [null, "invalid", cuit]) {
      await expect(requireRepresentedIssuer(db, invalid, { clientId })).rejects.toBeInstanceOf(IssuerIdentityError);
    }
    await expect(gateway.ultimoAutorizado(cuit, 1, 11)).rejects.toBeInstanceOf(IssuerIdentityError);
    expect(ticket).not.toHaveBeenCalled();
    expect(await read()).toBe(1);
    expect(last).toHaveBeenCalledWith(expect.objectContaining({ cuit }), { ptoVta: 2, cbteTipo: 11 });
    await db.update(delegations).set({ enabled: false });
    await expect(read()).rejects.toBeInstanceOf(IssuerIdentityError);
    await expect(checkClientPointsOfSale(db, env, clientId, cert.fingerprint)).rejects.toMatchObject({ code: "issuer" });
    expect(ticket).toHaveBeenCalledTimes(1);
    expect(last).toHaveBeenCalledTimes(1);
  } finally {
    vi.restoreAllMocks();
    await close();
  }
});
