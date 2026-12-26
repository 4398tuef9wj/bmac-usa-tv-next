/**
 * Learns the station logo in a corner of the picture and tells whether it is there.
 *
 * No model: a logo is the one small shape whose edges stay in place while the
 * programme behind it changes. Networks take it off during commercials.
 * Nothing is claimed until a logo has been learned (null).
 */
export const W = 480;
export const H = 270;
const CW = 140;               // corner size
const CH = 70;
const EDGE = 14;
const STEP_S = 1.4;
const SPAN_S = 150;           // learn from this much video, longer than most single ads in a row
const MIN_FRAMES = 45;
const PERSIST = 0.62;
const MIN_PIXELS = 25;
const SMALL = { pixels: 600, width: 80, height: 40 }; // anything larger is a ticker or a banner
const PRESENT = 0.5;
const CONTRAST = 0.2;         // the logo must stand out from busy pictures
const TRUST = 25;             // frames it must be seen in before "missing" means anything
const RARE = 0.25;            // seen less often than this: part of one scene, not a logo
const MAX_LOGOS = 8;
const RELEARN_FRAMES = 20;
const ODD = 25;
const CORNERS = [[0, 0], [W - CW, 0], [0, H - CH], [W - CW, H - CH]];

/** Edge map (0/1) of the four corners. */
function corners(gray) {
  return CORNERS.map(([x0, y0]) => {
    const out = new Uint8Array(CW * CH);
    for (let y = 0; y < CH; y++) {
      for (let x = 0, k = y * CW, i = (y0 + y) * W + x0; x < CW; x++, k++, i++) {
        const right = x0 + x + 1 < W ? Math.abs(gray[i + 1] - gray[i]) : 0;
        const down = y0 + y + 1 < H ? Math.abs(gray[i + W] - gray[i]) : 0;
        out[k] = right + down >= EDGE ? 1 : 0;
      }
    }
    return out;
  });
}

/** Straight lines are picture borders, such as the bars beside old programmes. */
function withoutLines(mask) {
  const on = new Uint8Array(CW * CH);
  for (const k of mask) on[k] = 1;
  const drop = new Set();
  const scan = (lines, length, at, need) => {
    for (let line = 0; line < lines; line++) {
      let run = [];
      let gap = 0;
      const end = () => {
        if (run.length >= need) {
          // Thin: little next to it on at least one side within 3 pixels.
          const beside = (d) => run.filter((i) => line + d >= 0 && line + d < lines && on[at(line + d, i)]).length / run.length;
          if (Math.min(beside(3), 1) < 0.4 && Math.min(beside(-3), 1) < 0.4) for (const i of run) drop.add(at(line, i));
        }
        run = [];
      };
      for (let i = 0; i < length; i++) {
        if (on[at(line, i)]) { run.push(i); gap = 0; } else if (++gap > 4) end();
      }
      end();
    }
  };
  scan(CH, CW, (y, x) => y * CW + x, 45);
  scan(CW, CH, (x, y) => y * CW + x, 25);
  return mask.filter((k) => !drop.has(k));
}

/** The largest group of nearby pixels that does not touch the edge of the screen. */
function shape(mask, corner) {
  const left = new Set(withoutLines(mask));
  const [x0, y0] = CORNERS[corner];
  let best = null;
  while (left.size) {
    const first = left.values().next().value;
    left.delete(first);
    const group = [first];
    const box = { x0: CW, x1: 0, y0: CH, y1: 0 };
    for (let n = 0; n < group.length; n++) {
      const x = group[n] % CW;
      const y = (group[n] / CW) | 0;
      box.x0 = Math.min(box.x0, x); box.x1 = Math.max(box.x1, x);
      box.y0 = Math.min(box.y0, y); box.y1 = Math.max(box.y1, y);
      for (let dy = -4; dy <= 4; dy++) {
        for (let dx = -6; dx <= 6; dx++) {
          const k = (y + dy) * CW + x + dx;
          if (x + dx >= 0 && x + dx < CW && left.delete(k)) group.push(k);
        }
      }
    }
    const width = box.x1 - box.x0 + 1;
    const height = box.y1 - box.y0 + 1;
    const edge = x0 + box.x0 < 2 || x0 + box.x1 > W - 4 || y0 + box.y0 < 2 || y0 + box.y1 > H - 4;
    if (edge || width < 6 || height < 5 || group.length < MIN_PIXELS) continue;
    if (!best || group.length > best.mask.length) {
      best = { mask: group, small: group.length <= SMALL.pixels && width <= SMALL.width && height <= SMALL.height };
    }
  }
  return best;
}

/** Pixels close to the logo but not part of it, for comparison. */
function around(mask) {
  const near = new Uint8Array(CW * CH);
  for (const k of mask) {
    const x = k % CW;
    const y = (k / CW) | 0;
    for (let dy = -5; dy <= 5; dy++) for (let dx = -5; dx <= 5; dx++) if (x + dx >= 0 && x + dx < CW && y + dy >= 0 && y + dy < CH) near[(y + dy) * CW + x + dx] = 1;
  }
  for (const k of mask) near[k] = 0;
  return near.reduce((list, on, k) => { if (on) list.push(k); return list; }, []);
}

const share = (edge, pixels) => {
  let hits = 0;
  for (const k of pixels) hits += edge[k];
  return pixels.length ? hits / pixels.length : 0;
};

const visible = (logo, edge) => {
  const on = share(edge, logo.mask);
  return on >= PRESENT && on - share(edge, logo.near) >= CONTRAST;
};

export class LogoSpotter {
  /** @param saved result of `save()` from an earlier session */
  constructor(saved = []) {
    this.met = saved.length > 0; // a saved logo belongs to this very feed
    this.logos = saved.map((logo) => ({ odd: 0, ads: 0, ...logo, tries: 0, hits: 0, near: around(logo.mask) }));
    this.reset();
  }

  /** Another feed or a gap: do not mix its pictures with the earlier ones. */
  reset() {
    this.history = [];
    this.last = -Infinity;
    this.since = 0;
  }

  /** It was gone for longer than any break: claim nothing until a logo is seen again. */
  doubt() {
    this.met = false;
  }

  save() {
    return this.logos.filter((logo) => logo.seen >= TRUST).map(({ corner, mask, small, seen, odd, ads }) => ({ corner, mask, small, seen: Math.min(seen, 1000), odd, ads }));
  }

  /**
   * Feed one 480x270 grey picture.
   * @param picture the model's scores for it, if any
   * @returns {{ present: boolean|null, sure: boolean }} sure: a logo that leaves during commercials is there
   */
  push(gray, t, picture = null) {
    const edge = corners(gray);
    if (t < this.last) this.reset();
    let present = false;
    let sure = false;
    const fresh = t - this.last >= STEP_S;
    for (const logo of this.logos) {
      if (fresh) logo.tries += 1;
      if (!visible(logo, edge[logo.corner])) continue;
      present = true;
      if (fresh) {
        logo.seen += 1;
        logo.hits += 1;
        // Next to what the sports model takes for ads: are they real ads, or just another kind of programme?
        if (picture && picture.sport > 0) { logo.odd += 1; if (picture.general > 0) logo.ads += 1; }
      }
      if (logo.small && logo.odd >= ODD && logo.ads / logo.odd < 0.06) sure = true;
    }
    if (fresh) {
      this.last = t;
      this.history.push({ t, edge });
      while (this.history.length > 1 && t - this.history[1].t >= SPAN_S) this.history.shift();
      if (++this.since >= RELEARN_FRAMES) { this.since = 0; this.learn(); }
    }
    const known = this.logos.some((logo) => logo.seen >= TRUST);
    if (present) this.met = true;
    return { present: present || (known && this.met ? false : null), sure };
  }

  learn() {
    this.logos = this.logos.filter((logo) => logo.tries < 200 || logo.hits >= logo.tries * RARE);
    const frames = this.history.length;
    if (frames < MIN_FRAMES || this.history[frames - 1].t - this.history[0].t < SPAN_S * 0.9) return;
    for (let corner = 0; corner < 4; corner++) {
      const counts = new Uint16Array(CW * CH);
      for (const { edge } of this.history) for (let k = 0; k < counts.length; k++) counts[k] += edge[corner][k];
      const fixed = [];
      for (let k = 0; k < counts.length; k++) if (counts[k] >= frames * PERSIST) fixed.push(k);
      const found = fixed.length >= MIN_PIXELS && shape(fixed, corner);
      if (!found) continue;
      const { mask } = found;
      const logo = { corner, ...found, near: around(mask), seen: 0, odd: 0, ads: 0, tries: 0, hits: 0 };
      const hits = this.history.filter(({ edge }) => visible(logo, edge[corner])).length;
      if (hits < frames * 0.55) continue;
      // The same one again?
      const set = new Set(mask);
      const twin = this.logos.find((other) => other.corner === corner && other.mask.filter((k) => set.has(k)).length >= 0.6 * Math.min(mask.length, other.mask.length) && other.mask.length < mask.length * 2.5 && mask.length < other.mask.length * 2.5);
      if (twin) continue;
      logo.seen = hits;
      this.logos.push(logo);
      if (this.logos.length > MAX_LOGOS) this.logos.splice(this.logos.indexOf(this.logos.reduce((a, b) => (b.seen < a.seen ? b : a))), 1);
    }
  }
}
