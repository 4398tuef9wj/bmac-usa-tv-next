import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "noads-"));
Object.assign(process.env, { NO_ADS: "on", NO_ADS_DIR: tmp, DATA_DIR: tmp, PUBLIC_URL: "https://tv.test", NO_ADS_VISION_URL: "", NO_ADS_COVER: path.join(tmp, "finished") });
const { Judge, LOGO_BACK } = await import("../src/noads/judge.js");
const { LogoSpotter, W, H } = await import("../src/noads/logo.js");
const { vote } = await import("../src/noads/vote.js");
const { CoverReel, pick, prepare, shift } = await import("../src/noads/cover.js");
const { elapsed, parse } = await import("../src/noads/ts.js");
const { Cues, Session } = await import("../src/noads/session.js");
const { parseMedia } = await import("../src/hls.js");
const { createApp } = await import("../src/app.js");
const memory = await import("../src/noads/memory.js");
test.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

const judged = (votes, options) => {
  const judge = new Judge(options);
  const parts = votes.flatMap(([seconds, value, cut = false]) => Array.from({ length: seconds / 2 }, () => ({ duration: 2, vote: value, cut })));
  parts.forEach((part) => judge.push(part));
  return parts.map((part) => (part.ad ?? judge.covering ? "A" : ".")).join("");
};

test("a break is covered from its first ad to its last", () => {
  assert.match(judged([[60, -5], [60, 5], [60, -5]], { back: LOGO_BACK }), /^\.{30}A{30}\.{30}$/);
  assert.match(judged([[60, -5], [60, 5], [60, -5]]), /^\.{30}A{30}\.{30}$/);
});

test("a short interruption is not a break, and a network promo does not end one", () => {
  assert.ok(!judged([[60, -5], [16, 5], [60, -5]]).includes("A"));
  assert.match(judged([[60, -5], [40, 5], [6, -5], [40, 5], [60, -5]], { back: LOGO_BACK }), /^\.{30}A{43}\.{30}$/);
});

test("the programme starts at the black picture before the logo returns", () => {
  assert.match(judged([[60, -5], [40, 5], [2, 5, true], [8, 5], [60, -5]], { back: LOGO_BACK }), /^\.{30}A{21}\.{34}$/);
});

test("no idea, or far too long for a break: shown", () => {
  assert.ok(!judged([[200, null]]).includes("A"));
  let long = 0;
  const out = judged([[60, -5], [600, 5]], { onLong: () => { long += 1; } });
  assert.ok(long >= 1);
  assert.ok(out.includes("."));
});

/** Moving noise with an optional logo in the lower right corner. */
function picture(seed, logo) {
  const gray = new Uint8Array(W * H);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) gray[y * W + x] = 90 + 60 * Math.sin((x + seed * 37) / 23) * Math.cos((y + seed * 19) / 17);
  if (logo) for (let y = 230; y < 246; y++) for (let x = 410; x < 440; x++) if ((x >> 2) % 2 && (y >> 2) % 2) gray[y * W + x] = 250;
  return gray;
}

test("the logo is learned, missed during ads, and remembered", () => {
  const spotter = new LogoSpotter();
  assert.equal(spotter.push(picture(0, true), 0).present, null);
  let t = 2;
  for (; t < 220; t += 2) spotter.push(picture(t, true), t);
  assert.equal(spotter.push(picture(t, true), t).present, true);
  assert.equal(spotter.push(picture(t + 2, false), t + 2).present, false);
  const again = new LogoSpotter(JSON.parse(JSON.stringify(spotter.save())));
  assert.equal(again.push(picture(1, false), 0).present, false);
  again.doubt();
  assert.equal(again.push(picture(3, false), 2).present, null, "gone too long: claims nothing");
  assert.equal(again.push(picture(5, true), 4).present, true);
  memory.save("c", "https://a.test/x", { logos: spotter.save(), marked: false });
  assert.equal(memory.load("c", "https://a.test/x").logos.length, 1);
  assert.equal(memory.load("c", "https://b.test/x").logos.length, 0, "another feed starts fresh");
});

test("ticker channels trust the picture model, others the logo", () => {
  const gray = picture(1, false);
  assert.ok(vote("ticker", { present: true, sure: false }, { sport: 4, general: -1 }, gray).vote > 0);
  assert.ok(vote("ticker", { present: true, sure: true }, { sport: 4, general: -1 }, gray).vote < 0);
  assert.ok(vote("logo", { present: true }, { sport: 4, general: 1 }, gray).vote < 0);
  assert.ok(vote("logo", { present: false }, { sport: 4, general: -1 }, gray).vote > 0);
  assert.ok(vote("sports", { present: false }, { sport: -4, general: -2 }, gray).vote < 0);
  assert.ok(vote("marked", { present: false }, { sport: 4, general: 2 }, gray).vote < 0);
  assert.equal(vote("logo", { present: null }, null, gray).vote, null);
});

test("break markers in the playlist are followed", () => {
  const { segments } = parseMedia("#EXTM3U\n#EXTINF:6,\na.ts\n#EXT-X-CUE-OUT:12.0\n#EXTINF:6,\nb.ts\n#EXTINF:6,\nc.ts\n#EXTINF:6,\nd.ts\n#EXT-X-CUE-OUT-CONT:ElapsedTime=6,Duration=60\n#EXTINF:6,\ne.ts\n#EXT-X-CUE-IN\n#EXTINF:6,\nf.ts\n", "https://x.test/");
  const cues = new Cues();
  assert.deepEqual(segments.map((s) => cues.next(s)), [false, true, true, false, true, false]);
  assert.equal(cues.complete, false, "short marks may be only a part of the break");
  const whole = new Cues();
  for (let i = 0; i < 20; i++) whole.next({ cue: { type: "cont" }, duration: 6 });
  assert.equal(whole.complete, true);
  const stuck = new Cues();
  const seen = Array.from({ length: 100 }, () => stuck.next({ cue: { type: "cont" }, duration: 6 }));
  assert.equal(seen[10], true);
  assert.equal(seen[99], false);
});

// A small stand-in for what render.sh makes.
const coverDir = process.env.NO_ADS_COVER;
fs.mkdirSync(coverDir, { recursive: true });
execFileSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "testsrc2=s=640x360:r=30", "-t", "12", "-c:v", "libx264", "-preset", "ultrafast", "-bf", "0", "-g", "60", "-keyint_min", "60", "-sc_threshold", "0", path.join(coverDir, "p720f30.mp4")]);
execFileSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "sine=r=48000", "-t", "12", "-ac", "2", "-c:a", "aac", path.join(coverDir, "a48000-2.m4a")]);

test("the finished cover video plays without a seam, on the channel's clock and track numbers", async () => {
  const format = { height: 720, fps: 29.97, rate: 48000, channels: 2, info: { videoPid: 481, audioPid: 482 } };
  const video = await prepare(format, { from: coverDir, root: path.join(tmp, "x") });
  assert.equal(video.pieces, 6);
  const reel = new CoverReel(0);
  const from = 2 ** 33 - 90000 * 3; // the clock wraps inside this break
  const parts = [];
  for (let i = 0; i < 6; i++) parts.push(await reel.next(video, from));
  assert.deepEqual(parts.map((p) => p.seam), [true, false, false, false, false, false]);
  assert.equal((await reel.next(video, 0)).seam, true, "starts over at the end");
  parts.forEach((p, i) => {
    const info = parse(p.data);
    assert.deepEqual([info.videoPid, info.audioPid, info.keyframes.length], [481, 482, 1]);
    assert.ok(Math.abs(elapsed(from, info.pts) - i * 2) < 0.001);
  });
  const file = path.join(tmp, "joined.ts");
  fs.writeFileSync(file, Buffer.concat(parts.slice(0, 6).map((p) => shift(p.data, 90000 * 10))));
  for (const [stream, step] of [["v", 3000], ["a", 1920]]) {
    const times = execFileSync("ffprobe", ["-v", "error", "-select_streams", stream, "-show_entries", "packet=pts", "-of", "csv=p=0", file]).toString().trim().split(/[,\s]+/).map(Number);
    assert.ok(times.length > 300);
    for (let i = 1; i < times.length; i++) assert.ok(Math.abs(times[i] - times[i - 1] - step) <= 1, `${stream} ${i}: ${times[i] - times[i - 1]}`);
  }
  assert.deepEqual(pick({ height: 1080, fps: 59.94, rate: 44100, channels: 1 }), { video: "p1080f60", audio: "a44100-1" });
  assert.deepEqual(pick({ height: 480, fps: 60, rate: 0 }), { video: "p540f30", audio: null });
});

const until = async (check, ms = 40000) => {
  const end = Date.now() + ms;
  while (!check()) { if (Date.now() > end) throw new Error("timed out"); await new Promise((r) => setTimeout(r, 100)); }
};

test("a channel with marked ads plays with the ads covered", { timeout: 90000 }, async () => {
  const clip = path.join(tmp, "in");
  fs.mkdirSync(clip);
  execFileSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "testsrc2=s=640x360:r=25", "-f", "lavfi", "-i", "sine=r=48000", "-t", "80", "-c:v", "libx264", "-preset", "ultrafast", "-g", "50", "-c:a", "aac", "-streamid", "0:481", "-streamid", "1:482", "-f", "hls", "-hls_time", "4", "-hls_list_size", "0", "-hls_segment_filename", `${clip}/%d.ts`, `${clip}/x.m3u8`]);
  const lines = Array.from({ length: 20 }, (_, i) => `${i === 4 ? "#EXT-X-CUE-OUT:32\n" : i === 12 ? "#EXT-X-CUE-IN\n" : ""}#EXTINF:4,\n${i}.ts`);
  const fake = async (url) => (url.endsWith(".ts")
    ? { url, body: fs.readFileSync(path.join(clip, url.split("/").pop())) }
    : { url, body: Buffer.from(`#EXTM3U\n#EXT-X-TARGETDURATION:4\n#EXT-X-MEDIA-SEQUENCE:0\n${lines.join("\n")}\n`) });
  let ahead = 0;
  const session = new Session({ id: "t", mode: "logo" }, async () => [{ url: "https://a.test/x.m3u8" }], { get: fake, now: () => Date.now() + ahead }).start();
  try {
    await until(() => session.playable);
    ahead = 60000;
    await until(() => session.published > 50);
    const kinds = [...(session.recent ?? []), ...session.entries].map((e) => e.kind).join(" ");
    assert.match(kinds, /cover/);
    const cover = [...(session.recent ?? []), ...session.entries].find((e) => e.kind === "cover");
    const tracks = (file) => execFileSync("ffprobe", ["-v", "error", "-show_entries", "stream=id,codec_type", "-of", "csv=p=0", file]).toString().trim();
    assert.equal(tracks(cover.file), tracks(path.join(clip, "3.ts")), "same track numbers as the channel");
    assert.ok(Math.abs(session.hiddenS - 32) < 0.5 || session.hiddenS >= 20, `covered ${session.hiddenS}`);
    const text = session.playlist();
    assert.match(text, /#EXT-X-DISCONTINUITY/);
    const entry = session.entries.find((e) => e.kind === "show");
    assert.ok(fs.statSync(entry.file).size > 1000);
  } finally {
    session.stop();
  }
});

test("the add-on offers No Commercials only where it can work", async () => {
  const feed = { type: "hls", codec: "h264", height: 720, audio: ["en"], ms: 10 };
  const make = (id, name, genre, health) => [id, { id, name, genre, candidates: [{ url: `https://x.test/${id}`, order: 0, verified: true }], health }];
  const channels = new Map([make("a", "ESPN", "Sports", feed), make("b", "HBO", "Premium", feed), make("c", "CNN", "News", { ...feed, codec: "hevc" })]);
  const live = async (c) => [{ candidate: c.candidates[0], health: c.health }];
  const server = createApp({ channels, updated: null, health: { live, working: () => [], swept: new Map() } }).listen(0);
  await new Promise((r) => server.once("listening", r));
  const ask = async (p) => (await fetch(`http://127.0.0.1:${server.address().port}${p}`)).json();
  try {
    const { streams } = await ask("/stream/tv/a.json");
    assert.deepEqual(streams.map((s) => s.name), ["⭐ Best Stream w/ No Commercials", "⭐ Best Stream"]);
    assert.equal(streams[0].url, "https://tv.test/noads/a.m3u8");
    assert.equal((await ask("/stream/tv/b.json")).streams.length, 1);
    assert.equal((await ask("/stream/tv/c.json")).streams.length, 1);
    assert.equal((await fetch(`http://127.0.0.1:${server.address().port}/noads/zzz/1.ts`)).status, 404);
  } finally {
    server.close();
  }
});
