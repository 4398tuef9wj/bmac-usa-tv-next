import { spawn } from "node:child_process";
import { checkLive } from "./hls.js";

const SAMPLE = 1_500_000;

/** Prove a downloaded clip has picture and sound. ffprobe reads it from memory and never opens a link itself. */
export async function inspect(clip, timeout = 10_000) {
  const stdout = await new Promise((resolve, reject) => {
    const child = spawn("ffprobe", [
      "-v", "error", "-of", "json", "-protocol_whitelist", "pipe",
      "-show_entries", "stream=codec_type,codec_name,width,height:stream_tags=language",
      "-analyzeduration", "10000000", "-probesize", "5000000", "-i", "pipe:0",
    ], { timeout, killSignal: "SIGKILL", stdio: ["pipe", "pipe", "ignore"] });
    let out = "";
    child.stdout.on("data", (d) => { if (out.length < 1_000_000) out += d; });
    child.stdin.on("error", () => {}); // ffprobe may stop reading early
    child.on("error", reject);
    child.on("close", (code) => (code === 0 ? resolve(out) : reject(new Error("does not play"))));
    child.stdin.end(clip);
  });
  const streams = JSON.parse(stdout).streams ?? [];
  const video = streams.filter((s) => s.codec_type === "video" && s.height).sort((a, b) => b.height - a.height)[0];
  const audio = streams.filter((s) => s.codec_type === "audio");
  return {
    height: video?.height ?? 0,
    codec: video?.codec_name,
    sound: audio.length > 0,
    audio: [...new Set(audio.map((s) => normalizeLanguage(s.tags?.language)).filter(Boolean))],
  };
}

/** The first picture of a clip as 64x36 grey values, or null. */
export async function thumbnail(clip, timeout = 8000) {
  return new Promise((resolve) => {
    const child = spawn("ffmpeg", [
      "-v", "quiet", "-protocol_whitelist", "pipe", "-threads", "1", "-i", "pipe:0",
      "-map", "0:v:0", "-frames:v", "1", "-vf", "scale=64:36:flags=area,format=gray", "-f", "rawvideo", "pipe:1",
    ], { timeout, killSignal: "SIGKILL", stdio: ["pipe", "pipe", "ignore"] });
    const parts = [];
    child.stdout.on("data", (d) => parts.push(d));
    child.stdin.on("error", () => {});
    child.on("error", () => resolve(null));
    child.on("close", () => {
      const pixels = Buffer.concat(parts);
      resolve(pixels.length === 64 * 36 ? pixels : null);
    });
    child.stdin.end(clip);
  });
}

/** Share of the picture that clearly changed between two thumbnails, 0 to 1. */
export function changed(a, b) {
  let count = 0;
  for (let i = 0; i < a.length; i++) if (Math.abs(a[i] - b[i]) > 12) count++;
  return count / a.length;
}

export function normalizeLanguage(tag) {
  const code = (tag || "").toLowerCase().split(/[-_]/)[0];
  if (["", "und", "mul", "zxx", "qaa", "mis"].includes(code)) return "";
  return { eng: "en", spa: "es", fre: "fr", fra: "fr", por: "pt", ger: "de", deu: "de" }[code] ?? code;
}

const STILL = 0.05;
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Is the picture stuck, such as a "please wait" card or a frozen frame?
 * With `patient`, a suspicious picture gets a second look later, so a quiet scene is not mistaken for one.
 */
async function isStill(url, live, patient) {
  const now = await thumbnail(live.clip);
  if (!now) return false;
  const before = live.earlier && await thumbnail(live.earlier);
  if (before && changed(before, now) > STILL) return false;
  if (!patient) return Boolean(before);
  await pause(12_000);
  const again = await checkLive(url, { timeout: 10_000, sample: 500_000 });
  const later = await thumbnail(again.clip);
  return Boolean(later) && changed(now, later) <= STILL;
}

/** Full test: live playlist, then real picture and sound. */
export async function probe(url, { patient = true } = {}) {
  const live = await checkLive(url, { timeout: 10_000, sample: SAMPLE });
  const media = await inspect(live.clip);
  if (!media.height) throw new Error("no picture");
  // Sound can be a separate track that is only named in the playlist.
  if (!media.sound && !live.audio.length) throw new Error("no sound");
  const audio = [...new Set([...media.audio, ...live.audio.map(normalizeLanguage).filter(Boolean)])];
  const still = await isStill(url, live, patient);
  return { type: live.type, still, height: media.height, codec: media.codec, audio, cors: live.cors, ms: live.ms };
}
