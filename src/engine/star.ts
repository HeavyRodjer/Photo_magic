import type { Lin } from './analysis';

// The star of a strong lamp. Grease on the lens draws several thin rays out of it, each to both sides and in a direction of its own. They all go
// through the lamp, so around it, in angle and distance, every ray is a straight ridge: brighter than the picture to its left and
// right, all along, and fading outwards. Edges of the scene are steps there and not ridges, and things that cross the way are short.

const TURNS = 180, RINGS = 36, BESIDE = [[-1, 1], [0, 1.6], [1, 1]] as const;
/** The light of a star around its lamp, linear RGB: rings from `r0` to `r1`, TURNS places on each */
export interface Star { r0: number; r1: number; light: Float32Array; /** the picture without it */ ground: Float32Array; /** how sure this is light of the lens, by this lamp alone, 0..1 */ proof: number }

const ramp = (a: number, b: number, x: number) => Math.min(1, Math.max(0, (x - a) / (b - a)));
const wrap = (a: number) => (a + TURNS * 2) % TURNS;
/** Rings are close together at the lamp */
export const ringAt = (r0: number, r1: number, i: number, n: number) => r0 + (r1 - r0) * (i / (n - 1)) ** 1.5;
const middle = (l: number[]) => {
  for (let i = 1; i < l.length; i++) { const v = l[i]; let j = i - 1; for (; j >= 0 && l[j] > v; j--) l[j + 1] = l[j]; l[j + 1] = v; }
  return l.length ? l[l.length >> 1] : NaN;
};

/** `known`: the rays of this lens are proven already, 0..1 */
export function starOf({ w, h, d }: Lin, l: { x: number; y: number; r: number }, known = 0): Star | null {
  const D = Math.max(w, h), N = TURNS, R = RINGS, r0 = l.r * 1.2 + D * 0.008, r1 = D * 0.36, rings = Array.from({ length: R }, (_, i) => ringAt(r0, r1, i, R)), raw = new Float32Array(R * N * 3).fill(NaN);
  for (let i = 0; i < R; i++) {
    const dr = Math.max(0.7, (rings[Math.min(R - 1, i + 1)] - rings[Math.max(0, i - 1)]) * 0.17);
    for (let a = 0; a < N; a++) {
      const c = Math.cos((a / N) * 2 * Math.PI), n = Math.sin((a / N) * 2 * Math.PI), o = (i * N + a) * 3, sum = [0, 0, 0];
      let ok = true;
      for (let t = -1; t <= 1 && ok; t++) {
        const u = l.x + c * (rings[i] + dr * t) - 0.5, v = l.y + n * (rings[i] + dr * t) - 0.5;
        if (!(ok = u >= 0 && v >= 0 && u < w - 1 && v < h - 1)) break;
        const p = ((v | 0) * w + (u | 0)) * 3, x = u % 1, y = v % 1;
        for (let q = 0; q < 3; q++) sum[q] += ((d[p + q] * (1 - x) + d[p + 3 + q] * x) * (1 - y) + (d[p + w * 3 + q] * (1 - x) + d[p + w * 3 + 3 + q] * x) * y) / 3;
      }
      if (ok && Math.min(...sum) <= 0.9) for (let q = 0; q < 3; q++) raw[o + q] = sum[q]; // blown out: nothing to measure
    }
  }
  // What stands out from both sides: the ring minus its opening
  const up = new Float32Array(raw.length).fill(NaN), ground = new Float32Array(raw.length), line = new Float32Array(N), ero = new Float32Array(N);
  for (let i = 0; i < R; i++) {
    const half = Math.min(N / 8, Math.round((0.14 + (D * 0.008) / rings[i]) / ((2 * Math.PI) / N)));
    for (let q = 0; q < 3; q++) {
      for (let a = 0; a < N; a++) { const m = raw[(i * N + a) * 3 + q], p = raw[(i * N + wrap(a - 1)) * 3 + q], n = raw[(i * N + wrap(a + 1)) * 3 + q]; line[a] = (m * 2 + (p >= 0 ? p : m) + (n >= 0 ? n : m)) / 4; }
      for (let a = 0; a < N; a++) { let m = Infinity; for (let k = -half; k <= half; k += 2) { const e = line[wrap(a + k)]; if (e < m) m = e; } ero[a] = m; }
      for (let a = 0; a < N; a++) {
        let m = 0;
        for (let k = -half; k <= half; k += 2) { const e = ero[wrap(a + k)]; if (e < Infinity && e > m) m = e; }
        up[(i * N + a) * 3 + q] = line[a] - m;
        ground[(i * N + a) * 3 + q] = m;
      }
    }
  }
  const lum = (v: Float32Array, o: number) => (v[o] + v[o + 1] + v[o + 2]) / 3, near = rings.findIndex((r) => r > D * 0.1);
  // A scene full of edges around the lamp: nothing there can be told from a ray
  const mess: number[] = [];
  for (let i = 2; i < near; i++) {
    let step = 0, sum = 0;
    for (let a = 0; a < N; a++) { const x = lum(ground, (i * N + a) * 3), y = lum(ground, (i * N + wrap(a + 3)) * 3); if (x > 0 && y > 0) { step += Math.abs(x - y); sum += x; } }
    mess.push(step / (sum + 1e-6));
  }
  const even = ramp(0.05, 0.035, middle(mess)) * ramp(D * 0.023, D * 0.018, l.r);
  if (!even) return null;
  // The colour of the lamp: what its glow adds to the picture farther out. Its rays have about the same
  const ring = (i: number, q: number) => { const v: number[] = []; for (let a = 0; a < N; a += 3) { const e = raw[(i * N + a) * 3 + q]; if (e >= 0) v.push(e); } return middle(v); };
  const tint = [0, 1, 2].map((q) => Math.max(0.002, ring(2, q) - ring(R >> 1, q)) || 0.002), white = Math.max(...tint);
  // Along every direction: the middle of what stands out nearby, only fading on its way
  const good = new Float32Array(N), rough = new Float32Array(N), power = new Float32Array(N), cut = new Uint8Array(N), light = new Float32Array(raw.length), win: number[] = [];
  const med = (a: number, i: number, q: number) => {
    win.length = 0;
    for (let k = -3; k <= 3; k++) if (i + k >= 0 && i + k < R) { const o = ((i + k) * N + a) * 3, e = q < 3 ? up[o + q] : lum(up, o); if (!Number.isNaN(e)) win.push(e); }
    return middle(win);
  };
  for (let a = 0; a < N; a++) {
    const m = rings.map((_, i) => med(a, i, 3));
    let top = m.findIndex((e) => !Number.isNaN(e)), end = 0, miss = 0;
    if (top < 0) { cut[a] = 1; continue; }
    for (let i = 1; i < near; i++) power[a] += Math.max(0, m[i]) * Math.sqrt(rings[i]) || 0;
    for (let i = top; i < R / 3; i++) if (m[i] > m[top]) top = i;
    for (let i = top; i < R; i++) {
      if (Number.isNaN(m[i])) { if (rings[i] < D * 0.06) cut[a] = 1; break; }
      if (m[i] > lum(ground, (i * N + a) * 3) * 0.01 + 0.0004) { end = i; miss = 0; } else if (++miss > 2) break;
    }
    if (end - top < 4) continue;
    let low = m[top], rise = 0, rel = 0, all = 0;
    for (let i = top; i <= end; i++) { const o = (i * N + a) * 3; low = Math.min(low, m[i]); rise = Math.max(rise, m[i] - low); rough[a] += Math.abs(lum(up, o) - m[i]) || 0; rel += m[i] / (lum(ground, o) + 0.02); all += m[i]; }
    rough[a] /= all;
    const own = [0, 1, 2].map((q) => {
      let sum = 0, least = Infinity;
      for (let i = 0; i <= end; i++) {
        const e = Math.max(0, med(a, Math.max(i, top), q));
        if (e >= 0) least = Math.min(least * 1.03, e);
        if (i >= top) sum += e || 0;
        light[(i * N + a) * 3 + q] = least === Infinity ? 0 : least * (1 - ramp(end * 0.8, end + 1, i));
      }
      return sum / ((tint[q] / white) * 0.5 + 0.5);
    });
    good[a] = ramp(0.03, 0.07, (rings[end] - r0) / D) * ramp(0.008, 0.035, rel / (end - top + 1)) * ramp(0.6, 0.3, rise / m[top]) * ramp(0.6, 0.3, rough[a]) * ramp(0.9, 0.6, m[end] / m[top]) * ramp(0.35, 0.6, Math.min(...own) / Math.max(...own));
  }
  // A lens draws to both sides: a post, a cable or an edge goes to one
  const k = good.map((v, a) => {
    let o = 0;
    if (v) for (let t = -5; t <= 5; t++) { const p = wrap(a + N / 2 + t); o = Math.max(o, cut[p] ? 0.5 : good[p]); }
    return Math.sqrt(v * Math.min(1, o * 1.5)) * v;
  });
  if (Math.max(...k) < 0.1) return null;
  // The proof: turned upside down the star is the same
  const soft = power.map((_, a) => (power[wrap(a - 1)] + power[a] * 2 + power[wrap(a + 1)]) / 4);
  let same = -1, all = 0, bad = 0;
  const part = cut.reduce((s, c) => s + c, 0) > N / 6; // beside the border there is little to compare
  for (let t = -2; t <= 2; t++) {
    const x: number[] = [], y: number[] = [];
    for (let a = 0; a < N; a++) { const p = wrap(a + N / 2 + t); if (!cut[a] && !cut[p]) { x.push(soft[a]); y.push(soft[p]); } }
    if (x.length < N / 3) continue;
    const mx = x.reduce((s, v) => s + v, 0) / x.length, my = y.reduce((s, v) => s + v, 0) / y.length;
    let xy = 0, xx = 0, yy = 0;
    x.forEach((v, i) => { xy += (v - mx) * (y[i] - my); xx += (v - mx) ** 2; yy += (y[i] - my) ** 2; });
    same = Math.max(same, xy / Math.sqrt(xx * yy + 1e-20));
  }
  for (let a = 0; a < N; a++) if (k[a] > 0.1) { all += power[a]; bad += power[a] * rough[a]; }
  const proof = ramp(0.35, 0.7, ramp(0.4, 0.55, same) * even * ramp(0.21, 0.17, bad / all)), sure = Math.max(proof, known * even * Math.max(ramp(0, 0.3, same) * ramp(0.3, 0.25, bad / all), part ? ramp(0.25, 0.15, bad / all) : 0));
  if (!(sure >= 0.05)) return null;
  // A thin ray is wider and higher here than in its measure: a little more is given, and what really stands out in the picture limits it
  const own = light.slice();
  for (let a = 0; a < N; a++) for (let i = 0; i < R; i++) for (let q = 0; q < 3; q++) {
    let m = 0;
    for (const [t, g] of BESIDE) { const b = wrap(a + t); m = Math.max(m, own[(i * N + b) * 3 + q] * Math.min(1, k[b] * 1.3) * g); }
    light[(i * N + a) * 3 + q] = m * sure;
  }
  return { r0, r1, light, ground, proof };
}

/** Its light (or the ground under it) at a place beside the lamp */
export function starAt(s: Star, v: Float32Array, X: number, Y: number, q: number) {
  const r = Math.hypot(X, Y);
  if (r >= s.r1 || r < s.r0 * 0.5) return 0;
  const u = ((Math.atan2(Y, X) / (2 * Math.PI) + 1) % 1) * TURNS, z = Math.min(RINGS - 1.001, Math.max(0, (r - s.r0) / (s.r1 - s.r0)) ** (1 / 1.5) * (RINGS - 1)), a = u | 0, i = z | 0, x = u - a, y = z - i, b = wrap(a + 1), o = i * TURNS;
  return (v[(o + a) * 3 + q] * (1 - x) + v[(o + b) * 3 + q] * x) * (1 - y) + (v[(o + TURNS + a) * 3 + q] * (1 - x) + v[(o + TURNS + b) * 3 + q] * x) * y;
}

/** Adds the light of a star to the map of a whole picture, never more than what really stands out there */
export function shine(out: Float32Array, { w, h, d }: Lin, l: { x: number; y: number }, s: Star) {
  for (let y = Math.max(0, Math.floor(l.y - s.r1)); y < Math.min(h, l.y + s.r1); y++) for (let x = Math.max(0, Math.floor(l.x - s.r1)); x < Math.min(w, l.x + s.r1); x++) {
    const X = x + 0.5 - l.x, Y = y + 0.5 - l.y, r = Math.hypot(X, Y), k = ramp(s.r0 * 0.5, s.r0, r), z = (y * w + x) * 3;
    if (r >= s.r1 || !k) continue;
    const e = [0, 1, 2].map((q) => starAt(s, s.light, X, Y, q) * k), room = e.map((_, q) => Math.max(0, d[z + q] - (r < s.r0 ? 0 : starAt(s, s.ground, X, Y, q))));
    const most = Math.max(...e) * 0.3 + 1e-5, part = Math.min(1, ...e.map((v, q) => ((room[q] + most) / (v + most)) * 1.3)); // all colours by about the same share: no tint is left
    for (let q = 0; q < 3; q++) out[z + q] += Math.min(e[q] * part, room[q]);
  }
}

/** Its rays one by one: direction and length */
export function spokes({ r0, r1, light }: Star): { th: number; len: number }[] {
  const e = (a: number, i: number) => { const o = (i * TURNS + wrap(a)) * 3; return light[o] + light[o + 1] + light[o + 2]; };
  const sum = Array.from({ length: TURNS }, (_, a) => { let s = 0; for (let i = 0; i < RINGS; i++) s += e(a, i); return s; }), top = Math.max(...sum);
  return sum.flatMap((s, a) => {
    if (s < top * 0.2 || s < sum[wrap(a - 1)] || s <= sum[wrap(a + 1)]) return [];
    let end = RINGS - 1;
    while (end && e(a, end) < 0.001) end--;
    return [{ th: (a / TURNS) * 2 * Math.PI, len: ringAt(r0, r1, end, RINGS) }];
  });
}
