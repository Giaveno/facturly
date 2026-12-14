// Only the opt-in Inngest rehearsal uses this setup. No real credentials or
// provider traffic, and no fallback to the operator's local server.
import net from "node:net";
import dns from "node:dns";
import { syncBuiltinESMExports } from "node:module";

const nativeFetch = globalThis.fetch;
const nativeConnect = net.Socket.prototype.connect;
const nativeLookup = dns.lookup;
const allowedPorts = new Set<number>();

export function allowRehearsalPort(port: number) {
  if (!Number.isInteger(port) || port < 1024 || port > 65535 || [3000, 8288, 8289, 50052, 50053].includes(port)) {
    throw new Error("Rehearsal requires a dedicated loopback port");
  }
  allowedPorts.add(port);
}

// Apply the repository's ordinary offline guards before restoring only the
// narrow socket and Fetch paths necessary for the owned listening ports.
await import("./offline-setup");
globalThis.fetch = async (input, init) => {
  const url = new URL(input instanceof Request ? input.url : String(input));
  if (url.protocol !== "http:" || url.hostname !== "127.0.0.1" || !allowedPorts.has(Number(url.port))) {
    throw new Error("Rehearsal refuses HTTP outside its owned loopback ports");
  }
  return nativeFetch(input, { ...init, redirect: "error" });
};
const guardedConnect = function (this: net.Socket, ...args: unknown[]) {
  const first = Array.isArray(args[0]) ? args[0][0] : args[0];
  if (!first || typeof first !== "object" || !("host" in first) || first.host !== "127.0.0.1" ||
    !("port" in first) || !allowedPorts.has(Number(first.port)) || "path" in first && first.path) {
    throw new Error("Rehearsal refuses TCP outside its owned loopback ports");
  }
  return Reflect.apply(nativeConnect, this, args);
};
net.Socket.prototype.connect = guardedConnect as typeof net.Socket.prototype.connect;
net.connect = net.createConnection = ((...args: unknown[]) =>
  Reflect.apply(guardedConnect, new net.Socket(), args)) as typeof net.connect;
// net.Server.listen invokes lookup even with an already numeric IPv4 address.
dns.lookup = ((host: string, ...args: unknown[]) => {
  if (host !== "127.0.0.1") throw new Error("Rehearsal refuses DNS");
  return Reflect.apply(nativeLookup, dns, [host, ...args]);
}) as typeof dns.lookup;
syncBuiltinESMExports();
