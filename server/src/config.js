import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const num = (name, fallback) => {
  const value = Number(process.env[name]);
  return process.env[name] && Number.isFinite(value) && value >= 0 ? value : fallback;
};
const list = (name, fallback) => (process.env[name] ?? fallback).split(",").map((s) => s.trim()).filter(Boolean);

export const config = {
  root,
  port: num("PORT", 7010),
  name: process.env.ADDON_NAME || "USA TV Next (Best Stream)",
  log: process.env.PLAYBACK_LOG === "on",
  dataDir: process.env.DATA_DIR || path.join(root, "data"),
  // Where the daily-refreshed channel files come from. Empty = only the files in this repo.
  upstream: (process.env.UPSTREAM_BASE ?? "https://raw.githubusercontent.com/yowmamasita/usa-tv-next/main").replace(/\/$/, ""),
  upstreamHours: num("UPSTREAM_REFRESH_HOURS", 6),
  // Extra M3U lists, matched to channels by exact name.
  playlists: list("EXTRA_PLAYLISTS", "https://iptv-org.github.io/iptv/countries/us.m3u"),
  hiddenGenres: new Set(list("HIDDEN_GENRES", "Latino")),
  hiddenChannels: new Set(list("HIDDEN_CHANNELS", "").map((s) => s.toLowerCase())),
  keep: num("KEEP_STREAMS", 5), // working links kept per channel
  tryMax: num("TRY_STREAMS", 30), // candidates tested per channel in one sweep
  concurrency: Math.max(1, num("PROBE_CONCURRENCY", 3)),
  sweepHours: num("SWEEP_HOURS", 3),
  freshSeconds: num("FRESH_SECONDS", 120), // how long a check counts when a channel is opened
};
