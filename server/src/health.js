import fs from "node:fs/promises";
import path from "node:path";
import { config } from "./config.js";
import { checkLive } from "./hls.js";
import { probe } from "./probe.js";
import { score, speaksEnglish } from "./rank.js";

/** Tests links in the background and answers "what works right now?" */
export class Health {
  constructor({ probeFn = probe, checkFn = checkLive, file = path.join(config.dataDir, "health.json") } = {}) {
    Object.assign(this, { probeFn, checkFn, file });
    this.results = new Map(); // url -> { ok, at, fails, height, audio, ... }
    this.swept = new Map(); // channel id -> time of last sweep
    this.inflight = new Map();
    this.opening = new Map(); // channel id -> check in progress
    this.searched = new Map(); // channel id -> last search for a replacement
    this.sweeping = false;
  }

  async load() {
    try {
      const saved = JSON.parse(await fs.readFile(this.file, "utf8"));
      this.results = new Map(saved.results);
      this.swept = new Map(saved.swept);
    } catch { /* first start */ }
  }

  async save() {
    const old = Date.now() - 14 * 86_400_000;
    const results = [...this.results].filter(([, r]) => r.at > old);
    await fs.mkdir(path.dirname(this.file), { recursive: true });
    await fs.writeFile(`${this.file}.tmp`, JSON.stringify({ results, swept: [...this.swept] }));
    await fs.rename(`${this.file}.tmp`, this.file);
  }

  record(url, health, error) {
    const before = this.results.get(url) ?? {};
    const at = Date.now();
    const result = health
      ? { ...before, ...health, ok: true, at, fails: Math.max(0, (before.fails ?? 0) - 0.5), error: undefined }
      : { ...before, ok: false, at, fails: Math.min(10, (before.fails ?? 0) + 1), error };
    this.results.set(url, result);
    return result;
  }

  /** Full test. Two callers asking for the same link share one test. */
  test(url, options) {
    if (!this.inflight.has(url)) {
      this.inflight.set(url, this.probeFn(url, options)
        .then((h) => this.record(url, h), (e) => this.record(url, null, e.message))
        .finally(() => this.inflight.delete(url)));
    }
    return this.inflight.get(url);
  }

  working(channel) {
    const all = channel.candidates
      .map((candidate) => ({ candidate, health: this.results.get(candidate.url) }))
      .filter(({ health }) => health?.ok && !health.still && speaksEnglish(health.audio))
      .sort((a, b) => score(b.candidate, b.health) - score(a.candidate, a.health));
    // A link that is neither a confirmed US station nor labelled English is often a foreign edition.
    const sure = all.filter(({ candidate, health }) => candidate.verified || health.audio?.includes("en"));
    return sure.length ? sure : all;
  }

  /** Try likely links first, stop when enough work. */
  async sweepChannel(channel) {
    const rank = (c) => {
      const h = this.results.get(c.url);
      return (h?.ok ? 200 : 0) + (c.national ? 500 : 0) + (c.verified ? 100 : 0) - (h?.fails ?? 0) * 30 - c.order;
    };
    let good = 0;
    for (const candidate of channel.candidates.toSorted((a, b) => rank(b) - rank(a)).slice(0, config.tryMax)) {
      if (good >= config.keep) break;
      const result = await this.test(candidate.url);
      if (result.ok && !result.still && speaksEnglish(result.audio)) good++;
    }
    this.swept.set(channel.id, Date.now());
    return good;
  }

  async sweep(channels) {
    if (this.sweeping) return;
    this.sweeping = true;
    try {
      const due = Date.now() - config.sweepHours * 3_600_000;
      const soon = Date.now() - 30 * 60_000;
      // A channel that only shows a waiting card may start any moment, like NFL RedZone on Sunday.
      const waiting = (c) => !this.working(c).length && c.candidates.some((x) => this.results.get(x.url)?.still);
      const queue = [...channels.values()]
        .filter((c) => (this.swept.get(c.id) ?? 0) < (waiting(c) ? soon : due))
        .sort((a, b) => (this.swept.get(a.id) ?? 0) - (this.swept.get(b.id) ?? 0));
      let done = 0;
      await Promise.all(Array.from({ length: config.concurrency }, async () => {
        while (queue.length) {
          await this.sweepChannel(queue.shift());
          if (++done % 10 === 0) await this.save();
        }
      }));
      if (done) await this.save();
      return done;
    } finally {
      this.sweeping = false;
    }
  }

  /** Links that were alive moments ago, best first. Rechecks quickly when a channel is opened. */
  live(channel) {
    // Many viewers opening one channel share one check.
    if (!this.opening.has(channel.id)) {
      this.opening.set(channel.id, this.#live(channel).finally(() => this.opening.delete(channel.id)));
    }
    return this.opening.get(channel.id);
  }

  async #live(channel) {
    const known = this.working(channel).slice(0, config.keep);
    const fresh = Date.now() - config.freshSeconds * 1000;
    await Promise.all(known.map(async ({ candidate, health }) => {
      if (health.at > fresh) return;
      // Local news feeds often sit on a "please wait" card during breaks, so look at the picture too.
      if (channel.genre === "Local") return this.test(candidate.url, { patient: false });
      try {
        const now = await this.checkFn(candidate.url, { timeout: 4000 });
        this.record(candidate.url, { cors: now.cors, ms: now.ms });
      } catch (error) {
        this.record(candidate.url, null, error.message);
      }
    }));
    const alive = this.working(channel).slice(0, config.keep);
    // Everything died, or the channel is new: look for a replacement now, but do not keep the viewer waiting.
    // At most one search per channel every five minutes, so repeated requests cannot keep the server busy.
    if (!alive.length && channel.candidates.length && (this.searched.get(channel.id) ?? 0) < Date.now() - 300_000) {
      this.searched.set(channel.id, Date.now());
      const search = this.sweepChannel(channel);
      await Promise.race([search, new Promise((r) => setTimeout(r, 12_000))]);
      return this.working(channel).slice(0, config.keep);
    }
    return alive;
  }
}
