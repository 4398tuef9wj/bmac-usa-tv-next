import { createDecipheriv } from "node:crypto";
import { get } from "./net.js";

const attr = (line, name) => new RegExp(`(?:^|[:,])${name}=(?:"([^"]*)"|([^,]*))`).exec(line)?.slice(1).find((v) => v !== undefined);

export function parseMaster(text, base) {
  const lines = text.split(/\r?\n/).map((l) => l.trim());
  const variants = [];
  const audio = [];
  lines.forEach((line, i) => {
    if (line.startsWith("#EXT-X-STREAM-INF:")) {
      const uri = lines.slice(i + 1).find((l) => l && !l.startsWith("#"));
      if (!uri) return;
      const [width, height] = (attr(line, "RESOLUTION") || "").split("x").map(Number);
      variants.push({ url: new URL(uri, base).href, bandwidth: Number(attr(line, "BANDWIDTH")) || 0, width: width || 0, height: height || 0 });
    } else if (line.startsWith("#EXT-X-MEDIA:") && attr(line, "TYPE") === "AUDIO") {
      audio.push((attr(line, "LANGUAGE") || "").toLowerCase());
    }
  });
  return { variants, audio };
}

export function parseMedia(text, base) {
  const segments = [];
  let duration = 0;
  let cue = null;
  let discontinuity = false;
  let map = "";
  let key = null;
  let sequence = Number(/^#EXT-X-MEDIA-SEQUENCE:(\d+)/m.exec(text)?.[1] ?? 0);
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (line.startsWith("#EXTINF:")) duration = parseFloat(line.slice(8)) || 0;
    else if (line === "#EXT-X-DISCONTINUITY") discontinuity = true;
    else if (line.startsWith("#EXT-X-CUE-OUT-CONT")) cue = { type: "cont" };
    else if (line.startsWith("#EXT-X-CUE-OUT")) cue = { type: "out", seconds: parseFloat(/[\d.]+/.exec(line.slice(14))?.[0]) || 0 };
    else if (line.startsWith("#EXT-X-CUE-IN")) cue = { type: "in" };
    else if (line.startsWith("#EXT-X-MAP:")) map = attr(line, "URI") || "";
    else if (line.startsWith("#EXT-X-KEY:")) {
      key = attr(line, "METHOD") === "AES-128" ? { url: new URL(attr(line, "URI"), base).href, iv: attr(line, "IV") } : null;
    } else if (line && !line.startsWith("#")) {
      segments.push({ url: new URL(line, base).href, duration, key, cue, discontinuity, sequence: sequence++ });
      duration = 0;
      cue = null;
      discontinuity = false;
    }
  }
  return {
    segments,
    map: map && new URL(map, base).href,
    ended: /^#EXT-X-ENDLIST/m.test(text),
    drm: /^#EXT-X-(?:SESSION-)?KEY:.*(?:SAMPLE-AES|widevine|playready|com\.apple)/im.test(text),
  };
}

export async function decrypt(body, { key, sequence }, options) {
  const secret = (await get(key.url, options)).body;
  const iv = key.iv ? Buffer.from(key.iv.replace(/^0x/i, "").padStart(32, "0"), "hex") : Buffer.alloc(16);
  if (!key.iv) iv.writeUInt32BE(sequence, 12);
  const decipher = createDecipheriv("aes-128-cbc", secret, iv).setAutoPadding(false);
  return decipher.update(body.subarray(0, body.length - (body.length % 16)));
}

/**
 * Check that a link is live: playlist, best quality, newest segment.
 * Throws with the reason when it is not. With `sample` it also returns that many bytes of video.
 */
export async function checkLive(url, { timeout = 6000, sample = 0 } = {}) {
  const started = Date.now();
  // A plain stream never ends, so stop as soon as there is enough of it.
  const enough = (first, size) => first[0] === 0x47 && size > Math.max(400, sample);
  let res = await get(url, { timeout, limit: 2_000_000, partial: true, enough });
  const cors = res.headers.get("access-control-allow-origin") === "*";
  let text = res.body.toString("utf8");
  if (!text.trimStart().startsWith("#EXTM3U")) {
    // MPEG-TS starts with the 0x47 sync byte, then repeats it every 188 bytes.
    if (res.body[0] === 0x47 && res.body[188] === 0x47) {
      return { type: "ts", height: 0, audio: [], cors, ms: Date.now() - started, clip: sample ? res.body : undefined };
    }
    throw new Error("not a video playlist");
  }
  let height = 0;
  let audio = [];
  if (text.includes("#EXT-X-STREAM-INF")) {
    const master = parseMaster(text, res.url);
    const best = master.variants.toSorted((a, b) => b.height - a.height || b.bandwidth - a.bandwidth)[0];
    if (!best) throw new Error("empty playlist");
    height = best.height;
    audio = master.audio;
    res = await get(best.url, { timeout });
    text = res.body.toString("utf8");
  }
  const media = parseMedia(text, res.url);
  if (media.drm) throw new Error("copy-protected");
  if (media.ended) throw new Error("a recording, not live TV");
  const last = media.segments.at(-1);
  if (!last) throw new Error("no video segments");
  if (/takedown|\bslates?_/i.test(last.url)) throw new Error("only shows a goodbye message");
  const segment = await get(last.url, { timeout, limit: sample || 20_000, partial: true });
  const ms = Date.now() - started;
  if (segment.body.length < 500) throw new Error("empty video segment");
  if (/^\s*(?:<!doctype|<html|\{)/i.test(segment.body.subarray(0, 40).toString("latin1"))) throw new Error("segment is a web page");
  let clip;
  let earlier;
  if (sample) {
    const map = media.map ? (await get(media.map, { timeout })).body : Buffer.alloc(0);
    const playable = async (body, part) => Buffer.concat([map, part.key ? await decrypt(body, part, { timeout }) : body]);
    clip = await playable(segment.body, last);
    // The oldest piece still offered, to compare pictures some seconds apart.
    const first = media.segments[0];
    const gap = media.segments.slice(0, -1).reduce((sum, part) => sum + part.duration, 0);
    if (gap >= 8) {
      earlier = await get(first.url, { timeout, limit: 500_000, partial: true }).then((r) => playable(r.body, first)).catch(() => undefined);
    }
  }
  return { type: "hls", height, audio, cors, ms, clip, earlier };
}
