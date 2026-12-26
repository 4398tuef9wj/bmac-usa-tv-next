import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { config } from "../config.js";

// Learned station logos and whether the feed marks its breaks, one entry per feed. A feed is known by a hash: no links are stored.
const file = path.join(config.dataDir, "logos.json");
const MAX_FEEDS = 300;
const MAX_PIXELS = 1500;
let feeds = null;

const id = (channel, url) => crypto.createHash("sha256").update(`${channel} ${url}`).digest("hex").slice(0, 24);

function all() {
  if (!feeds) {
    try { feeds = new Map(JSON.parse(fs.readFileSync(file, "utf8"))); } catch { feeds = new Map(); }
  }
  return feeds;
}

export const load = (channel, url) => all().get(id(channel, url)) ?? { logos: [], marked: false };

export function save(channel, url, { logos, marked }) {
  const keep = logos.filter((logo) => logo.mask.length <= MAX_PIXELS);
  if (!keep.length && !marked) return;
  const key = id(channel, url);
  all().delete(key); // newest last
  all().set(key, { logos: keep, marked: Boolean(marked) });
  while (feeds.size > MAX_FEEDS) feeds.delete(feeds.keys().next().value);
  try {
    fs.writeFileSync(`${file}.tmp`, JSON.stringify([...feeds]));
    fs.renameSync(`${file}.tmp`, file);
  } catch (error) {
    console.warn(`logos not saved: ${error.message}`);
  }
}
