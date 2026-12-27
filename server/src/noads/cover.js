import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import * as ts from "./ts.js";

/**
 * The "Be right back" screen, as a finished, silent video.
 *
 * render.sh made it once, for the usual picture sizes and sound rates. For a channel the
 * best fit is split into 2 s pieces without encoding anything. A break copies pieces out of
 * it one after the other and only moves their clock, so picture and sound never have a seam.
 */
const PIECE_S = 2;
const START_PIECES = 50;       // breaks start at one of four places in the video, 100 s apart
const PACKET = 188;
const SIZES = [540, 720, 1080];

/** Finished video and sound closest to what the channel sends. */
function pick(format, has = () => true) {
  const height = SIZES.reduce((a, b) => (Math.abs(b - format.height) < Math.abs(a - format.height) ? b : a));
  const video = `p${height}f${format.fps >= 48 && height > 540 ? 60 : 30}`;
  const audio = format.rate > 0 ? `a${format.rate === 44100 ? 44100 : 48000}-${format.channels === 1 ? 1 : 2}` : null;
  return { video: has(`${video}.mp4`) ? video : 'p720f30', audio: audio && (has(`${audio}.m4a`) ? audio : 'a48000-2') };
}

/** Move every time stamp of an MPEG-TS piece by `ticks` (90 kHz). */
function shift(piece, ticks) {
  const out = Buffer.from(piece);
  const by = ((ticks % ts.WRAP) + ts.WRAP) % ts.WRAP;
  const stamp = (at) => {
    const value = (((out[at] >> 1) & 7) * 2 ** 30 + (out[at + 1] << 22) + ((out[at + 2] >> 1) << 15) + (out[at + 3] << 7) + (out[at + 4] >> 1) + by) % ts.WRAP;
    const low = value % 2 ** 30;
    out[at] = (out[at] & 0xf1) | (Math.floor(value / 2 ** 30) << 1);
    out[at + 1] = low >> 22;
    out[at + 2] = ((low >> 14) & 0xfe) | 1;
    out[at + 3] = low >> 7;
    out[at + 4] = ((low << 1) & 0xfe) | 1;
  };
  for (let at = 0; at + PACKET <= out.length; at += PACKET) {
    const field = (out[at + 3] >> 4) & 3;
    if (field & 2 && out[at + 4] >= 7 && out[at + 5] & 0x10) {
      const base = (out.readUInt32BE(at + 6) * 2 + (out[at + 10] >> 7) + by) % ts.WRAP;
      out.writeUInt32BE(Math.floor(base / 2), at + 6);
      out[at + 10] = (out[at + 10] & 0x7f) | ((base % 2) << 7);
    }
    const body = at + 4 + (field & 2 ? 1 + out[at + 4] : 0);
    if (!(out[at + 1] & 0x40) || !(field & 1) || body + 19 > at + PACKET) continue;
    if (out[body] || out[body + 1] || out[body + 2] !== 1 || (out[body + 3] & 0xc0) !== 0xc0) continue;
    if (out[body + 7] & 0x80) stamp(body + 9);
    if (out[body + 7] & 0x40) stamp(body + 14);
  }
  return out;
}

const ready = new Map();       // video, sound and track numbers -> { dir, pieces, pts }

/** Split the fitting video into pieces, once per kind of channel. Resolves in about a second. */
function prepare(format, { from, root }) {
  const { video, audio } = pick(format, (name) => fs.existsSync(path.join(from, name)));
  const { videoPid, audioPid } = format.info;
  const key = [video, audio, videoPid, audioPid].join('_');
  if (ready.has(key)) return ready.get(key);
  const dir = path.join(root, 'cover', key);
  const made = (async () => {
    await fs.promises.rm(dir, { recursive: true, force: true });
    await fs.promises.mkdir(dir, { recursive: true });
    await new Promise((resolve, reject) => {
      const child = spawn('ffmpeg', ['-v', 'error', '-i', path.join(from, `${video}.mp4`),
        ...(audio ? ['-i', path.join(from, `${audio}.m4a`)] : []), '-map', '0:v', ...(audio ? ['-map', '1:a'] : []), '-c', 'copy',
        // The channel's own track numbers: some players stop when they change.
        ...(videoPid >= 32 ? ['-streamid', `0:${videoPid}`] : []), ...(audio && audioPid >= 32 ? ['-streamid', `1:${audioPid}`] : []),
        '-muxdelay', '0', '-muxpreload', '0', '-f', 'segment', '-segment_format', 'mpegts', '-segment_time', String(PIECE_S), path.join(dir, '%d.ts')],
      { stdio: ['ignore', 'ignore', 'pipe'] });
      let error = '';
      child.stderr.on('data', (chunk) => { if (error.length < 300) error += chunk; });
      child.on('error', reject);
      child.on('close', (code) => (code === 0 ? resolve() : reject(new Error(`cover video: ${error.slice(0, 200)}`))));
    });
    const pieces = (await fs.promises.readdir(dir)).length;
    const first = pieces ? ts.parse(await fs.promises.readFile(path.join(dir, '0.ts'))) : null;
    if (!first) throw new Error('cover video is empty');
    return { key, dir, pieces, pts: first.pts };
  })();
  made.catch(() => ready.delete(key));
  ready.set(key, made);
  return made;
}

/** Plays through the finished video during one break. */
class CoverReel {
  constructor(place = Math.floor(Math.random() * 4)) { this.place = place; this.at = null; }

  /** The channel is back: the next break starts at the next place. */
  stop() {
    if (this.at !== null) this.place += 1;
    this.at = null;
  }

  /** @returns {{data: Buffer, seam: boolean}} the next 2 s; `seam` when they do not simply continue the last ones. */
  async next(video, pts) {
    let seam = false;
    if (this.at === null || this.key !== video.key) {
      seam = true;
      if (this.at === null) this.at = (this.place * START_PIECES) % video.pieces;
      this.key = video.key;
      this.clock = pts;
    } else if (this.at >= video.pieces) { seam = true; this.at = 0; }
    this.at %= video.pieces;
    const piece = await fs.promises.readFile(path.join(video.dir, `${this.at}.ts`));
    const data = shift(piece, this.clock - video.pts - this.at * PIECE_S * ts.CLOCK);
    this.at += 1;
    this.clock += PIECE_S * ts.CLOCK;
    return { data, seam };
  }
}

export { CoverReel, PIECE_S, pick, prepare, shift };
