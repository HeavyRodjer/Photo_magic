import { findLights, type Lin } from './analysis';
import { Copies, type Lamp } from './mirror';

// Streaks of a smeared lens for the live viewfinder. A smear draws every lamp out in the same direction and to both sides, so
// a few lamps (or a few frames) prove the direction, and then the light along it is measured anew in every frame at each lamp
// and taken away. All of it works on a copy of about 480 px and takes a few milliseconds.

const DEG = Math.PI / 180;
/** From the axis of a streak to the clean picture beside it, shares of the long side */
const WIDTHS = [0.011, 0.018, 0.029, 0.045];
const GLOW = 40;
/** Long side of the picture all of this works on */
export const SMALL = 480;

/** A lamp and its round glow: the glow is no streak, and it is left out of every measure */
export interface Bulb { x: number; y: number; r: number; round: boolean; glow: Float32Array; reach: number }
/** A direction all lamps are drawn out in: radians, and how sure it is, 0..1 */
export interface Drift { th: number; sure: number; /** one lamp at least shows it beyond doubt, 0..1: needed once */ proof: number }
interface Side { th: number; sb: number; len: number; q: number; root: number; power: number; cut: boolean; /** even all along, with the same picture on both sides */ pure?: boolean }
/** Where the streak of a lamp runs: known from the search, used until the next one */
export interface Trail { x: number; y: number; th: number; sb: number; len: number; k: number; /** its lamp is outside the frame: it comes in here */ edge?: boolean; /** its lamp is outside this part of the frame, seen only without the zoom */ out?: boolean }
/** Such a trail for the photo: x, y, sb, len as shares of the picture, th, k */
export type Far = [x: number, y: number, th: number, sb: number, len: number, k: number];
const far = (t: Far, w: number, h: number): Trail => ({ x: t[0] * w, y: t[1] * h, th: t[2], sb: t[3], len: t[4] * Math.max(w, h), k: t[5], out: true });

const ramp = (a: number, b: number, x: number) => Math.min(1, Math.max(0, (x - a) / (b - a)));
const smooth = (a: number, b: number, x: number) => { const t = ramp(a, b, x); return t * t * (3 - 2 * t); };
const mid = (v: number[]) => v.sort((p, q) => p - q)[v.length >> 1] ?? 0;
/** Both sides of a streak are about equally bright */
const alike = (p: Side, o: Side) => (p.cut || o.cut ? 1 : ramp(4, 2.2, Math.max(p.root, o.root) / Math.max(1e-4, Math.min(p.root, o.root))));
/** Angle between two lines, 0..90 degrees */
const between = (a: number, b: number) => Math.abs((((a - b) / DEG + 90) % 180 + 180) % 180 - 90);

/** One small frame: its light, slightly smoothed against noise, and the lamps in it */
export class Frame {
  readonly y: Float32Array;
  readonly D: number;
  bulbs: Bulb[] = [];
  /** Lamps in a room or a street, 0..1: such a picture is held darker, so that the glow around them stays small */
  readonly lamps: number;
  /** The same for a photo that must only not get brighter: even small lamps count */
  readonly any: number;
  constructor(readonly img: Lin) {
    const { w, h, d } = img, y = (this.y = new Float32Array(w * h)), t = new Float32Array(w * h), D = (this.D = Math.max(w, h));
    for (let i = 0; i < y.length; i++) y[i] = (d[i * 3] + d[i * 3 + 1] + d[i * 3 + 2]) / 3;
    for (let v = 0, i = 0; v < h; v++) for (let x = 0; x < w; x++, i++) t[i] = (y[x ? i - 1 : i] + y[i] * 2 + y[x < w - 1 ? i + 1 : i]) / 4;
    for (let v = 0, i = 0; v < h; v++) for (let x = 0; x < w; x++, i++) y[i] = (t[v ? i - w : i] + t[i] * 2 + t[v < h - 1 ? i + w : i]) / 4;
    for (const level of [97, 88]) for (const l of findLights(img, level, 24)) {
      if (this.bulbs.length > 13 || l.r > D * 0.08 || this.bulbs.some((q) => Math.hypot(q.x - l.x, q.y - l.y) < q.r + l.r + D * 0.015)) continue;
      const o = ((l.y | 0) * w + (l.x | 0)) * 3;
      if (Math.min(d[o], d[o + 1], d[o + 2]) < (l.r > D * 0.005 ? 0.75 : 0.55)) continue; // the core of a lamp is blown out in every colour
      const ring: number[] = [];
      for (let i = 0; i < 24; i++) { const v = this.at(l.x + Math.cos(i * 0.262) * (l.r * 3 + 5), l.y + Math.sin(i * 0.262) * (l.r * 3 + 5)); if (!Number.isNaN(v)) ring.push(v); }
      if (ring.length <= 8 || mid(ring) >= 0.6) continue;
      // The root of a bright streak is blown out as well: what is joined to a lamp by white is no lamp of its own
      const joined = this.bulbs.findIndex((q) => Math.hypot(q.x - l.x, q.y - l.y) < D * 0.12 && Array.from({ length: 9 }, (_, i) => this.at(l.x + ((q.x - l.x) * (i + 1)) / 10, l.y + ((q.y - l.y) * (i + 1)) / 10)).every((v) => v > 0.65));
      if (joined >= 0 && (this.bulbs[joined].round || !l.round)) continue;
      if (joined >= 0) this.bulbs.splice(joined, 1);
      this.bulbs.push({ x: l.x, y: l.y, r: l.r, round: l.round, ...this.halo(l) });
    }
    const all = Float32Array.from({ length: Math.ceil(y.length / 11) }, (_, i) => y[i * 11]).sort(), median = all[all.length >> 1], bright = all[Math.floor(all.length * 0.9)];
    const size = (this.bulbs.reduce((s, b) => s + b.r, 0) / D) * 480, dim = 1 - ramp(0.42, 0.6, median);
    this.any = smooth(0.5, 2, size) * dim;
    this.lamps = smooth(3, 10, size) * dim * (1 - ramp(0.68, 0.78, bright)) * (0.5 + 0.5 * ramp(0.04, 0.2, median));
  }
  at(x: number, y: number) {
    return x < 0 || y < 0 || x >= this.img.w || y >= this.img.h ? NaN : this.y[(y | 0) * this.img.w + (x | 0)];
  }
  /** The bright root of a streak whose lamp is outside looks like a lamp itself */
  without(trails: Trail[]) {
    for (const t of trails) if (t.out) this.bulbs = this.bulbs.filter((l) => {
      const X = l.x - t.x, Y = l.y - t.y, a = X * Math.cos(t.th) + Y * Math.sin(t.th);
      return a < 0 || a > t.len || Math.abs(-X * Math.sin(t.th) + Y * Math.cos(t.th)) > t.sb * this.D * 0.6;
    });
  }
  /** Round glow: what the darker half of every ring around the lamp has in common, falling outwards */
  private halo(l: { x: number; y: number; r: number }) {
    const reach = this.D * 0.3, glow = new Float32Array(GLOW + 1), ring: number[] = [];
    for (let b = 0; b <= GLOW; b++) {
      const rho = (b / GLOW) ** 2 * reach;
      ring.length = 0;
      for (let k = 0; k < 24; k++) { const a = k * 0.2618 + b * 0.37, v = this.at(l.x + Math.cos(a) * rho, l.y + Math.sin(a) * rho); if (!Number.isNaN(v)) ring.push(v); }
      glow[b] = ring.length > 5 ? ring.sort((p, q) => p - q)[Math.floor(ring.length * 0.45)] : (glow[b - 1] ?? 1);
      if (b) glow[b] = Math.min(glow[b], glow[b - 1]);
    }
    const end = glow[GLOW];
    for (let b = 0; b <= GLOW; b++) glow[b] -= end;
    return { glow, reach };
  }
  /** Light beside a lamp without its round glow */
  private near(l: Bulb, x: number, y: number) {
    if (!l.reach) return this.at(l.x + x, l.y + y);
    const b = Math.sqrt(Math.hypot(x, y) / l.reach) * GLOW, i = Math.min(GLOW - 1, b | 0);
    return this.at(l.x + x, l.y + y) - (b >= GLOW ? 0 : l.glow[i] + (l.glow[i + 1] - l.glow[i]) * (b - i));
  }

  /** The light along one side of a lamp: how long it is, and how much it looks like light of the lens */
  private side(l: Bulb, th: number, width: number): Side | null {
    const { D } = this, sb = width * D, dx = Math.cos(th), dy = Math.sin(th), step = D / 200, e: number[] = [], bg: number[] = [], tilt: number[] = [];
    const px = (t: number, o: number) => this.near(l, dx * t - dy * o, dy * t + dx * o), mean = (t: number, o: number, k: number) => (px(t, o - k) + px(t, o) + px(t, o + k)) / 3;
    let miss = 0, n = 0, cut = false, white = 0, gap = l.r * 1.3 + D * 0.008;
    const late = gap + D * 0.06;
    for (let t = gap; t < D * 0.3; t += step) {
      const c = mean(t, 0, sb * 0.2), a = mean(t, sb, sb * 0.15), b = mean(t, -sb, sb * 0.15), s = Math.max(a, b);
      if (Number.isNaN(c + s)) { cut = e.length * step < D * 0.05; break; }
      // Right at a strong lamp all is white and nothing can be measured yet
      if (!e.length && gap < late && c > 0.75 && c - s <= s * 0.012 + 0.0004) { gap = t + step; continue; }
      if (this.at(l.x + dx * t, l.y + dy * t) > 0.88) white++;
      e.push(c - s);
      bg.push(Math.max(0, s));
      tilt.push(Math.abs(a - b));
      if (c - s > s * 0.012 + 0.0004) { miss = 0; n = e.length; } else if (++miss > 3) break;
    }
    if (cut) return { th, sb: width, len: 0, q: 0, root: 0, power: 0, cut };
    if (n * step < D * 0.035) return null;
    // At its root the streak drowns in the glow of the lamp and grows out of it at first
    const near = e.slice(0, Math.min(n >> 1, Math.round((D * 0.1) / step))), root = near.indexOf(Math.max(...near));
    if (root > 2) { for (const l of [e, bg, tilt]) l.splice(0, root); n -= root; gap += root * step; }
    if (n * step < D * 0.035) return null;
    let m = e.slice(0, n).map((_, i) => mid(e.slice(Math.max(0, i - 2), Math.min(n, i + 3)))), low = m[0], rise = 0;
    // Light of a lamp only fades on its way: where it grows again, something of the scene begins
    for (let i = 0; i < n; i++) { low = Math.min(low, m[i]); if (m[i] > low + m[0] * 0.25) { n = i; m = m.slice(0, n); break; } rise = Math.max(rise, m[i] - low); }
    if (n * step < D * 0.035) return null;
    const part = Math.max(2, n >> 2), avg = (from: number, to: number) => m.slice(from, to).reduce((s, v) => s + v, 0) / (to - from), e0 = avg(0, part), end = avg(n - part, n);
    if (e0 <= 0) return null;
    const rel = mid(m.map((v, i) => v / (bg[i] + 0.02))), rough = e.slice(0, n).reduce((s, v, i) => s + Math.abs(v - m[i]), 0) / n / e0;
    // The bigger the lamp, the more light the lens can spread
    const most = l.reach ? Math.min(l.round ? 0.5 : 0.3, 0.22 + ((l.r / D) * 480) * 0.02) : 0.19;
    let q = ramp(0.01, 0.05, rel) * ramp(0.035, 0.09, (n * step) / D) * ramp(0.85, 0.55, end / e0) * ramp(0.4, 0.15, rise / e0) * ramp(0.4, 0.15, rough) * ramp(2.5, 1, mid(tilt.slice(0, n)) / e0) * ramp(0.4, 0.2, white / n) * ramp(most * 1.3, most, e0); // too bright for light of the lens: a tube, a cloud, a glare on glass
    if (q > 0) {
      // The cross profile: one soft hill
      const LN = 13, row = new Array<number>(LN).fill(0);
      for (let i = 0; i < n; i += 2) for (let j = 0; j < LN; j++) { const v = px(gap + i * step, ((j / (LN - 1)) * 2 - 1) * sb); if (!Number.isNaN(v)) row[j] += v; }
      const a = row[0], b = row[LN - 1], hill = row.map((v, j) => v - a - ((b - a) * j) / (LN - 1)), top = Math.max(...hill);
      let steep = 0;
      for (let j = 1; j < LN; j++) steep = Math.max(steep, Math.abs(hill[j] - hill[j - 1]) / (top || 1));
      q *= ramp(0.75, 0.5, steep);
    }
    return { th, sb: width, len: gap + n * step, q, root: e0, power: e0 * Math.sqrt(n), cut, pure: rough < 0.06 && mid(tilt.slice(0, n)) < e0 * 0.15 };
  }

  /** Directions in which the lamps are drawn out to both sides */
  drifts(): Drift[] {
    const N = 60, votes: { k: number; q: number; l: Bulb; cut: boolean }[] = [];
    let all = 0;
    for (const l of this.bulbs) {
      const prof = new Float32Array(N), cut: boolean[] = [], size = ramp(0.2, 1.8, l.r / (this.D / 480)) * (l.round ? 1 : 0.3); // a speck of light draws no long streak
      for (let k = 0; k < N; k++) for (const sb of WIDTHS) {
        const p = this.side(l, k * 3 * DEG, sb);
        if (!p || (!p.cut && p.q < 0.05)) continue;
        const o = this.side(l, k * 3 * DEG + Math.PI, sb);
        if (!o || (p.cut && o.cut)) continue;
        const q = size * (p.cut || o.cut ? 0.4 * Math.max(p.q, o.q) : Math.sqrt(p.q * o.q) * alike(p, o));
        if (q > prof[k]) { prof[k] = q; cut[k] = p.cut || o.cut; }
      }
      let most = 0;
      for (let k = 0; k < N; k++) if (prof[k] > 0.05 && prof[k] >= prof[(k + 1) % N] && prof[k] > prof[(k + N - 1) % N]) { votes.push({ k, q: prof[k], l, cut: cut[k] }); most = Math.max(most, prof[k]); }
      all += Math.max(most, size * 0.2); // a lamp without any streak speaks against a smear as well
    }
    const out: Drift[] = [];
    for (const v of [...votes].sort((a, b) => b.q - a.q)) {
      const th = v.k * 3 * DEG;
      if (out.some((o) => between(o.th, th) < 12)) continue;
      // Lamps in one row prove little along that row: it may be a tube, or a shelf with lights
      const inRow = (a: Bulb, b: Bulb) => between(Math.atan2(a.y - b.y, a.x - b.x), th) < 9;
      const same = votes.filter((q, i) => between(q.k * 3 * DEG, th) <= 6 && votes.findIndex((o) => o.l === q.l && between(o.k * 3 * DEG, th) <= 6) === i)
        .map((q) => (this.bulbs.some((o) => o !== q.l && Math.hypot(o.x - q.l.x, o.y - q.l.y) < this.D * 0.3 && inRow(o, q.l)) ? { ...q, q: q.q * 0.3 } : q));
      const total = same.reduce((s, q) => s + q.q, 0), best = Math.max(0, ...same.map((q) => (q.cut && same.length > 1 ? q.q / 0.4 : q.q))); // a lamp at the border shows one side only
      if (total) out.push({ th: Math.atan2(same.reduce((s, q) => s + q.q * Math.sin((q.k - v.k) * 3 * DEG), 0), same.reduce((s, q) => s + q.q * Math.cos((q.k - v.k) * 3 * DEG), 0)) + th, sure: Math.min(1, total * (same.length > 1 ? 1 : 0.8)) * ramp(0.1, 0.4, total / (all || 1)), proof: ramp(0.75, 0.95, best) });
    }
    return out.sort((a, b) => b.sure - a.sure).filter((d, i, l) => !l.slice(0, i).some((o) => between(o.th, d.th) < 10));
  }

  /** The streaks of every lamp in the known directions, always to both sides */
  trails(drifts: Drift[]): Trail[] {
    const out: Trail[] = [];
    for (const l of this.bulbs) for (const { th, sure } of drifts) {
      const pair = [0, Math.PI].map((turn) => {
        let top: Side | null = null, most = -1;
        for (const st of [4, 1.3]) {
          const from: number = top ? (top as Side).th : th + turn;
          for (let d = -2; d <= 2; d++) for (const sb of WIDTHS) {
            const f = this.side(l, from + d * st * DEG, sb), v = f ? f.power * (0.1 + f.q) : 0;
            if (f && v > most) { most = v; top = f; }
          }
        }
        // A wide streak is taken as a whole: beside the place where it still shines there is no clean picture to measure from
        for (const sb of WIDTHS) {
          const f: Side | null = top && !top.cut && sb > top.sb ? this.side(l, top.th, sb) : null;
          if (f && f.power > top!.power * 1.06 && f.q > top!.q * 0.6) top = f;
        }
        return top as Side | null;
      });
      const other = (i: number) => (!pair[i] ? 0 : pair[i]!.cut ? 0.6 : pair[i]!.q), both = pair[0] && pair[1] ? alike(pair[0], pair[1]) : 0;
      pair.forEach((s, i) => {
        // A lens never draws a lamp out to one side only: that is a post, a door, a reflection
        const k = s ? sure * both * smooth(0.02, 0.22, s.q) * smooth(0, 0.15, other(1 - i)) : 0;
        if (s && k > 0.02) out.push({ x: l.x, y: l.y, th: s.th, sb: s.sb, len: s.len, k });
      });
    }
    return out;
  }

  /** Streaks of lamps outside the frame: they come in over the border in the proven direction and fade on their way. No lamp
   *  speaks for them, so they have to be long and pure: a door or a strip of wall beside the border is not */
  strangers(drifts: Drift[], own: Trail[]): Trail[] {
    const { w, h } = this.img, { D } = this, found: { l: Bulb; f: Side; sure: number }[] = [], gap = D / 60;
    for (const { th, sure } of drifts) if (sure > 0.5) for (const turn of [0, Math.PI]) {
      const dx = Math.cos(th + turn), dy = Math.sin(th + turn), places: [number, number][] = [];
      if (Math.abs(dy) > 0.35) for (let x = gap; x < w; x += gap) places.push([x, dy > 0 ? 1 : h - 1]);
      if (Math.abs(dx) > 0.35) for (let y = gap; y < h; y += gap) places.push([dx > 0 ? 1 : w - 1, y]);
      for (const [x, y] of places) for (const d of [-5, 0, 5]) for (const sb of [WIDTHS[1], WIDTHS[2]]) {
        const l = { x, y, r: 0, round: false, glow: new Float32Array(0), reach: 0 }, f = this.side(l, th + turn + d * DEG, sb);
        if (f?.pure && f.q > 0.5 && f.len > D * 0.19) found.push({ l, f, sure });
      }
    }
    const out: Trail[] = [];
    for (const { l, f, sure } of found.sort((a, b) => b.f.q * b.f.power - a.f.q * a.f.power)) {
      // The far end of a streak that is known already
      const near = (t: Trail) => { const X = l.x - t.x, Y = l.y - t.y, a = X * Math.cos(t.th) + Y * Math.sin(t.th); return a > -D * 0.02 && a < t.len * 1.5 + D * 0.05 && Math.abs(-X * Math.sin(t.th) + Y * Math.cos(t.th)) < (t.sb + f.sb) * D; };
      if (out.length < 4 && !own.some(near) && !out.some(near)) out.push({ x: l.x, y: l.y, th: f.th, sb: f.sb, len: f.len, k: sure * smooth(0.5, 0.8, f.q), edge: true });
    }
    return out;
  }

  /** The light of the streaks in this frame, linear RGB */
  light(trails: Trail[]): Float32Array {
    const { D, img: { w, h } } = this, out = new Float32Array(w * h * 3);
    for (const t of trails) {
      const l = t.edge || t.out ? { x: t.x, y: t.y, r: 0, round: false, glow: new Float32Array(0), reach: 0 } : this.bulbs.find((q) => Math.hypot(q.x - t.x, q.y - t.y) < 1.5);
      if (l) this.beam(out, l, t);
    }
    // A streak that crosses another lamp must not put it out
    for (const l of trails.length ? this.bulbs : []) {
      if (l.r < D * 0.008 && !(this.at(l.x, l.y) > 0.85)) continue; // a bright spot of the streak itself
      const R = l.r * 1.5 + 3;
      for (let y = Math.max(0, Math.floor(l.y - R)); y <= Math.min(h - 1, l.y + R); y++) for (let x = Math.max(0, Math.floor(l.x - R)); x <= Math.min(w - 1, l.x + R); x++) {
        const k = smooth(l.r * 0.9, R, Math.hypot(x + 0.5 - l.x, y + 0.5 - l.y));
        for (let q = 0; q < 3; q++) out[(y * w + x) * 3 + q] *= k;
      }
    }
    return out;
  }

  /** One streak: what it adds to the line between the clean places on both sides, as the median along it, so that things of the
   *  scene which it crosses stay out of the measure */
  private beam(out: Float32Array, l: Bulb, s: Trail) {
    const { D, img: { w, h, d } } = this, R = 40, M = 15, c = (M - 1) / 2, half = s.sb * D * 1.5, from = l.r * 1.3 + D * 0.006, to = Math.min(s.out ? D * 3 : D * 0.7, s.len * 1.25 + D * 0.01), step = (to - from) / R;
    let dx = Math.cos(s.th), dy = Math.sin(s.th), off = 0;
    // The axis: the middle of the light at every place, and the straight line through those middles
    const mids: [number, number][] = [];
    for (let i = 0; i < R * 0.8; i++) {
      const t = from + (i + 0.5) * step;
      if (Number.isNaN(this.at(l.x + dx * t, l.y + dy * t))) continue;
      const v = Array.from({ length: M }, (_, j) => this.near(l, dx * t - dy * ((j - c) / c) * half, dy * t + dx * ((j - c) / c) * half)), a = v[0], b = v[M - 1];
      let sum = 0, at = 0;
      const e = v.map((q, j) => Math.max(0, q - a - ((b - a) * j) / (M - 1))), top = Math.max(...e) * 0.4;
      e.forEach((q, j) => { q = Math.max(0, q - top); sum += q; at += q * ((j - c) / c) * half; });
      if (sum > 0) mids.push([t, at / sum]);
    }
    if (mids.length > 8) {
      const n = mids.length >> 1, turn = Math.atan(mid(mids.slice(0, n).map((p, i) => (mids[i + n][1] - p[1]) / (mids[i + n][0] - p[0]))));
      if (Math.abs(turn) < 5 * DEG) {
        off = Math.max(-half * 0.4, Math.min(half * 0.4, mid(mids.map(([t, o]) => o - Math.tan(turn) * t))));
        dx = Math.cos(s.th + turn);
        dy = Math.sin(s.th + turn);
      }
    }
    if (s.edge) { // it moves along the border with the camera
      if (Math.abs(dy) > Math.abs(dx)) s.x -= off / dy; else s.y += off / dx;
    }
    const ox = l.x - dy * off, oy = l.y + dx * off, raw = new Float32Array(R * M * 3), v = new Float32Array(R * M * 3), win: number[] = [], beside = [0, 1].map(() => new Float32Array(R * 3));
    for (let i = 0; i < R; i++) {
      const t = from + (i + 0.5) * step;
      for (let q = 0; q < 3; q++) {
        const at = (o: number, k = 0) => { const X = (ox + dx * (t + k) - dy * o) | 0, Y = (oy + dy * (t + k) + dx * o) | 0; return X < 0 || Y < 0 || X >= w || Y >= h ? NaN : d[(Y * w + X) * 3 + q]; };
        const two = (o: number) => (at(o, -step / 4) + at(o, step / 4)) / 2, p = (two(-half) + two(-half * 0.87)) / 2, n = (two(half) + two(half * 0.87)) / 2;
        const a = Number.isNaN(p) ? n : p, b = Number.isNaN(n) ? p : n; // beside the border only one side can be seen
        beside[0][i * 3 + q] = a;
        beside[1][i * 3 + q] = b;
        for (let j = 0; j < M; j++) { const e = two(((j - c) / c) * half); raw[(i * M + j) * 3 + q] = e > 0.95 ? NaN : e - a - ((b - a) * j) / (M - 1); }
      }
    }
    for (let q = 0; q < 3; q++) for (let j = 0; j < M; j++) {
      const run = new Array<number>(R).fill(NaN);
      for (let i = 0; i < R; i++) {
        const reach = Math.max(2, Math.round(((from + i * step) * 0.25) / step)), jump = Math.max(1, reach / 4);
        win.length = 0;
        for (let u = -reach; u <= reach; u += jump) { const p = i + Math.round(u); if (p >= 0 && p < R) { const e = raw[(p * M + j) * 3 + q]; if (!Number.isNaN(e)) win.push(e); } }
        if (win.length) run[i] = Math.max(0, mid(win));
      }
      let top = run.findIndex((e) => !Number.isNaN(e)), low = Infinity; // before it all is white
      if (top < 0) continue;
      for (let p = 0; p < top; p++) run[p] = run[top];
      for (let i = top; i < R / 4; i++) if (run[i] > run[top]) top = i;
      for (let i = 0; i < R; i++) {
        if (i >= top && !Number.isNaN(run[i])) low = Math.min(low * 1.02, run[i]); // from its brightest place on it only fades
        v[(i * M + j) * 3 + q] = i < top ? run[i] : low;
      }
    }
    const [left, right] = beside.map((l) => l.map((_, n) => mid([-6, -3, 0, 3, 6].map((o) => l[n + o]).filter((e) => e >= 0)))), lit = new Float32Array(v.length);
    for (let i = 0; i < R; i++) for (let j = 0; j < M; j++) {
      const k = s.k * (1 - smooth(0.7, 1, Math.abs(j - c) / c)) * (1 - smooth(0.72, 1, (i + 0.5) / R));
      // A streak looks the same on both sides of its axis, an edge does not
      for (let q = 0; q < 3; q++) lit[(i * M + j) * 3 + q] = k * Math.min(v[(i * M + j) * 3 + q], v[(i * M + M - 1 - j) * 3 + q] * 2.2 + 0.001);
    }
    const start = s.edge ? -half * 2 : l.r * 0.8, xs = [Math.min(0, start), to].flatMap((t) => [-half, half].map((o) => ox + dx * t - dy * o)), ys = [Math.min(0, start), to].flatMap((t) => [-half, half].map((o) => oy + dy * t + dx * o));
    const x0 = Math.max(0, Math.floor(Math.min(...xs))), x1 = Math.min(w - 1, Math.ceil(Math.max(...xs))), y0 = Math.max(0, Math.floor(Math.min(...ys))), y1 = Math.min(h - 1, Math.ceil(Math.max(...ys)));
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
      const X = x + 0.5 - ox, Y = y + 0.5 - oy, t = X * dx + Y * dy, o = -X * dy + Y * dx;
      if (t < start || t > to || Math.abs(o) >= half) continue;
      const r = Math.min(R - 1.001, Math.max(0, (t - from) / step - 0.5)), u = (o / half) * c + c, i = r | 0, j = Math.min(M - 2, u | 0), fr = r - i, fs = u - j, p = (i * M + j) * 3, k = s.edge ? 1 : smooth(start, from, t);
      for (let q = 0, z = (y * w + x) * 3; q < 3; q++) {
        const g = left[i * 3 + q] + ((right[i * 3 + q] - left[i * 3 + q]) * u) / (M - 1), e = Math.min(Math.max(0, d[z + q] - g), k * ((lit[p + q] * (1 - fs) + lit[p + 3 + q] * fs) * (1 - fr) + (lit[p + M * 3 + q] * (1 - fs) + lit[p + M * 3 + 3 + q] * fs) * fr));
        if (e > out[z + q]) out[z + q] = e; // where two streaks cross, the same light is not taken twice
      }
    }
  }
}

/** What the viewfinder remembers from frame to frame: a smear stays on the lens, the scene moves */
export class LensLight {
  private known: Drift[] = [];
  private trails: Trail[] = [];
  /** Streaks that come from lamps outside the zoomed part, for the photo */
  far: Far[] = [];
  /** Small copies of the lamps on the other side of the middle */
  readonly copies = new Copies();
  private next = 0;
  private last = 0;
  private w = 0;
  /** Lamps in the frame, 0..1, changing slowly */
  lamps = 0;
  /** Directions that are sure by now */
  get drifts(): Drift[] {
    return this.known.map(({ th, sure, proof }) => ({ th, sure: smooth(0.25, 0.5, sure * proof), proof })).filter((d) => d.sure > 0.02).slice(0, 2);
  }
  /** The phone was turned: the smear turns with it */
  turn() {
    for (const k of this.known) k.th += Math.PI / 2;
    this.trails = [];
    this.next = 0;
  }
  /** The light to take away from this frame, or null when there is none. `now` in ms; Infinity = search in any case (a still).
   *  `whole`: the frame without the zoom, when `img` is only the part `crop` (x, y, w, h, 0..1) of it */
  update(img: Lin, now: number, whole?: () => Lin, crop = [0, 0, 1, 1]): Float32Array | null {
    const f = new Frame(img), z = img.w / (this.w || img.w);
    this.w = img.w;
    if (z !== 1) for (const t of this.trails) { t.x *= z; t.y *= z; t.len *= z; } // the copy got smaller
    this.lamps += (f.lamps - this.lamps) * (this.last ? 1 - Math.exp((this.last - now) / 700) : 1);
    this.last = now;
    f.without(this.trails);
    // The same lamps a moment later
    const moved = new Map<string, Bulb | undefined>();
    this.trails = this.trails.flatMap((t) => {
      if (t.edge || t.out) return [t];
      const key = `${t.x},${t.y}`;
      if (!moved.has(key)) moved.set(key, f.bulbs.map((b) => [Math.hypot(b.x - t.x, b.y - t.y), b] as const).filter(([d]) => d < f.D * 0.06).sort((a, b) => a[0] - b[0])[0]?.[1]);
      const b = moved.get(key);
      return b ? [{ ...t, x: b.x, y: b.y }] : [];
    });
    const there = [...moved.values()].filter(Boolean).length;
    if (there * 2 < moved.size) this.next = now; // the picture went too far since the last frame: looked for at once
    this.copies.update(img, f.bulbs, now >= this.next);
    if (now >= this.next) {
      const all = whole ? new Frame(whole()) : f, seen = all.drifts().filter((d) => d.sure > 0.1), left = [...seen], first = !this.known.length;
      for (const k of this.known) {
        const i = left.findIndex((d) => between(d.th, k.th) < 9), d = i < 0 ? null : left.splice(i, 1)[0];
        // Lamps may leave the frame for a while: without any lamp nothing is learned and little is forgotten
        if (d) { k.th += ((((d.th - k.th) / DEG + 90) % 180 + 180) % 180 - 90) * DEG * 0.3; k.sure += (Math.max(d.sure, k.sure * 0.9) - k.sure) * 0.5 + d.sure * 0.15; k.proof = Math.max(k.proof, d.proof); } else k.sure *= all.bulbs.length ? 0.85 : 0.98;
        k.sure = Math.min(1, k.sure);
      }
      for (const d of left) this.known.push({ ...d, sure: d.sure * (first ? 1 : 0.5) });
      this.known = this.known.filter((k) => k.sure > 0.05).sort((a, b) => b.sure - a.sure).slice(0, 6);
      const drifts = this.drifts;
      this.far = drifts.length && whole ? all.trails(drifts).map((t): Far => [(t.x / all.img.w - crop[0]) / crop[2], (t.y / all.img.h - crop[1]) / crop[3], t.th, (t.sb * all.D * img.w) / (all.img.w * crop[2] * f.D), (t.len * img.w) / (all.img.w * crop[2] * f.D), t.k]).filter(([x, y]) => x < 0 || y < 0 || x > 1 || y > 1) : [];
      const out = this.far.map((t) => far(t, img.w, img.h));
      f.without(out);
      const own = drifts.length ? [...f.trails(drifts), ...out] : [], next = drifts.length ? [...own, ...f.strangers(drifts, own)] : [];
      if (this.trails.length) {
        // No sudden jumps: a streak comes and goes over a few searches
        const old = [...this.trails];
        for (const t of next) {
          const i = old.findIndex((o) => !o.edge === !t.edge && !o.out === !t.out && Math.hypot(o.x - t.x, o.y - t.y) < f.D * 0.05 && Math.cos(o.th - t.th) > 0.95), was = i < 0 ? null : old.splice(i, 1)[0];
          t.k = was ? was.k + (t.k - was.k) * 0.6 : t.k * 0.5;
        }
        if (drifts.length) for (const o of old) if ((o.k *= 0.75) > 0.15) next.push(o);
      }
      this.trails = next;
      this.next = now + (drifts.length ? 330 : 160);
    }
    return this.trails.length ? f.light(this.trails) : null;
  }
}

/** How much of the light goes from a pixel: something else that is blown out stays */
const share = (d: Float32Array, f: Float32Array, i: number) => 1 - smooth(0.93, 1, Math.min(d[i], d[i + 1], d[i + 2])) * (1 - smooth(0.1, 0.3, Math.max(f[i], f[i + 1], f[i + 2])));
/** The picture without this light; the viewfinder does the same in its shader */
export function without(d: Float32Array, f: Float32Array): Float32Array {
  const o = d.slice();
  for (let i = 0; i < o.length; i += 3) if (f[i] + f[i + 1] + f[i + 2] > 0) { const k = share(d, f, i); for (let q = i; q < i + 3; q++) o[q] = Math.max(d[q] - f[q] * k, d[q] * 0.2); }
  return o;
}

function shrink(img: Lin): Lin & { k: number } {
  const k = Math.max(1, Math.max(img.w, img.h) / SMALL), w = Math.max(1, Math.round(img.w / k)), h = Math.max(1, Math.round(img.h / k)), d = new Float32Array(w * h * 3), n = new Float32Array(w * h);
  for (let y = 0; y < img.h; y++) for (let x = 0; x < img.w; x++) {
    const o = Math.min(h - 1, (y / k) | 0) * w + Math.min(w - 1, (x / k) | 0), i = (y * img.w + x) * 3;
    n[o]++;
    for (let q = 0; q < 3; q++) d[o * 3 + q] += img.d[i + q];
  }
  for (let i = 0; i < d.length; i++) d[i] /= n[(i / 3) | 0];
  return { w, h, d, k };
}
/** The lamps of a photo, in its own pixels */
export const lampsOf = (img: Lin): Lamp[] => { const s = shrink(img); return new Frame(s).bulbs.map((b) => ({ x: b.x * s.k, y: b.y * s.k, r: b.r * s.k })); };
/** How much of a photo with lamps this is, 0..1 */
export const lampsIn = (img: Lin) => new Frame(shrink(img)).any;
/** Directions of a smeared lens in a photo the viewfinder has not seen; none when much of that light lies on people */
export function smearIn(img: Lin, people: Uint8Array): number[] {
  const lens = new LensLight();
  lens.update(shrink(img), Infinity);
  const th = lens.drifts.filter((d) => d.sure > 0.5).map((d) => d.th), f = th.length ? smearLight(img, th) : null;
  let all = 0, kept = 0;
  if (f) for (let i = 0; i < people.length; i++) { all += f[i * 3 + 1]; kept += (f[i * 3 + 1] * people[i]) / 255; }
  return kept < all * 0.2 ? th : [];
}
/** The light of the streaks in a photo whose directions the viewfinder has already proven, at the size of the photo */
export function smearLight(img: Lin, th: number[], out: Far[] = []): Float32Array | null {
  const s = shrink(img), { w, h, k } = s, f = new Frame(s), drifts = th.map((a) => ({ th: a, sure: 1, proof: 1 })), edge = out.map((t) => far(t, w, h));
  f.without(edge);
  const own = [...f.trails(drifts), ...edge], all = [...own, ...f.strangers(drifts, own)];
  if (!all.length) return null;
  const l = f.light(all), full = new Float32Array(img.d.length);
  for (let y = 0; y < img.h; y++) for (let x = 0; x < img.w; x++) {
    const u = Math.min(w - 1.001, Math.max(0, (x + 0.5) / k - 0.5)), v = Math.min(h - 1.001, Math.max(0, (y + 0.5) / k - 0.5)), i = (v | 0) * w + (u | 0), a = u % 1, b = v % 1;
    for (let q = 0; q < 3; q++) full[(y * img.w + x) * 3 + q] = (l[i * 3 + q] * (1 - a) + l[i * 3 + 3 + q] * a) * (1 - b) + (l[(i + w) * 3 + q] * (1 - a) + l[(i + w) * 3 + 3 + q] * a) * b;
  }
  return full;
}
