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

export function normalizeLanguage(tag) {
  const code = (tag || "").toLowerCase().split(/[-_]/)[0];
  if (["", "und", "mul", "zxx", "qaa", "mis"].includes(code)) return "";
  return { eng: "en", spa: "es", fre: "fr", fra: "fr", por: "pt", ger: "de", deu: "de" }[code] ?? code;
}

/** Full test: live playlist, then real picture and sound. */
export async function probe(url) {
  const live = await checkLive(url, { timeout: 10_000, sample: SAMPLE });
  const media = await inspect(live.clip);
  if (!media.height) throw new Error("no picture");
  // Sound can be a separate track that is only named in the playlist.
  if (!media.sound && !live.audio.length) throw new Error("no sound");
  const audio = [...new Set([...media.audio, ...live.audio.map(normalizeLanguage).filter(Boolean)])];
  return { type: live.type, height: media.height, codec: media.codec, audio, cors: live.cors, ms: live.ms };
}
