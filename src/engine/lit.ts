import { findLights, type Lin } from './analysis';
import type { EraseOp } from './params';

// Streaks of a smeared lens anywhere: on a ceiling, a wall, a day sky or in the dark. The usual search trusts the dark around a
// lamp and the colour of its light; where it finds nothing, this one asks for the shape itself: a soft narrow beam that starts at a lamp,
// fades evenly on its way, goes on at the other side of the lamp, and runs the same way at the other lamps.

type Line = Extract<EraseOp, { kind: 'line' }>;
interface Ray { x: number; y: number; r: number; th: number; sb: number; len: number; s: number; e0: number; fade: number; rise: number; same: number; soft: number; even: number }

const DEG = Math.PI / 180;

/** From the axis to the background beside the streak, shares of the long side */
const WIDTHS = [0.011, 0.018, 0.03, 0.048];
interface Lamp { x: number; y: number; r: number; /** size and whiteness of the core */ core: number }
type Look = (x: number, y: number) => number;

/** Streaks on both sides of a lamp, in one line */
interface Pair { l: Lamp; p: Ray; q: Ray; th: number; sure: number }

const both = (a: Pair) => Math.min(a.p.s, a.q.s);
const along = (a: number, b: number) => Math.abs(Math.cos(a - b));

/** Lamps, reflexes, the sun: white and much brighter than what is around */
function lamps(img: Lin, at: Look): Lamp[] {
  const out: Lamp[] = [];
  for (const level of [99, 96, 92, 87]) for (const l of findLights(img, level, 40)) {
    if (l.r < 1.2 || out.some((q) => Math.hypot(q.x - l.x, q.y - l.y) < q.r + l.r + 4)) continue;
    const o = ((l.y | 0) * img.w + (l.x | 0)) * 3;
    if (Math.min(img.d[o], img.d[o + 1], img.d[o + 2]) < 0.75) continue;
    // A streak covers a few of the places around it, a white wall most of them
    const ring = Array.from({ length: 24 }, (_, i) => at(l.x + Math.cos(i * 0.262) * (l.r * 3 + 6), l.y + Math.sin(i * 0.262) * (l.r * 3 + 6))).filter((v) => !Number.isNaN(v)).sort((p, q) => p - q);
    if (ring.length > 8 && ring[ring.length >> 1] < at(l.x, l.y) * 0.72) {
      let sum = 0, n = 0;
      for (let y = -1; y <= 1; y += 0.5) for (let x = -1; x <= 1; x += 0.5) { const p = ((l.y + y * l.r * 0.6) | 0) * img.w + ((l.x + x * l.r * 0.6) | 0); if (p >= 0 && p * 3 < img.d.length) { sum += Math.min(img.d[p * 3], img.d[p * 3 + 1], img.d[p * 3 + 2]); n++; } }
      out.push({ x: l.x, y: l.y, r: l.r, core: l.r * (sum / n) ** 8 });
    }
  }
  return out.slice(0, 48);
}

/** How much a beam looks like lens light, 0..1: long, fading evenly, with one soft cross profile all along */
const trust = (f: Ray, D: number) => ramp(0.04, 0.13, f.len / D) * ramp(0.6, 0.38, f.fade) * ramp(0.2, 0.08, f.rise) * ramp(0.84, 0.93, f.same) * ramp(0.86, 0.66, f.soft) * ramp(0.1, 0.05, f.even);
const ramp = (a: number, b: number, x: number) => Math.min(1, Math.max(0, (x - a) / (b - a)));

/** Several white places in a row with a band nearly as bright between them: a tube, a trail, a thing, not light of the lens. 0..1 */
function inRow(all: Lamp[], { l, p, q, th }: Pair): number {
  const row = all.filter((o) => { const t = (o.x - l.x) * Math.cos(th) + (o.y - l.y) * Math.sin(th); return o !== l && Math.abs(-(o.x - l.x) * Math.sin(th) + (o.y - l.y) * Math.cos(th)) < p.sb && t < p.len * 1.1 && t > -q.len * 1.1; });
  return row.length > 1 ? 1 - ramp(0.54, 0.42, Math.sqrt(p.e0 * q.e0)) : 0;
}

/** `known`: streaks already found, more of them have to run the same way */
export function findLit(img: Lin, people: Uint8Array | null, known: Line[] = []): Line[] {
  // An edited photo may end below pure white: it is measured from its own brightest point
  let white = 0;
  for (let i = 0; i < img.d.length; i += 3) white = Math.max(white, Math.min(img.d[i], img.d[i + 1], img.d[i + 2]));
  if (white < 0.3) return [];
  if (white < 0.97) img = { ...img, d: img.d.map((v) => v / white) };
  const { w, h } = img, D = Math.max(w, h), step = D / 256, Y = new Float32Array(w * h);
  for (let i = 0; i < Y.length; i++) Y[i] = people && people[i] > 8 ? NaN : 0.2126 * img.d[i * 3] + 0.7152 * img.d[i * 3 + 1] + 0.0722 * img.d[i * 3 + 2];
  const at: Look = (x, y) => (x < 0 || y < 0 || x >= w || y >= h ? NaN : Y[(y | 0) * w + (x | 0)]);
  const all = lamps(img, at), found: Pair[] = [];
  const toLine = (f: Ray): Line => {
    const len = f.r + f.sb * 0.6 + f.len * 1.12;
    return { kind: 'line', a: [f.x / w, f.y / h], b: [(f.x + Math.cos(f.th) * len) / w, (f.y + Math.sin(f.th) * len) / h], w: (f.sb * 2.1) / D, auto: true, lit: true };
  };
  const best = (l: Lamp, th: number, ok: (f: Ray) => boolean) => {
    let top: Ray | null = null;
    for (const sb of WIDTHS) { const f = ray(at, l, th, sb * D, step, D); if (f && ok(f) && (!top || f.s > top.s)) top = f; }
    return top;
  };
  for (const l of all) {
    const rays: Ray[] = [], pairs: Pair[] = [];
    for (let a = 0; a < 360; a += 3) { const f = best(l, a * DEG, (f) => f.fade < 0.6 && f.e0 > 0.05); if (f) rays.push(f); }
    for (const p of rays) for (const q of rays) if (p.th < q.th && Math.cos(p.th - q.th) < -0.992) pairs.push({ l, p, q, th: (p.th + q.th - Math.PI) / 2, sure: 0 });
    const top = pairs.sort((a, b) => both(b) - both(a))[0];
    if (!top) continue;
    // A lamp that shines like a star has several such lines, a streak is alone
    const other = pairs.find((a) => along(a.th, top.th) < 0.9);
    if (both(top) < 0.003) continue;
    const q = Math.sqrt(trust(top.p, D) * trust(top.q, D)) * (1 - inRow(all, top)) * (other ? ramp(0.6, 0.35, both(other) / both(top)) : 1);
    if (q > 0.03) found.push({ ...top, sure: q });
  }
  const turns = known.map((o) => Math.atan2((o.b[1] - o.a[1]) * h, (o.b[0] - o.a[0]) * w));
  let sure: Pair | undefined = found.filter((a) => !turns.length || turns.some((t) => along(t, a.th) > 0.985)).sort((a, b) => b.sure - a.sure)[0];
  const beside = (l: Lamp, a: Pair) => Math.abs(-(l.x - a.l.x) * Math.sin(a.th) + (l.y - a.l.y) * Math.cos(a.th));
  // Every further lamp with the same direction adds to it, every other one with a line of its own takes away
  if (sure) {
    const it = sure, kin = found.filter((a) => a !== it && along(a.th, it.th) > 0.985 && beside(a.l, it) > it.p.sb * 1.5), odd = found.filter((a) => along(a.th, it.th) < 0.94);
    const sum = (list: Pair[]) => list.reduce((s, a) => s + a.sure, 0), proof = it.sure + sum(kin) - sum(odd);
    if (proof < (known.length ? 0.3 : 0.64)) sure = undefined;
  }
  if (!sure && !known.length) sure = crowd(at, all, step, D);
  if (!sure) return known.length ? [] : daylight(img, at, all, step, D, toLine);
  const base = sure;
  // The other lamps have the same smear on them: there a weaker one is enough
  // Clipped places inside a streak look like lamps too: on one line the whitest and largest is the lamp
  const reach = base.p.len + base.q.len, main = all.filter((l) => beside(l, base) < base.p.sb && Math.hypot(l.x - base.l.x, l.y - base.l.y) < reach).sort((a, b) => b.core - a.core)[0], out: Ray[] = [];
  for (const l of [main, ...all.filter((l) => l !== main).sort((a, b) => b.core - a.core)]) {
    const two: Ray[] = [];
    for (const back of [0, Math.PI]) {
      if (out.some((f) => { const t = (l.x - f.x) * Math.cos(f.th) + (l.y - f.y) * Math.sin(f.th), o = Math.abs(-(l.x - f.x) * Math.sin(f.th) + (l.y - f.y) * Math.cos(f.th)); return Math.hypot(t, o) > 1 && t > -f.sb && t < f.len + f.r + f.sb && o < f.sb; })) continue;
      const near: Ray[] = [], worth = (f: Ray) => f.s * f.same ** 2;
      for (let a = -6; a <= 6; a++) for (const sb of WIDTHS) {
        const f = ray(at, l, base.th + back + a * DEG, sb * D, step, D);
        if (f && f.fade < 0.6 && f.e0 > 0.05 && f.same > 0.8 && f.soft < 0.95 && f.even < 0.1 && f.rise < 0.12 && f.len > D * 0.03) near.push(f);
      }
      // The narrowest one that holds nearly all of the light: a wider one takes the glow of the lamp with it
      const most = Math.max(0, ...near.map(worth)), top = near.filter((f) => worth(f) > most * 0.85).sort((p, q) => p.sb - q.sb || worth(q) - worth(p))[0];
      if (top) two.push(top);
    }
    // One side alone may be a thing that stands there: a lit tower, a post, a cable of the lamp
    if (two.length > 1 || l === main) out.push(...two);
  }
  return out.map(toLine);
}

/** Dozens of lamps: no single streak is clean there, but a smear draws them all in one direction, and nothing else does that */
function crowd(at: Look, all: Lamp[], step: number, D: number): Pair | undefined {
  const N = 60, use = all.filter((l) => l.r < D * 0.04 && l.core > l.r * 0.5), votes = use.map(() => new Array<Pair | null>(N).fill(null)), weak = use.map(() => new Float32Array(N));
  const worth = (f: Ray | null) => (f && f.fade < 0.75 && f.e0 > 0.02 && f.same > 0.75 && f.soft < 1 && f.rise < 0.35 && f.len > 0.03 * D ? Math.min(1, f.len / (0.1 * D)) : 0);
  use.forEach((l, n) => {
    for (let a = 0; a < N; a++) for (const sb of [0.018, 0.03]) {
      const th = (a * Math.PI) / N, p = ray(at, l, th, sb * D, step, D), q = ray(at, l, th + Math.PI, sb * D, step, D), u = worth(p), v = worth(q), w = Math.min(u, v);
      weak[n][a] = Math.max(weak[n][a], w, 0.35 * Math.max(u, v));
      if (w > 0.36 && w > (votes[n][a]?.sure ?? 0) && !inRow(all, { l, p: p!, q: q!, th, sure: w })) votes[n][a] = { l, p: p!, q: q!, th, sure: w };
    }
  });
  const near = (a: number) => [(a + N - 1) % N, a, (a + 1) % N];
  const S = Array.from({ length: N }, (_, a) => weak.reduce((s, v) => s + Math.max(...near(a).map((b) => v[b])), 0)), top = Math.max(...S), a = S.indexOf(top);
  if (top - Math.max(...S.filter((_, i) => { const d = Math.abs(i - a); return Math.min(d, N - d) > 5; })) < 2) return;
  // Lamps in one row along the direction are one witness
  const same: Pair[] = [], th = (a * Math.PI) / N;
  for (const v of votes) {
    const best = near(a).map((b) => v[b]).filter((p) => !!p).sort((p, q) => q.sure - p.sure)[0];
    if (best && !same.some((p) => Math.abs(-(p.l.x - best.l.x) * Math.sin(th) + (p.l.y - best.l.y) * Math.cos(th)) < D * 0.02)) same.push(best);
  }
  return same.length > 3 ? { ...same.sort((p, q) => q.sure - p.sure)[0], th } : undefined;
}

/** The middle of the largest white places, with the radius that fits into them: a sun, also one cut by the edge of the photo */
function suns(img: Lin, D: number): { x: number; y: number; r: number }[] {
  const g = 4, W = Math.floor(img.w / g), H = Math.floor(img.h / g), far = new Float32Array(W * H), out: { x: number; y: number; r: number }[] = [];
  const get = (x: number, y: number) => (x < 0 || y < 0 || x >= W || y >= H ? 1e3 : far[y * W + x]);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) far[y * W + x] = whiteAt(img, x * g + 2, y * g + 2) > 0.93 ? 1e3 : 0;
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) far[y * W + x] = Math.min(far[y * W + x], get(x - 1, y) + 1, get(x, y - 1) + 1, get(x - 1, y - 1) + 1.4, get(x + 1, y - 1) + 1.4);
  for (let y = H - 1; y >= 0; y--) for (let x = W - 1; x >= 0; x--) far[y * W + x] = Math.min(far[y * W + x], get(x + 1, y) + 1, get(x, y + 1) + 1, get(x + 1, y + 1) + 1.4, get(x - 1, y + 1) + 1.4);
  const order = [...far.keys()].filter((i) => far[i] * g > D * 0.025 && far[i] < 900).sort((a, b) => far[b] - far[a]);
  for (const i of order) {
    const x = (i % W) * g + 2, y = Math.floor(i / W) * g + 2, r = far[i] * g;
    if (out.every((q) => Math.hypot(q.x - x, q.y - y) > q.r * 1.2 + r)) out.push({ x, y, r });
    if (out.length > 1) break;
  }
  return out;
}

const whiteAt = ({ d, w, h }: Lin, x: number, y: number) => { const o = ((y | 0) * w + (x | 0)) * 3; return x < 0 || y < 0 || x >= w || y >= h ? 0 : Math.min(d[o], d[o + 1], d[o + 2]); };

/** The sun by day: one long streak that stands alone. Several of them are a star of the lens blades or real rays, they stay */
function daylight(img: Lin, at: Look, all: Lamp[], step: number, D: number, toLine: (f: Ray) => Line): Line[] {
  const some: number[] = [];
  for (let y = 3; y < img.h; y += 7) for (let x = 3; x < img.w; x += 7) { const v = at(x, y); if (!Number.isNaN(v)) some.push(v); }
  if (some.sort((a, b) => a - b)[some.length >> 1] < 0.055) return [];
  const list: { f: Ray; v: number }[] = [];
  for (const q of suns(img, D)) for (let a = 0; a < 360; a += 3) for (const off of [-0.5, 0, 0.5]) {
    const th = a * DEG, x = q.x - Math.sin(th) * off * q.r, y = q.y + Math.cos(th) * off * q.r;
    let r = 0;
    while (r < D * 0.4 && whiteAt(img, x + Math.cos(th) * r, y + Math.sin(th) * r) > 0.85) r += 2;
    if (r < D * 0.4) for (const skip of [0, 0.05]) for (const sb of [0.011, 0.02, 0.036]) {
      const f = ray(at, { x, y, r: r + skip * D }, th, sb * D, step, D);
      if (f && f.fade < 0.75 && f.e0 > 0.02) list.push({ f, v: trust(f, D) * Math.min(0.3, f.len / D) });
    }
  }
  const one = list.sort((a, b) => b.v - a.v)[0];
  if (!one || one.v < 0.06 || list.some((o) => o.v > one.v * 0.55 && along(o.f.th, one.f.th) < 0.978)) return [];
  const pair = sides(at, all, step, D);
  if (pair.length && along(pair[0].th, one.f.th) > 0.978) return pair.map((f): Line => {
    const { a, b, w } = toLine(f);
    return evenWay(at, f, step) ? { ...cone(at, img, f, D, toLine), plain: { a, b, w } } : { ...toLine(f), fan: [1, 1] };
  });
  // One side of the sun is all there is to go by, so its line has to be exact to the end
  const fine = (from: Ray, turn: number, side: number, wide = 5) => {
    let top: Ray | null = null, most = 0;
    for (let a = -wide; a <= wide; a += 0.5) for (let o = -side; o <= side; o += 0.2) for (const sb of [0.011, 0.016, 0.024]) for (const skip of [0, 0.05]) {
      const th = from.th + turn + a * DEG, x = from.x - Math.sin(from.th) * o * D * 0.02, y = from.y + Math.cos(from.th) * o * D * 0.02;
      let r = 0;
      while (r < D * 0.4 && whiteAt(img, x + Math.cos(th) * r, y + Math.sin(th) * r) > 0.85) r += 2;
      const f = ray(at, { x, y, r: r + skip * D }, th, sb * D, step, D), v = f && f.fade < 0.75 && f.e0 > 0.02 && f.same > 0.75 ? f.s * f.same ** 2 / Math.sqrt(sb) : 0;
      if (v > most) { most = v; top = f; }
    }
    return top;
  };
  const f = fine(one.f, 0, 1) ?? one.f, back = fine(f, Math.PI, 0.8, 9);
  const two = back && back.len > D * 0.04 && back.soft < 0.86;
  // Real rays between clouds are faint and go one way too; the light of the lens is strong
  if ((!two && f.e0 < 0.3) || !evenWay(at, f, step)) return [];
  return [f, ...(two && evenWay(at, back, step) ? [back] : [])].map((f) => cone(at, img, f, D, toLine));
}

/** One side alone cannot tell the light from roofs, bricks and leaves under it, there it would leave a smear: only over a sky or a wall */
function evenWay(at: Look, f: Ray, step: number): boolean {
  const dx = Math.cos(f.th), dy = Math.sin(f.th), v: number[] = [];
  for (const o of [-2 * f.sb, 2 * f.sb]) for (let t = f.r + f.sb; t < f.r + f.len * 1.6; t += step) {
    const [a, b, m, c, d] = [-2, -1, 0, 1, 2].map((k) => at(f.x + dx * (t + k * step) - dy * o, f.y + dy * (t + k * step) + dx * o)), rough = Math.max(Math.abs(a + d - 2 * m), Math.abs(b - m), Math.abs(c - m)) / (m + 0.02);
    if (!Number.isNaN(rough)) v.push(rough);
  }
  return v.length > 0 && v.sort((a, b) => a - b)[Math.floor(v.length * 0.65)] < 0.12;
}

/** A streak of the sun is a long narrow cone: its axis and its width are measured along the way */
function cone(at: Look, img: Lin, f: Ray, D: number, toLine: (f: Ray) => Line): Line {
  const plain: Line = { ...toLine({ ...f, sb: f.sb * 1.3, len: f.len * 2.5 }), fan: [1, 1] }, dx = Math.cos(f.th), dy = Math.sin(f.th), P = 41, half = Math.max(0.03 * D, f.sb * 2.2), spots: { t: number; mid: number; size: number }[] = [];
  const parts = 6;
  for (let p = 0; p < parts; p++) {
    const from = f.r + f.sb * 0.6 + (f.len * p) / parts, rows: number[][] = [];
    for (let i = 0; i < 24; i++) {
      const t = from + (f.len / parts) * (i / 24), row = Array.from({ length: P }, (_, j) => { const o = ((j / (P - 1)) * 2 - 1) * half; return at(f.x + dx * t - dy * o, f.y + dy * t + dx * o); });
      if (!row.some((v) => Number.isNaN(v))) rows.push(row);
    }
    if (rows.length < 8) continue;
    // Steps from lane to lane, the middle one of all rows: things of the scene cross the streak, they do not follow it
    const line = [0];
    for (let j = 1; j < P; j++) line.push(line[j - 1] + rows.map((r) => r[j] - r[j - 1]).sort((a, b) => a - b)[rows.length >> 1]);
    const c = P >> 1, low = (l: number, r: number) => { let b = l; for (let j = l; j <= r; j++) if (line[j] < line[b]) b = j; return b; }, l = low(0, c - 3), r = low(c + 3, P - 1);
    const over = line.map((v, j) => (j < l || j > r ? 0 : Math.max(0, v - line[l] - ((line[r] - line[l]) * (j - l)) / (r - l)))), top = Math.max(...over);
    if (top < 0.01) continue;
    const use = over.map((v) => Math.max(0, v - top * 0.15)), sum = use.reduce((a, b) => a + b), mid = use.reduce((a, v, j) => a + v * j, 0) / sum, dev = Math.sqrt(use.reduce((a, v, j) => a + v * (j - mid) ** 2, 0) / sum);
    const px = (2 * half) / (P - 1);
    spots.push({ t: from + f.len / parts / 2, mid: (mid - c) * px, size: Math.max(dev * px * 2.3, D * 0.006) });
  }
  if (spots.length < 4) return plain;
  const fit = (get: (q: (typeof spots)[0]) => number): [number, number] => {
    const n = spots.length, mt = spots.reduce((a, q) => a + q.t, 0) / n, mv = spots.reduce((a, q) => a + get(q), 0) / n, k = spots.reduce((a, q) => a + (q.t - mt) * (get(q) - mv), 0) / spots.reduce((a, q) => a + (q.t - mt) ** 2, 0);
    return [mv - k * mt, k];
  };
  const [m0, mk] = fit((q) => q.mid), [s0, sk] = fit((q) => q.size), len = f.r + f.len * 2.5, mean = s0 + sk * (f.r + f.len * 0.6), size = (t: number) => Math.min(2.2, Math.max(0.35, (s0 + sk * t) / mean));
  const a = [f.x - dy * m0, f.y + dx * m0], e = m0 + mk * len;
  return { ...plain, a: [a[0] / img.w, a[1] / img.h], b: [(f.x + dx * len - dy * e) / img.w, (f.y + dy * len + dx * e) / img.h], w: (mean * 2) / D, fan: [size(0), size(len)] };
}

/** Around the sun all is white, so its streak shows only further away, and not always in line with the middle of the white place */
function sides(at: Look, all: Lamp[], step: number, D: number): Ray[] {
  const sun = [...all].sort((a, b) => b.core - a.core)[0];
  if (!sun || sun.r < D * 0.02 || sun.core < sun.r * 0.6) return [];
  const list: { f: Ray; off: number; t: number }[] = [];
  for (let a = 0; a < 360; a += 2) for (const off of [-0.5, -0.25, 0, 0.25, 0.5]) for (const skip of [0, 0.03, 0.06, 0.1]) for (const sb of WIDTHS) {
    const th = a * DEG, x = sun.x - Math.sin(th) * off * sun.r, y = sun.y + Math.cos(th) * off * sun.r, f = ray(at, { x, y, r: sun.r + skip * D }, th, sb * D, step, D), t = f && f.fade < 0.6 && f.e0 > 0.02 ? trust(f, D) : 0;
    if (t > 0.5) list.push({ f: f!, off, t });
  }
  let top: Ray[] = [], most = 0.75;
  for (const p of list) for (const q of list) if (p.f.th < q.f.th && Math.cos(p.f.th - q.f.th) < -0.992 && Math.abs(p.off + q.off) < 0.3) {
    const t = Math.sqrt(p.t * q.t);
    if (t > most) { most = t; top = [p.f, q.f]; }
  }
  // Over an open sky it goes on, too faint to be sure of
  return top.map((f) => ({ ...f, len: f.len * 2.5 }));
}

function ray(at: (x: number, y: number) => number, l: { x: number; y: number; r: number }, th: number, sb: number, step: number, D: number): Ray | null {
  const dx = Math.cos(th), dy = Math.sin(th), e: number[] = [], sides: number[] = [];
  const mean = (t: number, s: number, half: number) => {
    let sum = 0;
    for (let i = -2; i <= 2; i++) { const o = s + (i / 2) * half; sum += at(l.x + dx * t - dy * o, l.y + dy * t + dx * o); }
    return sum / 5;
  };
  for (let t = l.r + sb * 0.6, n = 0; n < 130; n++, t += step) {
    const c = mean(t, 0, sb * 0.3), side = Math.max(mean(t, sb, sb * 0.2), mean(t, -sb, sb * 0.2));
    if (Number.isNaN(c + side)) break; // the edge of the photo, or a person
    e.push(c - side);
    sides.push(side);
  }
  if (e.length < 5) return null;
  // One place with something bright or dark beside it does not count
  const m = e.map((_, i) => { const v = e.slice(Math.max(0, i - 2), i + 3).sort((p, q) => p - q); return v[v.length >> 1]; });
  let n = 0;
  let least = m[0];
  while (n < m.length && m[n] > Math.max(0.01, sides[n] * 0.045) && m[n] < least + m[0] * 0.15) { least = Math.min(least, m[n]); n++; }
  if (n < 5) return null;
  const third = Math.max(2, Math.round(n / 4)), avg = (from: number, to: number) => m.slice(from, to).reduce((s, v) => s + v, 0) / (to - from);
  const e0 = avg(0, third), end = avg(n - third, n);
  let rise = 0, low = m[0];
  for (let i = 1; i < n; i++) { low = Math.min(low, m[i]); rise = Math.max(rise, m[i] - low); }
  // Lens light has one and the same soft cross profile all along; things of the scene do not
  const LN = 17, rows: number[][] = [], sum = new Array<number>(LN).fill(0);
  for (let i = 0; i < n; i++) {
    const t = l.r + sb * 0.6 + i * step, row = Array.from({ length: LN }, (_, j) => { const o = ((j / (LN - 1)) * 2 - 1) * sb * 1.1; return (at(l.x + dx * t - dy * o, l.y + dy * t + dx * o) + at(l.x + dx * (t + step / 2) - dy * o, l.y + dy * (t + step / 2) + dx * o)) / 2; });
    if (row.some((v) => Number.isNaN(v))) continue;
    const a = row[0], b = row[LN - 1], f = row.map((v, j) => v - a - ((b - a) * j) / (LN - 1));
    rows.push(f);
    f.forEach((v, j) => (sum[j] += v));
  }
  if (rows.length < 4) return null;
  const norm = (f: number[]) => Math.sqrt(f.reduce((p, v) => p + v * v, 1e-9)), N0 = norm(sum);
  const like = rows.map((f) => f.reduce((p, v, j) => p + v * sum[j], 0) / N0 / norm(f)).sort((p, q) => p - q), top = Math.max(...sum);
  let soft = 0;
  for (let j = 2; j < LN; j++) soft = Math.max(soft, Math.abs(sum[j] - sum[j - 2]) / top);
  const same = like[Math.floor(like.length * 0.25)], even = e.slice(0, n).reduce((p, v, i) => p + Math.abs(v - m[i]), 0) / n / e0;
  const s = m.slice(0, n).reduce((p, v) => p + v, 0) * step / D;
  return { x: l.x, y: l.y, r: l.r, th, sb, len: n * step, s, e0, fade: end / e0, rise: rise / e0, same, soft, even };
}
