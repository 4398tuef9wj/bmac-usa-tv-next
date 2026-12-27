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
  // "No Commercials" streams. Off without NO_ADS=on.
  noAds: {
    on: process.env.NO_ADS === "on",
    max: Math.max(1, num("NO_ADS_MAX_CHANNELS", 3)), // channels at the same time
    vision: (process.env.NO_ADS_VISION_URL ?? "").replace(/\/$/, ""), // the picture model in vision/
    dir: process.env.NO_ADS_DIR || process.env.DATA_DIR || path.join(root, "data"),
    cover: process.env.NO_ADS_COVER || path.join(root, "server", "noads-cover"), // made by noads-images/render.sh
    url: (process.env.PUBLIC_URL ?? "").replace(/\/$/, ""), // address the players use, such as https://tv.example.com
    // These keep a ticker on screen during ads, so their logo says nothing.
    ticker: new Set(list("NO_ADS_TICKER", "ESPN,ESPNU,NFL Network").map((s) => s.toLowerCase())),
    // These mark every break in the playlist. Others only mark some.
    marked: new Set(list("NO_ADS_MARKED", "TNT,TBS,truTV").map((s) => s.toLowerCase())),
    // Nothing to hide here.
    skipGenres: new Set(list("NO_ADS_SKIP_GENRES", "Premium")),
    skipChannels: new Set(list("NO_ADS_SKIP_CHANNELS", "PBS,PBS Kids,TCM,QVC,C-SPAN").map((s) => s.toLowerCase())),
  },
  freshSeconds: num("FRESH_SECONDS", 120), // how long a check counts when a channel is opened
};
