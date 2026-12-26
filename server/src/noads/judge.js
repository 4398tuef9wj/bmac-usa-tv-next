/**
 * Decides which parts of a channel are commercials, from one vote per part.
 *
 *  - "commercial" for START: covered from the first commercial.
 *  - "programme" for `back` while covered: shown again from the start of that stretch.
 *    Shorter stretches are the network's own promos between commercials and stay covered.
 *  - No vote for SILENT_S, or a break of more than MAX_BREAK_S: shown. When unsure, show.
 *
 * A part's `ad` stays undefined while it is still open.
 */
export const WAIT_S = 30;      // a run must start within this; stays below the delay
export const MAX_BREAK_S = 330;
const START = { seconds: 22, votes: 6, share: 0.75 }; // longer than a sponsor clip or a graphic
const SILENT_S = 10;
export const PICTURE_BACK = { seconds: 20, votes: 5, share: 0.8 };
export const LOGO_BACK = { seconds: 9, votes: 3, share: 0.8, early: 14 };

export class Judge {
  /** @param back what ends a break. `early`: the logo returns this many seconds late at most. */
  constructor({ back = PICTURE_BACK, onBreak = () => {}, onLong = () => {} } = {}) {
    Object.assign(this, { back, onBreak, onLong });
    this.reset();
  }

  /** Another source: nothing seen so far says anything about what follows. */
  reset() {
    for (const part of this.open || []) part.ad = Boolean(this.covering);
    this.open = [];
    this.openS = 0;
    this.covering = false;
    this.coveredS = 0;
  }

  close(ad, count = this.open.length) {
    for (const part of this.open.splice(0, count)) { part.ad = ad; this.openS -= part.duration; }
  }

  /** @param part { duration, vote: number|null, cut: boolean } vote above 0 = commercial; cut = black or clearly an ad */
  push(part) {
    this.open.push(part);
    this.openS += part.duration;
    if (this.covering) this.during(part);
    else this.before();
  }

  before() {
    const start = this.run((vote) => vote > 0, START);
    if (start >= 0) {
      this.close(false, start);
      this.covering = true;
      this.coveredS = this.openS;
      return;
    }
    if (!this.open.some((part) => part.vote !== null)) this.close(false);
    while (this.openS > WAIT_S) this.close(false, 1);
  }

  during(part) {
    this.coveredS += part.duration;
    if (this.coveredS > MAX_BREAK_S) {
      this.uncover(0);
      this.onLong();
      return;
    }
    if (part.vote === null) {
      let from = this.open.length;
      let silent = 0;
      while (from > 0 && this.open[from - 1].vote === null) silent += this.open[--from].duration;
      if (silent >= SILENT_S) this.uncover(from);
      return;
    }
    const from = this.run((vote) => vote <= 0, this.back);
    if (from >= 0) { this.uncover(this.earlier(from)); return; }
    while (this.openS > this.back.seconds / this.back.share + (this.back.early || 0)) this.close(true, 1);
  }

  /** The programme starts at the last black picture or ad before the logo came back. */
  earlier(from) {
    let seconds = 0;
    let i = from;
    while (i > 0 && !this.open[i - 1].cut) {
      seconds += this.open[i - 1].duration;
      if (seconds > (this.back.early || 0)) return from;
      i -= 1;
    }
    return i === 0 && this.back.early ? from : i;
  }

  uncover(from) {
    this.close(true, from);
    this.close(false);
    this.onBreak(this.coveredS);
    this.covering = false;
  }

  /** Index of the first part of a run of matching votes that reaches the newest part, or -1. */
  run(matches, need) {
    const { open } = this;
    const last = open[open.length - 1];
    if (!last || last.vote === null || !matches(last.vote)) return -1;
    let hits = 0;
    let votes = 0;
    let seconds = 0;
    let best = -1;
    for (let i = open.length - 1; i >= 0; i--) {
      seconds += open[i].duration;
      if (open[i].vote === null) continue;
      votes += 1;
      if (!matches(open[i].vote)) continue;
      hits += 1;
      if (votes >= need.votes && seconds >= need.seconds && hits / votes >= need.share) best = i;
    }
    return best;
  }
}
