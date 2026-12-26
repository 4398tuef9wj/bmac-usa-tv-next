import fs from "node:fs";
import http from "node:http";
import { config } from "./config.js";
import { key } from "./channels.js";
import { host, log } from "./log.js";
import { noAdsEntry, noAdsPlaylist } from "./noads/session.js";
import { isMain, label } from "./rank.js";

const escape = (s) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

export function createApp(state) {
  const { health } = state;

  const visible = (channel) => health.working(channel).length > 0 || (!health.swept.has(channel.id) && channel.candidates.length > 0);

  const { noAds } = config;
  const canHide = (channel) => noAds.on && !noAds.skipGenres.has(channel.genre) && !noAds.skipChannels.has(channel.name.toLowerCase());
  // Only links the server can cut: H.264 in a playlist.
  const cuttable = (list) => list.filter(({ health: h }) => h.type === "hls" && h.codec === "h264" && !h.separateAudio).map(({ candidate }) => ({ url: candidate.url }));

  async function playNoAds(channel) {
    const mode = noAds.marked.has(channel.name.toLowerCase()) ? "marked" : noAds.ticker.has(channel.name.toLowerCase()) ? "ticker" : channel.genre === "Sports" ? "sports" : "logo";
    const text = await noAdsPlaylist({ id: channel.id, mode }, async () => cuttable(await health.live(channel))).catch(() => null);
    if (text) return { text, type: "application/vnd.apple.mpegurl" };
    const [best] = await health.live(channel);
    return best ? { location: best.candidate.url } : { status: 503, json: { error: "No working stream right now" } };
  }

  async function streams(channel, base) {
    const began = Date.now();
    const live = await health.live(channel);
    log(live.length ? "channel_opened" : "no_working_stream", {
      channel: channel.id, links: live.length, tried: channel.candidates.length, ms: Date.now() - began,
      best: live[0] && host(live[0].candidate.url), quality: live[0] && label(live[0].candidate, live[0].health, channel),
    });
    const list = live.map(({ candidate, health: h }, i) => ({
      name: i === 0 ? "⭐ Best Stream" : `Backup ${i}`,
      description: label(candidate, h, channel),
      url: candidate.url,
      behaviorHints: { notWebReady: true },
    }));
    const [clean] = live.filter((item) => cuttable([item]).length);
    if (base && clean && canHide(channel)) {
      list.unshift({
        name: "⭐ Best Stream w/ No Commercials",
        description: `${label(clean.candidate, clean.health, channel)} · Up to 45 s behind live`,
        url: `${base}/noads/${encodeURIComponent(channel.id)}.m3u8`,
        behaviorHints: { notWebReady: true },
      });
    }
    return list;
  }

  // "ABC (Local News)" until a feed of the network itself works.
  const title = (c) => (c.localNews && !health.working(c).some((w) => isMain(w.candidate)) ? `${c.name} (Local News)` : c.name);

  const preview = (c) => ({
    id: c.id, type: "tv", name: title(c), genres: [c.genre], posterShape: "square",
    logo: c.logo, poster: c.poster || c.logo, background: c.background,
    description: `${c.genre} · Live TV`,
  });

  const channels = () => [...state.channels.values()];

  function manifest() {
    const genres = [...new Set(channels().filter(visible).map((c) => c.genre))];
    return {
      id: "community.usa-tv-next.best-stream",
      version: "1.0.0",
      name: config.name,
      description: "Live US TV in English. Links are tested on your own server and dead ones are hidden.",
      logo: "https://raw.githubusercontent.com/yowmamasita/usa-tv-next/main/public/logo.png",
      resources: ["catalog", "meta", "stream"], types: ["tv"], idPrefixes: ["ustv-"],
      catalogs: [{
        type: "tv", id: "usa-tv", name: "USA TV",
        extra: [{ name: "genre", isRequired: false, options: genres }, { name: "search", isRequired: false }, { name: "skip", isRequired: false }],
      }],
    };
  }

  function catalog(extra) {
    let list = channels().filter(visible);
    if (extra.genre) list = list.filter((c) => c.genre === extra.genre);
    if (extra.search) {
      const wanted = key(extra.search);
      list = wanted ? list.filter((c) => key(c.name).includes(wanted)) : [];
    }
    const skip = Math.max(0, parseInt(extra.skip, 10) || 0);
    return { metas: list.slice(skip, skip + 200).map((c) => preview(c)) };
  }

  function page() {
    const rows = channels().filter(visible).map((c) => {
      const best = health.working(c)[0];
      return `<li><a href="/best/${escape(c.id)}">${escape(title(c))}</a> <small>${escape(best ? label(best.candidate, best.health, c) : "checked when opened")}</small></li>`;
    });
    return `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>USA TV Next</title>
<style>body{font:17px/1.5 system-ui;max-width:42rem;margin:2rem auto;padding:0 1rem;background:#14161a;color:#eee}a{color:#8cc4ff}small{color:#aaa;display:block}li{margin:.5rem 0}</style>
<h1>USA TV Next</h1><p>${rows.length} channels are available. Tap one to open its best working stream.</p>
<p>Add to Nuvio or Stremio: this address followed by <code>/manifest.json</code></p><ul>${rows.join("")}</ul></html>`;
  }

  const find = (id) => state.channels.get(id);

  async function route(url, base) {
    const parts = url.pathname.split("/").filter(Boolean).map(decodeURIComponent);
    const last = parts.length ? parts.length - 1 : 0;
    const file = (parts[last] ?? "").replace(/\.json$/, "");
    if (!parts.length) return { html: page() };
    if (url.pathname === "/manifest.json") return { json: manifest(), age: 300 };
    if (url.pathname === "/health") {
      const list = channels();
      return { json: { ok: list.length > 0, channels: list.length, playing: list.filter((c) => health.working(c).length).length, tested: health.swept.size, updated: state.updated } };
    }
    if (parts[0] === "catalog" && parts[1] === "tv" && parts[2]?.replace(/\.json$/, "") === "usa-tv") {
      // Split the raw path: a decoded value may itself contain "&".
      const raw = url.pathname.split("/").filter(Boolean)[3]?.replace(/\.json$/, "") ?? "";
      return { json: catalog(Object.fromEntries(new URLSearchParams(raw.replace(/\+/g, "%2B")))), age: 300 };
    }
    if (parts[0] === "meta" && parts[1] === "tv" && find(file)) return { json: { meta: preview(find(file)) }, age: 300 };
    if (parts[0] === "stream" && parts[1] === "tv") return { json: { streams: find(file) ? await streams(find(file), base) : [] } };
    if (parts[0] === "best" && find(parts[1])) {
      const [best] = await streams(find(parts[1]));
      return best ? { location: best.url } : { status: 503, json: { error: "No working stream right now" } };
    }
    if (noAds.on && parts[0] === "noads" && parts.length === 2) {
      const channel = find(parts[1].replace(/\.m3u8$/, ""));
      if (channel && canHide(channel)) return playNoAds(channel);
    }
    if (noAds.on && parts[0] === "noads" && parts.length === 3) {
      const number = /^(\d{1,12})\.ts$/.exec(parts[2]);
      const entry = number && noAdsEntry(parts[1], Number(number[1]));
      if (entry) return { entry };
    }
    return { status: 404, json: { error: "Not found" } };
  }

  function sendPart(req, res, entry) {
    fs.stat(entry.file, (error, stat) => {
      if (error) return res.writeHead(404).end();
      const end = entry.end === null ? stat.size : entry.end;
      const tables = entry.tables ?? Buffer.alloc(0);
      res.writeHead(200, { "content-type": "video/mp2t", "cache-control": "public, max-age=120", "content-length": tables.length + end - entry.start });
      if (req.method === "HEAD") return res.end();
      if (tables.length) res.write(tables);
      const file = fs.createReadStream(entry.file, { start: entry.start, end: end - 1 });
      file.on("error", () => res.destroy());
      res.on("close", () => file.destroy());
      return file.pipe(res);
    });
  }

  const server = http.createServer(async (req, res) => {
    res.setHeader("access-control-allow-origin", "*");
    res.setHeader("access-control-allow-headers", "*");
    res.setHeader("x-content-type-options", "nosniff");
    if (req.method === "OPTIONS") return res.writeHead(204).end();
    if (req.method !== "GET" && req.method !== "HEAD") return res.writeHead(405).end();
    try {
      const base = noAds.url || (/^[\w.:-]+$/.test(req.headers.host ?? "") ? `http://${req.headers.host}` : "");
      const out = await route(new URL(req.url, "http://localhost"), base);
      if (out.entry) return sendPart(req, res, out.entry);
      if (out.location) return res.writeHead(302, { location: out.location, "cache-control": "no-store" }).end();
      res.writeHead(out.status ?? 200, {
        "content-type": out.type ?? (out.html ? "text/html; charset=utf-8" : "application/json; charset=utf-8"),
        "cache-control": out.age ? `max-age=${out.age}` : "no-store",
      });
      res.end(req.method === "HEAD" ? undefined : out.text ?? out.html ?? JSON.stringify(out.json));
    } catch (error) {
      const bad = error instanceof URIError || error.code === "ERR_INVALID_URL";
      if (!bad) {
        console.error("request failed:", error.message);
        log("error", { reason: String(error.message).replace(/https?:\S+/g, "").slice(0, 160) });
      }
      res.writeHead(bad ? 400 : 500, { "content-type": "application/json" }).end(JSON.stringify({ error: bad ? "Bad request" : "Something went wrong" }));
    }
  });
  // Players ask for the next piece on the same connection, up to ten seconds later.
  server.keepAliveTimeout = 75_000;
  return server;
}
