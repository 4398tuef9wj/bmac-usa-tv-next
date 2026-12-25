import fs from "node:fs/promises";
import path from "node:path";
import { config } from "./config.js";
import { get } from "./net.js";

export const normalize = (name) =>
  (name || "").toLowerCase().replace(/&/g, "and").replace(/\([^)]*\)|\[[^\]]*\]/g, "").replace(/[^a-z0-9]/g, "");

// Names other lists use for the same station.
const ALIASES = {
  foxnewschannel: "foxnews", foxbusinessnetwork: "foxbusiness", cbssportsnetworkusa: "cbssportsnetwork",
  disneyjunior: "disneyjr", discoveryscience: "sciencechannel", iontv: "ion",
  e: "eentertainmenttelevision", ownoprahwinfreynetwork: "oprahwinfreynetwork",
  foxsports1: "fs1", foxsports2: "fs2", msnow: "msnbc", eentertainment: "eentertainmenttelevision",
  own: "oprahwinfreynetwork", cspan: "cspan1", espnsecnetwork: "secnetwork",
  chicagosportsnetworkchsn: "chicagosportsnetwork", lifetimemovies: "lifetimemovienetwork", lmn: "lifetimemovienetwork",
  ae: "aande", natgeo: "nationalgeographic", natgeowild: "nationalgeographicwild",
};
export const key = (name) => {
  // "HBO East", "Freeform West HD" -> the station's own name.
  const n = normalize((name || "").replace(/(\S)(?:\s+(?:east|west|hd|\d{3,4}p|\([^)]*\)|\[[^\]]*\]))+\s*$/i, "$1"));
  return ALIASES[n] ?? n;
};

export function parsePlaylist(text) {
  const entries = [];
  let info = null;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (line.startsWith("#EXTINF")) {
      info = { name: line.slice(line.lastIndexOf(",") + 1).trim(), tvg: /tvg-id="([^"]*)"/.exec(line)?.[1] ?? "", logo: /tvg-logo="(https:[^"]*)"/.exec(line)?.[1], headers: /http-(?:user-agent|referrer)=/i.test(line) };
    } else if (/^#EXTVLCOPT:http-(?:user-agent|referrer)/i.test(line) && info) {
      info.headers = true;
    } else if (/^https?:\/\//i.test(line)) {
      // Links that need special headers cannot be copied into another player.
      if (info && !info.headers) entries.push({ name: info.name, tvg: info.tvg, logo: info.logo, url: line });
      info = null;
    }
  }
  return entries;
}

const readLocal = async (file) => JSON.parse(await fs.readFile(path.join(config.root, file), "utf8"));
const readUpstream = async (file) =>
  JSON.parse((await get(`${config.upstream}/${file}`, { timeout: 20_000, limit: 30_000_000 })).body.toString("utf8"));

async function pool(items, size, work) {
  const queue = [...items];
  await Promise.all(Array.from({ length: size }, async () => {
    while (queue.length) await work(queue.shift());
  }));
}

function toChannel(meta) {
  return {
    id: meta.id,
    name: meta.name.replace(/\s+/g, " ").trim(),
    genre: meta.genre || meta.genres?.[0] || "Other",
    logo: meta.logo, poster: meta.poster, background: meta.background,
    candidates: [],
  };
}

/** Load the channel list. A broken or half-downloaded update is refused, so the last good list stays. */
export async function loadChannels({ upstream = Boolean(config.upstream) } = {}) {
  const read = upstream ? readUpstream : readLocal;
  const { metas } = await read("catalog/tv/all.json");
  if (!Array.isArray(metas) || metas.length < 20) throw new Error("channel list looks incomplete");
  const channels = new Map();
  for (const meta of metas) {
    if (!/^ustv-[a-z0-9-]+$/.test(meta?.id ?? "") || typeof meta.name !== "string") continue;
    const channel = toChannel(meta);
    if (config.hiddenGenres.has(channel.genre) || config.hiddenChannels.has(channel.name.toLowerCase())) continue;
    channels.set(channel.id, channel);
  }
  let failed = 0;
  await pool(channels.values(), 8, async (channel) => {
    try {
      const { streams } = await read(`stream/tv/${channel.id}.json`);
      for (const s of streams ?? []) add(channel, s.url, !/unverified/i.test(s.description || ""), "usa-tv-next");
    } catch {
      failed++;
    }
  });
  if (failed > channels.size / 4) throw new Error(`${failed} channel files could not be read`);

  const fixes = await readLocal("server/fixes.json");
  const names = new Set([...channels.values()].map((c) => key(c.name)));
  for (const { name, genre } of fixes.added) {
    if (names.has(key(name)) || config.hiddenGenres.has(genre) || config.hiddenChannels.has(name.toLowerCase())) continue;
    const id = `ustv-x-${normalize(name)}`;
    channels.set(id, { id, name, genre, candidates: [] });
  }

  for (const channel of channels.values()) channel.localNews = fixes.localNews.includes(channel.name);

  const byName = new Map([...channels.values()].map((c) => [key(c.name), c]));
  for (const url of config.playlists) {
    try {
      const { body } = await get(url, { timeout: 30_000, limit: 20_000_000 });
      for (const entry of parsePlaylist(body.toString("utf8"))) {
        const channel = byName.get(key(entry.name));
        if (!channel || foreign(entry)) continue;
        channel.logo ??= entry.logo;
        add(channel, entry.url, /\.us(?:@|$)/i.test(entry.tvg), "playlist", nationalFeed(entry.tvg));
      }
    } catch (error) {
      console.warn(`extra playlist skipped: ${error.message}`);
    }
  }
  for (const channel of channels.values()) {
    const blocked = new Set((fixes.blocked[channel.name] ?? []).map(feedKey));
    channel.candidates = channel.candidates.filter((c) => !blocked.has(c.feed));
  }
  return channels;
}

/** "CNN.us@SD" is the channel itself. "ABC.us@KSTPTV" is one local station, often only its news loop. */
export function nationalFeed(tvg) {
  return /\.us(?:@(?:east|west|sd|hd|us))?$/i.test(tvg);
}

function foreign({ tvg, name }) {
  const country = /\.([a-z]{2})(?:@|$)/i.exec(tvg)?.[1]?.toLowerCase();
  return (country && country !== "us") || /latin|español|spanish|@(?:es|mx|latam)/i.test(`${name} ${tvg}`);
}

/** The same feed is often listed many times with only different advertising settings. */
export function feedKey(url) {
  const parsed = new URL(url);
  for (const name of [...parsed.searchParams.keys()]) if (/^ads?[._]/i.test(name)) parsed.searchParams.delete(name);
  return parsed.href.replace(/^http:/, "https:");
}

// The original list also carries Samsung TV channels from other countries (INBD… = India, AT… = Austria).
const FOREIGN_FEED = /\/stvp-(?!US)[A-Z]{2}/;

export function add(channel, url, verified, source, national = false) {
  if (!/^https?:\/\//i.test(url || "") || !URL.canParse(url) || FOREIGN_FEED.test(url)) return;
  const feed = feedKey(url);
  const same = channel.candidates.find((c) => c.feed === feed);
  if (same) {
    same.verified ||= verified;
    same.national ||= national;
    return;
  }
  channel.candidates.push({ url, feed, verified, national, source, order: channel.candidates.length });
}
