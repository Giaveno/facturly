import http from "node:http";
import https from "node:https";
import net from "node:net";
import tls from "node:tls";
import dgram from "node:dgram";
import dns from "node:dns";
import { syncBuiltinESMExports } from "node:module";

export function clearApplicationEnvironment(env: NodeJS.ProcessEnv): void {
  for (const key of Object.keys(env)) {
    if (/(DATABASE|SECRET|TOKEN|KEY|PASSWORD|CERT|ARCA|AFIP|GEMINI|INNGEST|AUTH|OCR|EMISSION|RECEIPT|STORAGE)/i.test(key)) {
      delete env[key];
    }
  }
}

function denyNetwork(): never {
  throw new Error("External network is disabled in offline tests");
}

clearApplicationEnvironment(process.env);
globalThis.fetch = async () => denyNetwork();
http.request = denyNetwork;
http.get = denyNetwork;
https.request = denyNetwork;
https.get = denyNetwork;
net.connect = denyNetwork;
net.createConnection = denyNetwork;
net.Socket.prototype.connect = denyNetwork;
tls.connect = denyNetwork;
dgram.createSocket = denyNetwork;
for (const target of [dns, dns.promises, dns.Resolver.prototype, dns.promises.Resolver.prototype]) {
  for (const method of [
    "lookup", "lookupService", "resolve", "resolve4", "resolve6", "resolveAny",
    "resolveCaa", "resolveCname", "resolveMx", "resolveNaptr", "resolveNs",
    "resolvePtr", "resolveSoa", "resolveSrv", "resolveTxt", "reverse",
  ]) {
    if (method in target) Object.defineProperty(target, method, { value: denyNetwork, configurable: true, writable: true });
  }
}
syncBuiltinESMExports();
