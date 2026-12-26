/**
 * A delayed copy of a channel with commercial breaks covered.
 *
 * One session per channel downloads the best source, looks at its keyframes, and
 * publishes HOLD_S behind it, at playing speed. When a part goes out it is already
 * known what followed it. Playback starts at once, with whatever delay the source's
 * past video allows; the rest is made up behind the first cover screen.
 *
 * What counts as an ad: break markers in the playlist when there are any, else the
 * station logo and a small picture model (see vote.js and judge.js). It fails open:
 * when unsure the channel is shown, and what cannot be handled plays as Best Stream.
 */
import { spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { config } from "../config.js";
import { decrypt, parseMaster, parseMedia } from "../hls.js";
import { host, log } from "../log.js";
import { get } from "../net.js";
import { Judge, LOGO_BACK, MAX_BREAK_S, PICTURE_BACK, WAIT_S } from "./judge.js";
import { H, LogoSpotter, W } from "./logo.js";
import * as memory from "./memory.js";
import * as ts from "./ts.js";
import * as vision from "./vision.js";
import { vote } from "./vote.js";

export const HOLD_S = WAIT_S + 15; // the extra also evens out sources that deliver in bursts
const VOTE_STEP_S = 1.4;       // picture model: at most one picture per this many seconds
const COLOURS = 8;
const START_S = 12;            // published before playback starts
const WINDOW_S = 60;           // length of the published playlist
const KEEP_S = 120;            // files stay this long after leaving it
const MIN_PART_S = 1;
const POLL_MS = 2000;
const IDLE_MS = 45000;
const BUMP_MS = 12000;         // left by its viewer: may make room for another channel
const SWITCH_MS = 20000;       // no new video for this long: try another source
const STALL_MS = 75000;
const READY_TIMEOUT_MS = 25000;
const FAILED_TTL_MS = 60000;
const MAX_SEGMENT_BYTES = 48 * 1024 * 1024;
const ROOT = path.join(config.noAds.dir, "noads");
const IMAGES = path.join(config.root, "server", "noads-images");
const sessions = new Map();    // channel id -> Session

const assetPath = (name) => path.join(IMAGES, name);

/** Resolves with stdout, or with [stdout, pipe:3] when `second` is set. */
function run(command, args, { second = false, timeoutMs = 20000 } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: ['ignore', 'pipe', 'pipe', ...(second ? ['pipe'] : [])] });
    const out = [];
    const extra = [];
    if (second) child.stdio[3].on('data', (chunk) => extra.push(chunk));
    let err = '';
    const timer = setTimeout(() => child.kill('SIGKILL'), timeoutMs);
    child.on('error', (error) => { clearTimeout(timer); reject(error); });
    child.stdout.on('data', (chunk) => out.push(chunk));
    child.stderr.on('data', (chunk) => { if (err.length < 500) err += chunk; });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (code === 0) resolve(second ? [Buffer.concat(out), Buffer.concat(extra)] : Buffer.concat(out));
      else reject(new Error(`${command} exited ${code}: ${err.slice(0, 200)}`));
    });
  });
}

/**
 * "Be right back" bouncing around like the DVD idle screen, new colour on every
 * hit. Position depends only on the time into the break, so pieces join up. It
 * crosses in 7 s and falls in 5 s: a perfect corner every 35 s, the first at 30 s.
 */
function bounce({ width, height }, length, at) {
  const even = (value) => Math.round(value / 2) * 2;
  const w = even((width * 520) / 1920);
  const h = even((w * 190) / 520);
  const time = `(t+${(at + 5).toFixed(3)})`;
  const sweep = (seconds) => `abs(mod(${time}/${seconds}\\,2)-1)`;
  const hits = `mod(floor(${time}/7)+floor(${time}/5)\\,${COLOURS})`;
  const inputs = ['-f', 'lavfi', '-t', length, '-i', `color=black:s=${width}x${height}:r=30`];
  let filter = '';
  let below = '[0:v]';
  for (let i = 0; i < COLOURS; i++) {
    inputs.push('-i', assetPath(`bounce${i}.png`));
    filter += `[${i + 1}:v]scale=${w}:${h}[l${i}];${below}[l${i}]overlay=x='${width - w}*${sweep(7)}':y='${height - h}*${sweep(5)}':eval=frame:enable='eq(${hits}\\,${i})'[v${i}];`;
    below = `[v${i}]`;
  }
  return { inputs, filter: `${filter}${below}format=yuv420p[out]` };
}

const COMPLETE_S = 100;        // a marked break this long: the feed marks whole breaks, not only one slot in them

/** Turns the break markers of a playlist into "this segment is an ad". */
export class Cues {
  constructor() { this.on = false; this.left = 0; this.total = 0; this.complete = false; }

  next({ cue, duration }) {
    if (cue?.type === "out") { this.on = true; this.left = cue.seconds || MAX_BREAK_S; } else if (cue?.type === "cont") {
      if (!this.on) this.left = MAX_BREAK_S;
      this.on = true;
    } else if (cue?.type === "in" || (this.on && this.left <= 0.5)) this.on = false;
    if (!this.on) { this.total = 0; return false; }
    this.left -= duration;
    this.total += duration;
    if (this.total >= COMPLETE_S && this.total <= MAX_BREAK_S) this.complete = true;
    if (this.total > MAX_BREAK_S) this.complete = false;
    return this.total <= MAX_BREAK_S; // stuck markers mean nothing
  }
}

export class Session {
  /** @param sources async () => links that work now, best first: [{ url }] */
  constructor(channel, sources, deps = {}) {
    this.channel = channel;
    this.sources = sources;
    this.get = deps.get || get;
    this.now = deps.now || Date.now;
    this.mode = channel.mode;
    this.judge = new Judge({
      back: this.mode === "ticker" ? PICTURE_BACK : LOGO_BACK,
      onBreak: (seconds) => log("break_covered", { channel: channel.id, seconds: Math.round(seconds) }),
      onLong: () => this.logo.doubt(),
    });
    this.logo = new LogoSpotter();
    this.cues = new Cues();
    this.id = crypto.randomBytes(12).toString("hex");
    this.dir = path.join(ROOT, this.id);
    this.holdS = HOLD_S;   // how far behind the source this session is
    this.parts = [];       // cut, waiting for a verdict or for their time
    this.entries = [];     // the published playlist
    this.files = [];
    this.nextEntry = 0;
    this.droppedDiscontinuities = 0;
    this.clock = 0;        // seconds of source received
    this.published = 0;    // seconds published
    this.breakS = 0;
    this.target = 6;
    this.source = null;    // { url, media, dead }
    this.dead = new Map(); // link -> time it stopped
    this.vote = null;
    this.lastSequence = null;
    this.format = null;
    this.errors = 0;
    this.hiddenS = 0;
    this.usedAt = Date.now();
    this.progressAt = Date.now();
    this.stopped = false;
    this.failed = null;
  }

  start() {
    fs.mkdirSync(this.dir, { recursive: true });
    this.loop = this.work().catch((error) => this.fail(error.message));
    return this;
  }

  fail(reason) {
    if (this.failed || this.stopped) return;
    this.failed = reason;
    this.failedAt = Date.now();
    log("no_ads_fallback", { channel: this.channel.id, reason });
    this.cleanup();
  }

  stop() {
    if (this.stopped) return;
    this.stopped = true;
    if (!this.failed) log("no_ads_stopped", { channel: this.channel.id, seconds: Math.round(this.clock), covered: Math.round(this.hiddenS), logos: this.logo.logos.length });
    this.cleanup();
  }

  cleanup() {
    this.remember();
    fs.rm(this.dir, { recursive: true, force: true }, () => {});
  }

  remember() {
    if (this.source && this.clock > 60) memory.save(this.channel.id, this.source.url, { logos: this.logo.save(), marked: this.cues.complete });
  }

  get active() { return !this.stopped && !this.failed; }

  async work() {
    while (this.active) {
      const began = Date.now();
      if (began - this.usedAt > IDLE_MS) return this.stop();
      if (began - this.progressAt > STALL_MS) return this.fail("no new video");
      if (this.source && began - Math.max(this.progressAt, this.source.at) > SWITCH_MS) this.leave("no new video");
      try {
        if (!this.source) await this.open();
        else await this.poll();
      } catch (error) {
        this.errors += 1;
        if (this.source) {
          // The address behind a link can expire: ask the link again, then give it up.
          this.source.media = null;
          if (this.errors >= 4) this.leave(error.message);
        }
      }
      if (this.parts.length) await this.publish();
      this.sweep();
      await new Promise((resolve) => setTimeout(resolve, Math.max(250, POLL_MS - (Date.now() - began))));
    }
    return undefined;
  }

  leave(reason) {
    if (!this.source) return;
    this.remember();
    log("no_ads_source_left", { channel: this.channel.id, source: host(this.source.url), reason: String(reason).replace(/https?:\S+/g, "").slice(0, 80) });
    this.dead.set(this.source.url, Date.now());
    this.source = null;
    this.errors = 0;
  }

  async open() {
    const links = await this.sources();
    const next = links.find(({ url }) => !(Date.now() - (this.dead.get(url) ?? 0) < 120000));
    if (!next) {
      if (!this.clock) this.fail("no source it can handle");
      return;
    }
    this.source = { url: next.url, media: null, at: Date.now() };
    this.errors = 0;
    this.lastSequence = null;
    this.breakNext = this.clock > 0;
    this.format = null;
    this.vote = null;
    const known = memory.load(this.channel.id, next.url);
    this.cues = new Cues();
    this.cues.complete = known.marked;
    this.judge.reset();
    this.logo = new LogoSpotter(known.logos);
    await this.poll();
  }

  async poll() {
    const { source } = this;
    let res = await this.get(source.media || source.url, { timeout: 8000 });
    let text = res.body.toString("utf8");
    if (text.includes("#EXT-X-STREAM-INF")) {
      if (/#EXT-X-MEDIA:.*TYPE=AUDIO.*URI=/.test(text)) return this.leave("separate audio track");
      const best = parseMaster(text, res.url).variants.sort((a, b) => b.height - a.height || b.bandwidth - a.bandwidth)[0];
      if (!best) throw new Error("empty playlist");
      res = await this.get(best.url, { timeout: 8000 });
      text = res.body.toString("utf8");
    }
    // Keep the address after redirects: asking the link each time can count as another viewer.
    source.media = res.url;
    const media = parseMedia(text, res.url);
    if (media.map || media.drm) return this.leave("unsupported stream format");
    const list = this.selectNew(media.segments);
    this.edge = this.clock + list.reduce((sum, item) => sum + item.duration, 0);
    // Two downloads ahead; analysis stays in order.
    const pending = [];
    const ahead = (index) => {
      if (index < list.length && !pending[index]) {
        pending[index] = this.download(list[index]);
        pending[index].catch(() => {});
      }
    };
    for (let i = 0; i < list.length && this.active && this.source === source; i++) {
      ahead(i); ahead(i + 1);
      try {
        await this.ingest(list[i], await pending[i]);
        this.errors = 0;
      } catch (error) {
        this.errors += 1;
        this.breakNext = true;
        if (this.errors >= 3) return this.leave(error.message);
      }
      if (this.parts.length) await this.publish();
    }
    return undefined;
  }

  selectNew(segments) {
    if (!segments.length) return [];
    const newest = segments[segments.length - 1].sequence;
    let list;
    if (this.lastSequence === null || newest < this.lastSequence - 5) {
      list = [];
      let seconds = 0;
      // Enough past video to publish at once, without a long download. Later sources join near their live edge.
      const want = this.clock ? 1 : HOLD_S + START_S;
      for (let i = segments.length - 1; i >= 0 && seconds < want; i--) {
        list.unshift(segments[i]);
        seconds += segments[i].duration;
      }
      // A break may have started before the part that is used.
      for (const old of segments.slice(0, segments.length - list.length)) this.cues.next(old);
      if (!this.clock) this.holdS = Math.max(0, Math.min(HOLD_S, seconds - START_S));
      else this.breakNext = true;
    } else {
      list = segments.filter((item) => item.sequence > this.lastSequence);
      if (list.length && list[0].sequence > this.lastSequence + 1) this.breakNext = true;
    }
    this.lastSequence = newest;
    return list;
  }

  async download(segment) {
    for (let attempt = 0; ; attempt++) {
      try {
        const { body } = await this.get(segment.url, { timeout: 20000, limit: MAX_SEGMENT_BYTES });
        return segment.key ? await decrypt(body, segment, { timeout: 8000 }) : body;
      } catch (error) {
        if (attempt >= 1 || !this.active) throw error;
        await new Promise((resolve) => setTimeout(resolve, 500));
      }
    }
  }

  async ingest(segment, data) {
    const cue = this.cues.next(segment);
    if (this.cues.complete) this.mode = "marked";
    else this.mode = this.channel.mode;
    const info = ts.parse(data);
    if (!info) throw new Error("not a plain H.264 stream");
    const file = path.join(this.dir, `s${crypto.randomBytes(6).toString("hex")}.ts`);
    await fs.promises.writeFile(file, data);
    const record = { file, until: null };
    this.files.push(record);
    if (!this.format) this.format = await this.probe(file, info);
    const [frames, pictures] = await run("ffmpeg", ["-v", "error", "-threads", "1", "-skip_frame", "nokey", "-i", file, "-an",
      "-filter_complex", `[0:v]split[a][b];[a]scale=${W}:${H}:flags=area,format=gray[g];[b]scale=${vision.SIDE}:${vision.SIDE}:flags=bicubic,format=rgb24[c]`,
      "-map", "[g]", "-fps_mode", "passthrough", "-f", "rawvideo", "pipe:1",
      "-map", "[c]", "-fps_mode", "passthrough", "-f", "rawvideo", "pipe:3"], { second: true });
    const total = Math.floor(frames.length / (W * H));
    const looks = [];
    for (let i = 0; i < total; i++) {
      const at = Math.max(0, info.keyframes[i] ? ts.elapsed(info.pts, info.keyframes[i].pts) : (segment.duration * i) / total);
      looks.push({ at, time: this.clock + at, picture: null });
    }
    await this.ask(looks, pictures);

    // Cut points: keyframes at least MIN_PART_S apart. The first part starts with the segment.
    const cuts = [{ at: 0, offset: info.start, pts: info.pts, votes: [], cut: false }];
    looks.forEach(({ at, time, picture }, i) => {
      const gray = frames.subarray(i * W * H, (i + 1) * W * H);
      const seen = vote(this.mode, this.logo.push(gray, time, picture), picture, gray);
      const key = info.keyframes[i];
      let last = cuts[cuts.length - 1];
      if (total === info.keyframes.length && key && i > 0 && at - last.at >= MIN_PART_S && segment.duration - at >= MIN_PART_S / 2) {
        last = { at, offset: key.offset, pts: key.pts, votes: [], cut: false };
        cuts.push(last);
      }
      if (seen.vote !== null) last.votes.push(seen.vote);
      last.cut ||= seen.cut;
    });
    cuts.forEach((cut, i) => {
      const next = cuts[i + 1];
      const part = {
        file, record, info, format: this.format, pts: cut.pts,
        start: i === 0 ? 0 : cut.offset,
        end: next ? next.offset : data.length,
        duration: (next ? next.at : segment.duration) - cut.at,
        cue, cut: cut.cut || cue,
        vote: cue ? 5 : cut.votes.length ? cut.votes.reduce((sum, value) => sum + value, 0) / cut.votes.length : null,
        discontinuity: i === 0 && (segment.discontinuity || Boolean(this.breakNext)),
      };
      this.parts.push(part);
      this.judge.push(part);
    });
    this.breakNext = false;
    this.clock += segment.duration;
    this.progressAt = Date.now();
  }

  /** Ask the picture model. Pictures in between share the answer of the one before them. */
  async ask(looks, pictures) {
    const asked = [];
    let last = this.vote ? this.vote.at : -Infinity;
    looks.forEach((item, i) => {
      if (item.time - last < VOTE_STEP_S) return;
      asked.push(i);
      last = item.time;
    });
    const scores = this.mode === "marked" ? null : await vision.scores(asked.map((i) => pictures.subarray(i * vision.PICTURE_BYTES, (i + 1) * vision.PICTURE_BYTES)));
    if (asked.length && !scores) { this.vote = null; return; }
    asked.forEach((i, n) => { looks[i].picture = scores[n]; });
    for (const item of looks) {
      if (item.picture) this.vote = { at: item.time, picture: item.picture };
      else if (this.vote && item.time - this.vote.at < VOTE_STEP_S * 2) item.picture = this.vote.picture;
    }
  }

  async probe(file, info) {
    const json = JSON.parse(await run('ffprobe', ['-v', 'error', '-show_entries', 'stream=codec_type,width,height,sample_rate,channels', '-of', 'json', file]));
    const video = json.streams.find((item) => item.codec_type === 'video' && item.width);
    const audio = json.streams.find((item) => item.codec_type === 'audio' && Number(item.sample_rate) > 0);
    if (!video) throw new Error('no video in the stream');
    return { width: video.width, height: video.height, rate: audio ? Number(audio.sample_rate) : 0, channels: audio && audio.channels === 1 ? 1 : 2, info };
  }

  /** One piece of cover screen, continuing the source's clock. `bounceAt`: seconds into the break. */
  async slate(format, pts, duration, bounceAt) {
    const file = path.join(this.dir, `c${crypto.randomBytes(6).toString('hex')}.ts`);
    const length = duration.toFixed(3);
    const sound = format.rate > 0;
    const { inputs, filter } = bounce(format, length, bounceAt);
    const soundInput = COLOURS + 1;
    await run('ffmpeg', ['-v', 'error', '-y', '-threads', '1', ...inputs,
      ...(sound ? ['-f', 'lavfi', '-t', length, '-i', `anullsrc=r=${format.rate}:cl=${format.channels === 1 ? 'mono' : 'stereo'}`] : []),
      '-filter_complex', filter, '-map', '[out]', ...(sound ? ['-map', `${soundInput}:a`] : []), '-t', length,
      '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '23', '-bf', '0', '-g', '60', '-threads', '1',
      ...(sound ? ['-c:a', 'aac', '-b:a', '64k'] : []),
      // The channel's own track numbers: some players stop when they change.
      ...(format.info.videoPid >= 32 ? ['-streamid', `0:${format.info.videoPid}`] : []), ...(sound && format.info.audioPid >= 32 ? ['-streamid', `1:${format.info.audioPid}`] : []),
      '-muxdelay', '0', '-muxpreload', '0', '-output_ts_offset', (pts / ts.CLOCK).toFixed(6), '-f', 'mpegts', file]);
    this.files.push({ file, until: null });
    return { file, record: this.files[this.files.length - 1] };
  }

  /** Seconds of source that may be out by now: the source's clock, holdS late, at playing speed. */
  due() {
    const edge = Math.max(this.edge || 0, this.clock);
    if (!this.anchor) this.anchor = { at: this.now(), base: edge - this.holdS };
    const due = this.anchor.base + (this.now() - this.anchor.at) / 1000;
    if (edge - due <= this.holdS + 20) return due;
    this.anchor = { at: this.now(), base: edge - this.holdS - 10 };
    return this.anchor.base;
  }

  async publish() {
    while (this.parts.length && this.active) {
      const head = this.parts[0];
      if (this.published + head.duration > this.due() + 0.01) return;
      // Too little delay yet to know: never let the player run dry over it.
      for (const part of this.parts) {
        if (part.file !== head.file) break;
        if (part.ad === undefined) part.ad = this.judge.covering;
        if (part.cue) part.ad = true;
      }
      // Join neighbouring parts of one source segment that share a verdict.
      let count = 1;
      while (count < this.parts.length && this.parts[count].file === head.file && this.parts[count].ad === head.ad) count++;
      const group = this.parts.splice(0, count);
      const duration = group.reduce((sum, part) => sum + part.duration, 0);
      const base = { duration, discontinuity: head.discontinuity };
      if (head.ad) {
        await this.cover(head, duration, base);
        this.hiddenS += duration;
        // Behind the cover the delay can grow without anybody missing a second.
        const extra = Math.min(HOLD_S - this.holdS, duration);
        if (extra >= 1) {
          await this.cover(head, extra, { duration: extra, discontinuity: true });
          this.holdS += extra;
          this.anchor.base -= extra;
        }
      } else {
        this.breakS = 0;
        this.append({ ...base, kind: 'show', file: head.file, record: head.record, start: head.start, end: group[count - 1].end, tables: head.start > 0 ? head.info.tables : null });
      }
      this.published += duration;
    }
  }

  async cover(head, duration, entry) {
    const { file, record } = await this.slate(head.format, head.pts, duration, this.breakS);
    this.breakS += duration;
    this.append({ ...entry, kind: 'cover', file, record, start: 0, end: null });
  }

  append(entry) {
    const previous = this.entries[this.entries.length - 1];
    if (previous && previous.kind !== entry.kind) entry.discontinuity = true;
    entry.number = this.nextEntry++;
    this.target = Math.max(this.target, Math.ceil(entry.duration));
    this.entries.push(entry);
    let total = this.entries.reduce((sum, item) => sum + item.duration, 0);
    while (this.entries.length > 4 && total - this.entries[0].duration >= WINDOW_S) {
      const old = this.entries.shift();
      total -= old.duration;
      if (old.discontinuity) this.droppedDiscontinuities += 1;
      this.recent = [...(this.recent || []), { ...old, until: Date.now() + KEEP_S * 1000 }];
    }
  }

  /** Remove files no published or waiting part needs any more. */
  sweep() {
    const now = Date.now();
    this.recent = (this.recent || []).filter((entry) => entry.until > now);
    const needed = new Set([...this.parts, ...this.entries, ...this.recent].map((item) => item.file));
    this.files = this.files.filter(({ file }) => {
      if (needed.has(file)) return true;
      fs.rm(file, { force: true }, () => {});
      return false;
    });
  }

  get playable() {
    return this.entries.length >= 2 && this.entries.reduce((sum, item) => sum + item.duration, 0) >= 8;
  }

  playlist() {
    const lines = ['#EXTM3U', '#EXT-X-VERSION:3', `#EXT-X-TARGETDURATION:${Math.max(1, this.target)}`,
      `#EXT-X-MEDIA-SEQUENCE:${this.entries[0].number}`, `#EXT-X-DISCONTINUITY-SEQUENCE:${this.droppedDiscontinuities}`];
    for (const entry of this.entries) {
      if (entry.discontinuity) lines.push('#EXT-X-DISCONTINUITY');
      lines.push(`#EXTINF:${entry.duration.toFixed(3)},`, `${this.id}/${entry.number}.ts`);
    }
    return lines.join('\n') + '\n';
  }

  entry(number) {
    return [...this.entries, ...(this.recent || [])].find((item) => item.number === number) || null;
  }
}

/** Playlist text, or null when the plain Best Stream should be played instead. */
export async function noAdsPlaylist(channel, sources) {
  let session = sessions.get(channel.id);
  if (session && (session.stopped || (session.failed && Date.now() - session.failedAt > FAILED_TTL_MS))) {
    sessions.delete(channel.id);
    session = null;
  }
  if (!session) {
    for (const [id, other] of sessions) if (other.stopped) sessions.delete(id);
    const active = [...sessions.values()].filter((item) => item.active);
    if (active.length >= config.noAds.max) {
      const oldest = active.reduce((a, b) => (b.usedAt < a.usedAt ? b : a));
      if (Date.now() - oldest.usedAt < BUMP_MS) return null;
      oldest.stop();
    }
    session = new Session(channel, sources).start();
    sessions.set(channel.id, session);
  }
  const deadline = Date.now() + READY_TIMEOUT_MS;
  while (session.active && !session.playable) {
    if (Date.now() > deadline) { session.fail("took too long to start"); return null; }
    session.usedAt = Date.now();
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
  if (!session.active) return null;
  session.usedAt = Date.now();
  return session.playlist();
}

export function noAdsEntry(sessionId, number) {
  for (const session of sessions.values()) {
    if (session.id === sessionId && session.active) {
      session.usedAt = Date.now();
      return session.entry(number);
    }
  }
  return null;
}

export function stopAll() {
  for (const session of sessions.values()) session.stop();
}

// Leftovers of an earlier run.
if (config.noAds.on) fs.rmSync(ROOT, { recursive: true, force: true });
