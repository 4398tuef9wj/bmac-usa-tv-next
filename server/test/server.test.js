import test from "node:test";
import assert from "node:assert/strict";
import os from "node:os";
import path from "node:path";
import fs from "node:fs/promises";
import { assertPublic, isPrivateAddress } from "../src/net.js";
import { parseMaster, parseMedia } from "../src/hls.js";
import { add, key, loadChannels, nationalFeed, parsePlaylist } from "../src/channels.js";
import { label, score, speaksEnglish } from "../src/rank.js";
import { changed, normalizeLanguage } from "../src/probe.js";
import { Health } from "../src/health.js";
import { createApp } from "../src/app.js";

const cand = (url, extra = {}) => ({ url, verified: true, order: 0, source: "t", ...extra });
const chan = (candidates, extra = {}) => ({ id: "ustv-1", name: "FX", genre: "Entertainment", candidates, ...extra });
const good = { height: 720, audio: ["en"], cors: true, ms: 100, codec: "h264" };
const tmp = async () => path.join(await fs.mkdtemp(path.join(os.tmpdir(), "ustv-")), "h.json");

test("home network addresses are refused", async () => {
  for (const a of ["127.0.0.1", "10.1.2.3", "192.168.8.1", "100.73.1.1", "172.18.0.2", "169.254.169.254", "::1", "fd7a::1", "::ffff:10.0.0.1", "junk"]) assert.equal(isPrivateAddress(a), true, a);
  for (const a of ["8.8.8.8", "100.10.0.1", "2606:4700::1"]) assert.equal(isPrivateAddress(a), false, a);
  await assert.rejects(assertPublic("http://192.168.8.1/x"));
  await assert.rejects(assertPublic("http://[::1]/x"));
  await assert.rejects(assertPublic("http://localhost/x"));
  await assert.rejects(assertPublic("file:///etc/passwd"));
});

test("playlists are understood", () => {
  const master = parseMaster('#EXTM3U\n#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="a",LANGUAGE="en",URI="a.m3u8"\n#EXT-X-STREAM-INF:AVERAGE-BANDWIDTH=1,BANDWIDTH=500,CODECS="a,b",RESOLUTION=1280x720\nhi.m3u8\n', "https://x.test/a/m.m3u8");
  assert.deepEqual(master.variants, [{ url: "https://x.test/a/hi.m3u8", bandwidth: 500, width: 1280, height: 720 }]);
  assert.deepEqual(master.audio, ["en"]);
  const media = parseMedia("#EXTM3U\n#EXTINF:6.0,\ns1.ts\n#EXTINF:6.0,\ns2.ts\n#EXT-X-ENDLIST", "https://x.test/a/");
  assert.equal(media.segments.at(-1).url, "https://x.test/a/s2.ts");
  assert.equal(media.ended, true);
  assert.equal(parseMedia('#EXT-X-KEY:METHOD=SAMPLE-AES,URI="skd://x"\n', "https://x.test/").drm, true);
  assert.equal(parseMedia('#EXT-X-KEY:METHOD=AES-128,URI="k"\n', "https://x.test/").drm, false);
});

test("encrypted segments know their key and number", () => {
  const { segments } = parseMedia('#EXTM3U\n#EXT-X-MEDIA-SEQUENCE:7\n#EXT-X-KEY:METHOD=AES-128,URI="k.bin",IV=0x01\n#EXTINF:6,\na.ts\n#EXT-X-KEY:METHOD=NONE\n#EXTINF:6,\nb.ts\n', "https://x.test/");
  assert.deepEqual(segments[0].key, { url: "https://x.test/k.bin", iv: "0x01" });
  assert.equal(segments[0].sequence, 7);
  assert.equal(segments[1].key, null);
});

test("extra lists: names match and links needing headers are left out", () => {
  const list = parsePlaylist('#EXTM3U\n#EXTINF:-1 tvg-id="USANetwork.us@East",USA Network (1080p) [Geo-blocked]\nhttps://a.test/1.m3u8\n#EXTINF:-1 tvg-id="X.us",X\n#EXTVLCOPT:http-referrer=https://z\nhttps://a.test/2.m3u8\n');
  assert.equal(list.length, 1);
  assert.equal(key(list[0].name), key("USA Network"));
  assert.equal(key("FOX Sports 1"), key("FS1"));
  for (const [a, b] of [["HBO East", "HBO"], ["Freeform West (480p)", "Freeform"], ["Fox News Channel", "Fox News"], ["Fox (United States) (1080p)", "Fox"],
    ["ESPN 2 HD (720p)", "ESPN 2"], ["E! East", "E! Entertainment Television"], ["Nick Jr. (United States)", "Nick Jr"], ["Lifetime Movies", "Lifetime Movie Network"],
    ["MS NOW (432p)", "MSNBC"], ["CBS Sports Network USA HD", "CBS Sports Network"]]) assert.equal(key(a), key(b), a);
  assert.notEqual(key("ESPN 2"), key("ESPN"));
  assert.equal(nationalFeed("ABC.us@East"), true);
  assert.equal(nationalFeed("ABC.us@KSTPTV"), false);
  assert.equal(key("A&E"), key("A&E"));
});

test("the same feed with other advertising settings is listed once", () => {
  const c = { candidates: [] };
  add(c, "https://a.test/p.m3u8?id=1&ads.x=1", false, "t");
  add(c, "https://a.test/p.m3u8?id=1&ads.x=2", true, "t");
  add(c, "https://a.test/p.m3u8?id=2", false, "t");
  add(c, "javascript:alert(1)", true, "t");
  add(c, "https://jmp2.uk/stvp-INBD1300008ZY", true, "t");
  assert.equal(c.candidates.length, 2);
  assert.equal(c.candidates[0].verified, true);
});

test("English only, unlabelled audio allowed", () => {
  assert.equal(speaksEnglish(["es"]), false);
  assert.equal(speaksEnglish(["es", "en"]), true);
  assert.equal(speaksEnglish([]), true);
  assert.equal(normalizeLanguage("eng"), "en");
  assert.equal(normalizeLanguage("en-US"), "en");
  assert.equal(normalizeLanguage("und"), "");
});

test("the right station beats a sharper unconfirmed one", () => {
  const sure = score(cand("https://a"), { ...good, height: 480 });
  assert.ok(sure > score(cand("https://b", { verified: false }), { ...good, height: 1080 }));
  assert.ok(score(cand("http://a", { national: true }), { ...good, height: 480, audio: [], cors: false }) > score(cand("https://x.amagi.tv/a"), { ...good, height: 1080 }));
  assert.ok(score(cand("https://a"), { ...good, height: 1080 }) > score(cand("https://a"), good));
  assert.ok(score(cand("https://a"), good) > score(cand("https://a"), { ...good, fails: 3 }));
  assert.ok(score(cand("https://a"), good) > score(cand("https://a"), { ...good, height: 1080, audio: ["es", "en"] }));
  assert.match(label(cand("https://a"), { ...good, audio: ["es", "en"] }), /Choose English audio/);
  assert.equal(label(cand("https://a"), good), "720p · English · US station");
});

test("dead and foreign links are hidden, a sweep stops when enough work", async () => {
  let calls = 0;
  const health = new Health({ file: await tmp(), probeFn: async (u) => {
    calls++;
    if (u.includes("dead")) throw new Error("HTTP 404");
    return { ...good, audio: u.includes("es") ? ["es"] : ["en"] };
  } });
  const c = chan([cand("https://dead"), cand("https://es", { order: 1 }), ...Array.from({ length: 20 }, (_, i) => cand(`https://ok${i}`, { order: i + 2 }))]);
  assert.equal(await health.sweepChannel(c), 5);
  assert.equal(calls, 7);
  assert.ok(health.working(c).every((w) => w.candidate.url.startsWith("https://ok")));
  await health.save();
  const again = new Health({ file: health.file });
  await again.load();
  assert.equal(again.working(c).length, 5);
});

test("opening a channel drops a link that just died and finds a new one", async () => {
  const alive = new Set(["https://b"]);
  const check = async (u) => { if (!alive.has(u)) throw new Error("gone"); return good; };
  const health = new Health({ file: await tmp(), probeFn: check, checkFn: check });
  const c = chan([cand("https://a"), cand("https://b", { order: 1 })]);
  const old = Date.now() - 3_600_000;
  health.results.set("https://a", { ...good, height: 1080, ok: true, at: old });
  assert.deepEqual((await health.live(c)).map((w) => w.candidate.url), ["https://b"]);
});

test("a dead channel is not searched again for every request", async () => {
  let calls = 0;
  const health = new Health({ file: await tmp(), probeFn: async () => { calls++; throw new Error("gone"); } });
  const c = chan([cand("https://a")]);
  await Promise.all([health.live(c), health.live(c)]);
  await health.live(c);
  assert.equal(calls, 1);
});

test("a stuck picture is hidden, even when it is the only link", async () => {
  assert.equal(changed(Buffer.alloc(100, 10), Buffer.alloc(100, 15)), 0);
  assert.equal(changed(Buffer.alloc(100, 10), Buffer.alloc(100, 90)), 1);
  const health = new Health({ file: await tmp(), probeFn: async (u) => ({ ...good, still: u.includes("wait") }) });
  const c = chan([cand("https://wait"), cand("https://moving", { order: 1 })]);
  await health.sweepChannel(c);
  assert.deepEqual(health.working(c).map((w) => w.candidate.url), ["https://moving"]);
  assert.equal(health.working(chan([cand("https://wait")])).length, 0);
});

test("networks with only local feeds say so", async (t) => {
  const health = new Health({ file: await tmp() });
  const c = chan([cand("https://x.amagi.tv/1.m3u8")], { name: "ABC", genre: "Local", localNews: true });
  health.results.set(c.candidates[0].url, { ...good, ok: true, at: Date.now() });
  const app = createApp({ channels: new Map([[c.id, c]]), health }).listen(0);
  t.after(() => app.close());
  const j = async (p) => (await fetch(`http://127.0.0.1:${app.address().port}${p}`)).json();
  assert.equal((await j("/catalog/tv/usa-tv.json")).metas[0].name, "ABC (Local News)");
  assert.match((await j("/stream/tv/ustv-1.json")).streams[0].description, /Local news$/);
  c.candidates[0] = cand("https://real.test/abc.m3u8", { national: true });
  health.results.set("https://real.test/abc.m3u8", { ...good, ok: true, at: Date.now() });
  assert.equal((await j("/catalog/tv/usa-tv.json")).metas[0].name, "ABC");
});

test("two viewers share one test", async () => {
  let calls = 0;
  const health = new Health({ file: await tmp(), probeFn: async () => { calls++; await new Promise((r) => setTimeout(r, 20)); return good; } });
  await Promise.all([health.test("https://a"), health.test("https://a")]);
  assert.equal(calls, 1);
});

test("the add-on answers like Stremio expects", async (t) => {
  const health = new Health({ file: await tmp(), checkFn: async () => good });
  const c = chan([cand("https://a.test/1.m3u8"), cand("https://a.test/2.m3u8", { order: 1 })]);
  const dead = chan([cand("https://dead")], { id: "ustv-2", name: "Dead <b>TV</b>" });
  for (const x of c.candidates) health.results.set(x.url, { ...good, ok: true, at: Date.now() });
  health.results.set("https://dead", { ok: false, at: Date.now() });
  health.swept.set("ustv-2", Date.now());
  const state = { channels: new Map([[c.id, c], [dead.id, dead]]), health };
  const app = createApp(state).listen(0);
  t.after(() => app.close());
  const base = `http://127.0.0.1:${app.address().port}`;
  const j = async (p) => (await fetch(base + p)).json();
  assert.deepEqual((await j("/manifest.json")).catalogs[0].extra[0].options, ["Entertainment"]);
  assert.deepEqual((await j("/catalog/tv/usa-tv.json")).metas.map((m) => m.name), ["FX"]);
  assert.equal((await j("/catalog/tv/usa-tv/genre=Sports.json")).metas.length, 0);
  assert.equal((await j("/catalog/tv/usa-tv/search=fx.json")).metas.length, 1);
  assert.equal((await j("/catalog/tv/usa-tv/skip=100.json")).metas.length, 0);
  const { streams } = await j("/stream/tv/ustv-1.json");
  assert.deepEqual(streams.map((s) => s.name), ["⭐ Best Stream", "Backup 1"]);
  assert.equal(streams[0].url, "https://a.test/1.m3u8");
  assert.deepEqual(await j("/stream/tv/ustv-none.json"), { streams: [] });
  const best = await fetch(`${base}/best/ustv-1`, { redirect: "manual" });
  assert.equal(best.headers.get("location"), "https://a.test/1.m3u8");
  assert.equal((await fetch(`${base}/%E0%A4%A`)).status, 400);
  assert.equal((await fetch(`${base}/constructor`)).status, 404);
  assert.equal((await fetch(base, { method: "POST" })).status, 405);
  assert.ok(!(await (await fetch(base)).text()).includes("<b>TV"));
});

test("the bundled channel list loads without Latino channels", async () => {
  const { config } = await import("../src/config.js");
  config.playlists = [];
  const channels = await loadChannels({ upstream: false });
  assert.ok(channels.size > 150);
  assert.ok([...channels.values()].every((c) => c.genre !== "Latino"));
  assert.ok([...channels.values()].filter((c) => c.candidates.length).length > 100);
});
