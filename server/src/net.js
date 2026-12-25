// The channel lists are untrusted input, so never let them point the server at the home network.
import dns from "node:dns/promises";
import net from "node:net";

const blocked = new net.BlockList();
for (const [address, prefix] of [
  ["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16],
  ["172.16.0.0", 12], ["192.0.0.0", 24], ["192.168.0.0", 16], ["198.18.0.0", 15], ["224.0.0.0", 3],
]) blocked.addSubnet(address, prefix, "ipv4");
for (const [address, prefix] of [["::", 127], ["fc00::", 7], ["fe80::", 10], ["ff00::", 8], ["64:ff9b::", 96]]) {
  blocked.addSubnet(address, prefix, "ipv6");
}

export function isPrivateAddress(address) {
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(address);
  if (mapped) address = mapped[1];
  const family = net.isIP(address);
  if (!family) return true;
  return blocked.check(address, family === 6 ? "ipv6" : "ipv4");
}

const cache = new Map();
export async function assertPublic(url) {
  const parsed = new URL(url);
  if (parsed.username || parsed.password) throw new Error("links with a password are not allowed");
  if (!/^https?:$/.test(parsed.protocol)) throw new Error("only http and https links are allowed");
  const host = parsed.hostname.replace(/^\[|\]$/g, "");
  const hit = cache.get(host);
  if (hit && hit.until > Date.now()) {
    if (hit.bad) throw new Error("private address");
    return;
  }
  const addresses = net.isIP(host) ? [{ address: host }] : await dns.lookup(host, { all: true });
  const bad = !addresses.length || addresses.some((a) => isPrivateAddress(a.address));
  if (cache.size > 5000) cache.clear();
  cache.set(host, { bad, until: Date.now() + 60_000 });
  if (bad) throw new Error("private address");
}

/** GET with a time limit, a size limit and every redirect checked. */
export async function get(url, { timeout = 6000, limit = 2_000_000, headers = {}, partial = false, enough } = {}) {
  const signal = AbortSignal.timeout(timeout);
  for (let hop = 0; hop < 6; hop++) {
    await assertPublic(url);
    const res = await fetch(url, { redirect: "manual", signal, headers: { "user-agent": USER_AGENT, ...headers } });
    if (res.status >= 300 && res.status < 400 && res.headers.get("location")) {
      await res.body?.cancel();
      url = new URL(res.headers.get("location"), url).href;
      continue;
    }
    if (!res.ok) {
      await res.body?.cancel();
      throw new Error(`HTTP ${res.status}`);
    }
    const chunks = [];
    let size = 0;
    for await (const chunk of res.body ?? []) {
      chunks.push(chunk);
      size += chunk.length;
      if (enough?.(chunks[0], size)) break;
      if (size >= limit) {
        if (partial) break;
        throw new Error("response too large");
      }
    }
    return { url, headers: res.headers, body: Buffer.concat(chunks) };
  }
  throw new Error("too many redirects");
}

export const USER_AGENT =
  "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36";
