import { X509Certificate } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

try {
  const dir = "facturly-arca";
  const names = readdirSync(dir).filter(name => /[.](crt|cer)$/i.test(name));
  if (!names.length) throw new Error();
  for (const name of names) {
    const cert = new X509Certificate(readFileSync(join(dir, name)));
    const now = Date.now();
    const expires = new Date(cert.validTo);
    const remaining = expires.getTime() - now;
    const date = expires.toLocaleDateString("es-AR", { timeZone: "America/Argentina/Buenos_Aires" });
    const status = now < cert.validFromDate.getTime() ? "Todavía no vigente"
      : remaining <= 0 ? "Vencido"
      : remaining <= 30 * 86400000 ? "Renovar pronto" : "Vigente";
    console.log(name + " · " + status + " · Vencimiento en Argentina " + date);
    if (status !== "Vigente") process.exitCode = 1;
  }
} catch {
  console.error("No se pudieron comprobar los certificados .crt o .cer de facturly-arca.");
  process.exitCode = 2;
}
