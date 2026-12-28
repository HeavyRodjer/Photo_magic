import { findLights, type Lin } from './analysis';

// Every lamp is mirrored between the lenses and the glass of the sensor: a small faint copy of it hangs right opposite, seen from one
// common point near the middle of the photo. Where that point lies is not known (the lens floats to steady the picture), but it
// is one point for all lamps: that is the proof. A speck opposite one lamp may be anything.

export interface Lamp { x: number; y: number; r: number }
export interface Speck { x: number; y: number; /** half its width */ r: number; /** how much brighter than around it, linear */ up: number; green: boolean }

const REACH = 0.028, NEAR = 0.0032, TURN = Array.from({ length: 16 }, (_, k) => [Math.cos(k * 0.3927), Math.sin(k * 0.3927)]);

/** Small bright specks around a place, brighter than everything on a ring around them */
function specks(img: Lin, y: Float32Array, cx: number, cy: number, reach: number): Speck[] {
  const { w, h, d } = img, D = Math.max(w, h), out: Speck[] = [];
  for (const R of [Math.max(3.2, D * 0.0085), Math.max(5, D * 0.014)]) {
    const m = Math.ceil(R) + 2;
    for (let v = Math.max(m, Math.ceil(cy - reach)); v <= Math.min(h - 1 - m, cy + reach); v++) for (let x = Math.max(m, Math.ceil(cx - reach)); x <= Math.min(w - 1 - m, cx + reach); x++) {
      const i = v * w + x, c = y[i];
      if (Math.hypot(x - cx, v - cy) > reach || c > 0.8 || c < y[i - 1] || c < y[i + 1] || c <= y[i - w] || c < y[i + w]) continue;
      let sum = 0;
      for (let b = -1; b <= 1; b++) for (let a = -1; a <= 1; a++) sum += y[i + b * w + a];
      const at = TURN.map(([a, b]) => Math.round(v + b * R) * w + Math.round(x + a * R)).sort((p, q) => y[p] - y[q]), base = y[at[8]], here = Math.min(c, (sum / 9) * 1.6), up = here - y[at[14]];
      if (up < base * 0.06 + 0.002 || up < (y[at[13]] - y[at[2]]) * 0.8) continue;
      // Its middle: a lamp has a middle as well, and both have to fit
      let sx = 0, sy = 0, s = 0, s2 = 0;
      const o = [0, 0, 0], g = [0, 1, 2].map((q) => at.reduce((t, p) => t + d[p * 3 + q], 0) / 16), n = Math.floor(R);
      for (let b = -n; b <= n; b++) for (let a = -n; a <= n; a++) {
        const z = i + b * w + a, e = Math.hypot(a, b) > R ? 0 : Math.max(0, y[z] - base - (here - base) * 0.3);
        if (!e) continue;
        s += e; sx += e * a; sy += e * b; s2 += e * (a * a + b * b);
        for (let q = 0; q < 3; q++) o[q] += Math.max(0, d[z * 3 + q] - g[q]);
      }
      if (!s || !s2) continue;
      out.push({ x: x + 0.5 + sx / s, y: v + 0.5 + sy / s, r: Math.min(R, Math.sqrt(s2 / s) * 2), up: here - base, green: o[0] < o[1] * 0.75 && o[2] > o[1] * 0.35 && o[2] < o[1] * 1.1 });
    }
  }
  return out.sort((p, q) => q.up - p.up).filter((p, i, l) => !l.slice(0, i).some((q) => Math.hypot(p.x - q.x, p.y - q.y) < D * 0.0085));
}

const grey = ({ w, h, d }: Lin) => { const y = new Float32Array(w * h); for (let i = 0; i < y.length; i++) y[i] = (d[i * 3] + d[i * 3 + 1] + d[i * 3 + 2]) / 3; return y; };
/** Near the middle a lamp and its copy cannot be told apart */
const apart = (l: Lamp, { w, h }: Lin) => Math.hypot(w - 2 * l.x, h - 2 * l.y) > Math.max(w, h) * 0.07;

/** Once the point is known: not on a lamp itself */
const free = (x: number, y: number, lamps: Lamp[], D: number) => lamps.every((l) => Math.hypot(l.x - x, l.y - y) > l.r * 1.5 + D * 0.008);

/** The common point: how far the copies lie from the places right opposite, and how likely that is chance */
export function commonPoint(img: Lin, lamps: Lamp[], y = grey(img), log?: (...a: unknown[]) => void) {
  const { w, h } = img, D = Math.max(w, h), reach = D * REACH, near = Math.max(1.5, D * NEAR);
  const seen = lamps.filter((l) => apart(l, img)).map((l) => ({ l, s: specks(img, y, w - l.x, h - l.y, reach).filter((s) => !lamps.some((q) => Math.hypot(q.x - s.x, q.y - s.y) < q.r * 1.5 + D * 0.012)).map((s) => ({ ...s, dx: s.x - (w - l.x), dy: s.y - (h - l.y) })) }));
  let best = { dx: 0, dy: 0, n: 0, odds: Infinity };
  // Among all specks, among the green ones, and around a green one
  for (const [only, from] of [[false, false], [true, true], [false, true]]) {
    const pool = only ? seen.map((e) => ({ l: e.l, s: e.s.filter((s) => s.green) })) : seen, all = pool.reduce((t, e) => t + e.s.filter((s) => s.green || !from).length, 0);
    for (const a of pool) for (const s of a.s) {
      if (from && !s.green) continue;
      let { dx, dy } = s, n = 0, chance = 0;
      for (let turn = 0; turn < 2; turn++) {
        let sx = 0, sy = 0;
        n = chance = 0;
        for (const e of pool) {
          const hit = e.s.filter((q) => Math.hypot(q.dx - dx, q.dy - dy) < near).sort((p, q) => q.up - p.up)[0];
          if (e !== a) chance += Math.min(1, e.s.length * (near / reach) ** 2);
          if (hit) { n++; sx += hit.dx; sy += hit.dy; }
        }
        if (n) { dx = sx / n; dy = sy / n; }
      }
      // How likely it is that so many copies agree by chance
      let p = 1, sum = 0;
      for (let k = 0; k < n - 1; k++) { sum += p; p *= chance / (k + 1); }
      const odds = Math.max(1e-9, 1 - Math.exp(-chance) * sum) * all;
      if (n > 1 && odds < best.odds) best = { dx, dy, n, odds };
    }
  }
  log?.('lamps', lamps.length, 'cand', seen.map((e) => e.s.length).join(), 'green', seen.map((e) => e.s.filter((s) => s.green).length).join(), best.n && `off ${(best.dx / D).toFixed(4)},${(best.dy / D).toFixed(4)} n ${best.n} odds ${best.odds.toExponential(1)}`);
  return { ...best, seen, copies: seen.flatMap((e) => e.s.filter((q) => Math.hypot(q.dx - best.dx, q.dy - best.dy) < near).slice(0, 1)) };
}

/** All copies of lamps in a photo; `lamps` only have to prove the common point, then the rest is looked for */
export function mirrored(img: Lin, lamps: Lamp[], log?: (...a: unknown[]) => void): Speck[] {
  const y = grey(img), at = commonPoint(img, lamps, y, log);
  if (at.odds > 0.005) return [];
  const near = Math.max(img.w, img.h) * NEAR, out: Speck[] = [...at.copies], faint = [...lamps, ...findLights(img, 88, 32)].filter((l) => free(img.w - l.x + at.dx, img.h - l.y + at.dy, lamps, Math.max(img.w, img.h)));
  const most = Math.max(...out.map((s) => s.r));
  for (const l of faint) for (const s of specks(img, y, img.w - l.x + at.dx, img.h - l.y + at.dy, near).slice(0, 1)) if (s.r < most * 1.6 && !out.some((o) => Math.hypot(o.x - s.x, o.y - s.y) < o.r + s.r + 3)) out.push(s);
  return out.slice(0, 24);
}

/** The same for the viewfinder: once the point is proven, only the places right opposite the lamps are looked at */
export class Copies {
  /** Copies in the frame: x, y, r in pixels of it */
  marks: (Speck & { life: number })[] = [];
  private at: { dx: number; dy: number } | null = null;
  /** Points that are being tried: how likely each is chance, and where its lamps were */
  private tries: { dx: number; dy: number; odds: number; been: Lamp[] }[] = [];
  private lost = 0;
  /** The picture is `z` times larger now; 0: the phone was turned, and the point has to be proven again */
  scale(z: number) {
    this.marks = [];
    this.tries = [];
    if (this.at) this.at = z ? { dx: this.at.dx * z, dy: this.at.dy * z } : null;
  }
  update(img: Lin, lamps: Lamp[], search: boolean, log?: (...a: unknown[]) => void) {
    const { w, h } = img, D = Math.max(w, h), near = Math.max(1.5, D * NEAR);
    if (!this.at && !search) return;
    const y = grey(img);
    if (search && (!this.at || this.lost > 3)) {
      const c = commonPoint(img, lamps, y, log);
      // A thing of the scene moves with the lamps, a copy the other way: when the camera has moved and the point is still the same, that is proof. Only green specks count: others are everywhere
      const all = c.seen.flatMap((e) => e.s.filter((s) => s.green).map((s) => ({ l: e.l, s }))), chance = Math.max(0.01, all.length * (near / (D * REACH)) ** 2);
      for (const t of this.tries) {
        const hits = all.filter(({ s }) => Math.hypot(s.dx - t.dx, s.dy - t.dy) < near), hit = hits.find(({ l }) => t.been.every((b) => Math.hypot(b.x - l.x, b.y - l.y) > D * 0.012));
        if (hit) { t.odds *= chance; t.been.push(hit.l); t.dx += (hit.s.dx - t.dx) / t.been.length; t.dy += (hit.s.dy - t.dy) / t.been.length; }
        else if (all.length && !hits.length) t.odds *= 2;
      }
      for (const { l, s } of all) if (!this.tries.some((t) => Math.hypot(s.dx - t.dx, s.dy - t.dy) < near)) this.tries.push({ dx: s.dx, dy: s.dy, odds: 1, been: [l] });
      this.tries = this.tries.filter((t) => t.odds < 3).sort((a, b) => a.odds - b.odds).slice(0, 24);
      const won = c.odds < 0.0002 ? c : this.tries.find((t) => t.odds < 0.0002);
      if (won) { this.at = { dx: won.dx, dy: won.dy }; this.lost = 0; this.tries = []; }
    }
    const { at } = this, old = this.marks;
    this.marks = [];
    if (!at) return;
    let sx = 0, sy = 0, n = 0;
    for (const l of lamps) {
      const px = w - l.x + at.dx, py = h - l.y + at.dy;
      if (!free(px, py, lamps, D)) continue;
      const s = specks(img, y, px, py, near * 1.6).filter((q) => q.r > 0)[0], was = old.filter((o) => Math.hypot(o.x - px, o.y - py) < D * 0.03).sort((a, b) => Math.hypot(a.x - px, a.y - py) - Math.hypot(b.x - px, b.y - py))[0];
      if (s) { this.marks.push({ ...s, r: was ? was.r * 0.7 + s.r * 0.3 : s.r, life: 1 }); const k = s.green ? 0.4 : 0.05; sx += (s.x - px) * k; sy += (s.y - py) * k; n++; }
      else if (was && was.life > 0.3) this.marks.push({ ...was, x: px, y: py, life: was.life - 0.12 });
    }
    if (n) { at.dx += sx / n; at.dy += sy / n; }
    if (search) this.lost = n ? 0 : this.lost + 1;
  }
}

/** The light of these specks: what is brighter than the picture between the places around them */
export function speckLight(img: Lin, all: Speck[], out = new Float32Array(img.w * img.h * 3)): Float32Array {
  const { w, h, d } = img;
  for (const s of all) {
    const R = Math.max(2.4, s.r * 1.6 + 1), O = R + Math.max(1.5, R * 0.35), n = Math.ceil(O);
    const at = TURN.map(([a, b]) => [a * O, b * O, Math.min(h - 1, Math.max(0, Math.floor(s.y + b * O))) * w + Math.min(w - 1, Math.max(0, Math.floor(s.x + a * O)))]);
    for (let y = Math.max(0, Math.floor(s.y) - n); y <= Math.min(h - 1, s.y + n); y++) for (let x = Math.max(0, Math.floor(s.x) - n); x <= Math.min(w - 1, s.x + n); x++) {
      const X = x + 0.5 - s.x, Y = y + 0.5 - s.y, k = 1 - Math.min(1, Math.max(0, (Math.hypot(X, Y) - R + 0.5) / (O - R + 0.5)));
      if (k <= 0) continue;
      const g = [0, 0, 0];
      let sum = 0;
      for (const [a, b, i] of at) { const e = 1 / ((X - a) ** 2 + (Y - b) ** 2 + 1); sum += e; for (let q = 0; q < 3; q++) g[q] += d[i * 3 + q] * e; }
      for (let q = 0, i = (y * w + x) * 3; q < 3; q++) out[i + q] = Math.max(out[i + q], k * Math.max(0, d[i + q] - g[q] / sum));
    }
  }
  return out;
}
