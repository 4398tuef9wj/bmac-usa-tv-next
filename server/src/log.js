import fs from "node:fs";
import path from "node:path";
import { config } from "./config.js";

// Playback events as JSON lines in <data>/logs, one file a day, kept 7 days.
// Holds host names only: no stream links, tokens or viewer addresses.
const KEEP = 7;
const MAX_BYTES = 10 * 1024 * 1024;
const dir = path.join(config.dataDir, "logs");
let current = "";

export const host = (url) => { try { return new URL(url).host; } catch { return undefined; } };

export function log(event, data = {}) {
  if (!config.log) return;
  const now = new Date().toISOString();
  const file = path.join(dir, `playback-${now.slice(0, 10)}.jsonl`);
  try {
    if (file !== current) {
      fs.mkdirSync(dir, { recursive: true });
      current = file;
      for (const old of fs.readdirSync(dir).filter((f) => /^playback-[\d-]+\.jsonl$/.test(f)).sort().slice(0, -KEEP)) fs.rmSync(path.join(dir, old), { force: true });
    }
    if (fs.existsSync(file) && fs.statSync(file).size > MAX_BYTES) return;
    fs.appendFile(file, JSON.stringify({ t: now, event, ...data }) + "\n", () => {});
  } catch {
    // Logging must never stop playback.
  }
}
