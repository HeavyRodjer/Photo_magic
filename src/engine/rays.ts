import type { Lin } from './analysis';
import { withoutBeam } from './beam';
import { rest } from './pace';
import type { EraseOp } from './params';

// Streaks of the sun on a smeared lens. The sun is found first, then the straight soft rays that start at it, whatever they lie over.
// When it is just outside the photo, they come from the bright upper edge. A ray counts only when it behaves like added light:
// one shape, one colour, a strength that goes down steadily. Trunks, poles, wires and contrails do not.

type F = Record<string, number>;
const med = (v: number[], q = 0.5) => (v.length ? v.sort((a, b) => a - b)[Math.min(v.length - 1, Math.floor(v.length * q))] : NaN);
function shrink(im: Lin, k: number): Lin {
  const w = Math.round(im.w / k), h = Math.round(im.h / k), d = new Float32Array(w * h * 3);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const x0 = Math.floor(x * im.w / w), x1 = Math.max(x0 + 1, Math.floor((x + 1) * im.w / w)), y0 = Math.floor(y * im.h / h), y1 = Math.max(y0 + 1, Math.floor((y + 1) * im.h / h)), n = (x1 - x0) * (y1 - y0); for (let c = 0; c < 3; c++) { let s = 0; for (let j = y0; j < y1; j++) for (let i = x0; i < x1; i++) s += im.d[(j * im.w + i) * 3 + c]; d[(y * w + x) * 3 + c] = s / n; } }
  return { w, h, d };
}
interface Cand { x: number; y: number; th: number; w: number; t0: number; t1: number; v: number }
/** Straight soft ridges: the middle is brighter than both sides nearly all the way, whatever is behind */
async function ridges(im: Lin): Promise<Cand[]> {
  const { w: W, h: H } = im, D = Math.max(W, H), G = new Float32Array(W * H), out: Cand[] = [];
  for (let i = 0; i < G.length; i++) G[i] = Math.sqrt(0.2126 * im.d[i * 3] + 0.7152 * im.d[i * 3 + 1] + 0.0722 * im.d[i * 3 + 2]);
  const at = (x: number, y: number) => (x < 0 || y < 0 || x >= W || y >= H ? NaN : G[(y | 0) * W + (x | 0)]);
  const R = Math.hypot(W, H) / 2, st = 3, N = Math.ceil((2 * R) / st);
  for (let a = 0; a < 180; a += 1.5) {
    if (a % 6 === 0) await rest();
    const th = (a * Math.PI) / 180, dx = Math.cos(th), dy = Math.sin(th);
    for (let rho = -R; rho < R; rho += 2) {
      const cx = W / 2 - dy * rho, cy = H / 2 + dx * rho;
      for (const w of [0.009 * D, 0.018 * D, 0.034 * D]) {
        let sum = 0, from = 0, best = 0, b0 = 0, b1 = 0;
        for (let k = 0; k < N; k++) {
          const t = -R + k * st, x = cx + dx * t, y = cy + dy * t;
          const c = (at(x, y) + at(x - dy * w * 0.25, y + dx * w * 0.25) + at(x + dy * w * 0.25, y - dx * w * 0.25)) / 3;
          const l = (at(x - dy * w, y + dx * w) + at(x - dy * w * 1.3, y + dx * w * 1.3)) / 2, r = (at(x + dy * w, y - dx * w) + at(x + dy * w * 1.3, y - dx * w * 1.3)) / 2;
          const e = c - Math.max(l, r);
          if (Number.isNaN(e)) { sum = 0; from = k + 1; continue; }
          sum += Math.max(-1, Math.min(1, e / 0.03)) - 0.12;
          if (sum <= 0) { sum = 0; from = k + 1; } else if (sum > best) { best = sum; b0 = from; b1 = k; }
        }
        if (best * st > 0.07 * D) out.push({ x: cx, y: cy, th, w, t0: -R + b0 * st, t1: -R + b1 * st, v: (best * st) / D });
      }
    }
  }
  out.sort((p, q) => q.v - p.v);
  const keep: Cand[] = [];
  for (const c of out) {
    const mt = (c.t0 + c.t1) / 2, mx = c.x + Math.cos(c.th) * mt, my = c.y + Math.sin(c.th) * mt;
    if (keep.some((k) => { const o = Math.abs(-(mx - k.x) * Math.sin(k.th) + (my - k.y) * Math.cos(k.th)), t = (mx - k.x) * Math.cos(k.th) + (my - k.y) * Math.sin(k.th); return o < 0.03 * D && Math.abs(Math.sin(k.th - c.th)) < 0.2 && t > k.t0 - 10 && t < k.t1 + 10; })) continue;
    keep.push(c);
    if (keep.length > 11) break;
  }
  return keep;
}
/** im: same scale as the candidate. Orients the candidate from its bright end and measures what tells light from things */
function feat(im: Lin, c: Cand): { f: F; a: number[]; b: number[]; w: number } | null {
  const { w: W, h: H } = im, D = Math.max(W, H);
  const at = (x: number, y: number, k: number) => { const X = x - 0.5, Y = y - 0.5, x0 = Math.floor(X), y0 = Math.floor(Y); if (x0 < 0 || y0 < 0 || x0 >= W - 1 || y0 >= H - 1) return NaN; const u = X - x0, v = Y - y0, o = (y0 * W + x0) * 3 + k; return (im.d[o] * (1 - u) + im.d[o + 3] * u) * (1 - v) + (im.d[o + W * 3] * (1 - u) + im.d[o + W * 3 + 3] * u) * v; };
  let { x, y, th, w } = c, { t0, t1 } = c; const J = 41, mid = 20, sp = 3; // lanes over +-3 w
  const strip = (x: number, y: number, th: number, w: number, t0: number, t1: number) => { const dx = Math.cos(th), dy = Math.sin(th), n = Math.max(12, Math.round((t1 - t0) / 1.5)), P: number[][] = []; for (let i = 0; i < n; i++) { const t = t0 + ((t1 - t0) * i) / (n - 1), r: number[] = []; for (let j = 0; j < J; j++) { const s = ((j - mid) / mid) * sp * w, X = x + dx * t - dy * s, Y = y + dy * t + dx * s; r.push(at(X, Y, 0), at(X, Y, 1), at(X, Y, 2)); } P.push(r); } return P; };
  const lum = (r: number[], j: number) => 0.2126 * r[j * 3] + 0.7152 * r[j * 3 + 1] + 0.0722 * r[j * 3 + 2];
  /** Cross profile: middle step from lane to lane, both ends brought to zero. g: exponent */
  const prof = (P: number[][], get: (r: number[], j: number) => number) => { const l = [0]; for (let j = 1; j < J; j++) { const v: number[] = []; for (const r of P) { const e = get(r, j) - get(r, j - 1); if (!Number.isNaN(e)) v.push(e); } l.push(l[j - 1] + (v.length > 5 ? med(v) : 0)); } return l; };
  const lift = (l: number[], e: number) => { const A = Math.max(1, mid - e), B = Math.min(J - 2, mid + e), a = Math.min(...l.slice(A - 1, A + 2)), b = Math.min(...l.slice(B - 1, B + 2)); return l.map((v, j) => (j < A || j > B ? 0 : v - a - ((b - a) * (j - A)) / (B - A))); };
  const root = (r: number[], j: number) => Math.sqrt(lum(r, j));
  // Axis: middle of the bump in several parts, straight line through them; twice
  let resid = 0, spread = 0;
  for (let pass = 0; pass < 3; pass++) {
    const P = strip(x, y, th, w, t0, t1), K = 6, pts: number[][] = [];
    for (let k = 0; k < K; k++) { const part = P.slice(Math.floor((k * P.length) / K), Math.floor(((k + 1) * P.length) / K)), b = lift(prof(part, root), 13).map((v) => Math.max(0, v)), top = Math.max(...b), u = b.map((v) => Math.max(0, v - top * 0.3)), s = u.reduce((p, v) => p + v, 0); if (top < 0.004) continue; const m = u.reduce((p, v, j) => p + v * (j - mid), 0) / s, sd = Math.sqrt(u.reduce((p, v, j) => p + v * (j - mid - m) ** 2, 0) / s); pts.push([t0 + ((t1 - t0) * (k + 0.5)) / K, (m / mid) * sp * w, Math.sqrt(top), (sd / mid) * sp * w]); }
    if (pts.length < 3) return null;
    const S = pts.reduce((p, q) => p + q[2], 0), mt = pts.reduce((p, q) => p + q[0] * q[2], 0) / S, ms = pts.reduce((p, q) => p + q[1] * q[2], 0) / S, k = pts.reduce((p, q) => p + q[2] * (q[0] - mt) * (q[1] - ms), 0) / pts.reduce((p, q) => p + q[2] * (q[0] - mt) ** 2, 1e-9);
    resid = Math.sqrt(pts.reduce((p, q) => p + q[2] * (q[1] - ms - k * (q[0] - mt)) ** 2, 0) / S) / w;
    const sw = pts.reduce((p, q) => p + q[2] * q[3], 0) / S; spread = Math.sqrt(pts.reduce((p, q) => p + q[2] * (q[3] - sw) ** 2, 0) / S) / sw;
    const off = ms - k * mt; x += -Math.sin(th) * off; y += Math.cos(th) * off; th += Math.atan(k); w = Math.max(0.005 * D, Math.min(0.05 * D, sw * 2.2));
  }
  const P = strip(x, y, th, w, t0, t1), n = P.length, G = lift(prof(P, root), 14), B = lift(prof(P, lum), 14), top = Math.max(...G);
  if (!(top > 0.004)) return null;
  // both halves alike, one hump, no hard edge
  let asym = 0, all = 0, hard = 0; for (let j = 1; j <= 14; j++) { asym += Math.abs(G[mid - j] - G[mid + j]); all += G[mid - j] + G[mid + j]; } for (let j = 2; j < J; j++) hard = Math.max(hard, Math.abs(G[j] - G[j - 2]) / top);
  // excess of every row, through profile fit; steadiness
  const e: number[] = [], side: number[] = [], cen: number[] = [], lo: number[] = [], lw = Math.round((mid / sp) * 1.25);
  for (const r of P) { const c0 = (root(r, mid) + root(r, mid - 1) + root(r, mid + 1)) / 3, l = (root(r, mid - lw) + root(r, mid - lw - 2)) / 2, q = (root(r, mid + lw) + root(r, mid + lw + 2)) / 2; e.push(c0 - (l + q) / 2); lo.push(c0 - Math.max(l, q)); side.push((l + q) / 2); cen.push(c0); }
  const ok = e.map((_, i) => i).filter((i) => !Number.isNaN(e[i]));
  if (ok.length < 10) return null;
  const pos = ok.filter((i) => lo[i] > 0).length / ok.length, e1 = med(ok.slice(0, ok.length >> 2).map((i) => e[i])), e2 = med(ok.slice(-(ok.length >> 2)).map((i) => e[i])), mE = med(ok.map((i) => e[i])), noise = med(ok.map((i) => Math.abs(e[i] - mE)));
  // what is behind shows through: small changes along the way are the same in the middle and at the sides
  const hp = (v: number[]) => v.map((_, i) => (i < 5 || i >= n - 5 ? NaN : v[i] - (v[i - 5] + v[i + 5]) / 2)); const a = hp(cen), b = hp(side); let ab = 0, aa = 1e-7, bb = 1e-7; for (let i = 0; i < n; i++) if (!Number.isNaN(a[i] + b[i])) { ab += a[i] * b[i]; aa += a[i] ** 2; bb += b[i] ** 2; }
  // the darkest and the brightest places of the lanes both get the light
  const qE = (q: number) => med(ok.map((i) => lum(P[i], mid)), q) - (med(ok.map((i) => lum(P[i], mid - lw - 1)), q) + med(ok.map((i) => lum(P[i], mid + lw + 1)), q)) / 2;
  const flip = e2 > e1, dx = Math.cos(th), dy = Math.sin(th), A = flip ? [x + dx * t1, y + dy * t1] : [x + dx * t0, y + dy * t0], Z = flip ? [x + dx * t0, y + dy * t0] : [x + dx * t1, y + dy * t1], ux = (A[0] - Z[0]) / Math.hypot(A[0] - Z[0], A[1] - Z[1]), uy = (A[1] - Z[1]) / Math.hypot(A[0] - Z[0], A[1] - Z[1]);
  // where it comes from: the edge of the photo or a white place, going back along the way
  let src = 9, white = 0; for (let t = 0; t < D * 0.25; t += 2) { const X = A[0] + ux * (t - 0.05 * D), Y = A[1] + uy * (t - 0.05 * D); if (X < 2 || Y < 2 || X >= W - 3 || Y >= H - 3) { src = t / D - 0.05; break; } const m = Math.min(at(X, Y, 0), at(X, Y, 1), at(X, Y, 2)); if (m > 0.8 || Math.max(at(X, Y, 0), at(X, Y, 1)) > 0.98) { src = t / D - 0.05; white = 1; break; } }
  // behind it: how much the scene changes along the way, and how steadily the light falls over all that
  const sd = ok.map((i) => side[i]), div = med([...sd], 0.9) - med([...sd], 0.1), run = flip ? [...ok].reverse() : ok, sm = run.map((_, i) => med(run.slice(Math.max(0, i - 6), i + 7).map((q) => e[q])));
  let up1 = 0, low1 = sm[0]; for (const v of sm) { low1 = Math.min(low1, v); up1 = Math.max(up1, v - low1); }
  const steps = run.map((_, i) => (i < 8 || i > run.length - 9 ? 0 : Math.abs(side[run[i + 6]] - side[run[i - 6]]))), over = run.filter((_, i) => steps[i] > mE * 0.8), hold = over.length > 5 ? over.filter((q) => lo[q] > 0).length / over.length : 0.8;
  let size = 0; if (white) { const X = A[0] + ux * src * D, Y = A[1] + uy * src * D; for (let r = 2; r < 0.12 * D; r += 2) { let n1 = 0; for (let q = 0; q < 12; q++) { const m = Math.min(at(X + ux * r + Math.cos(q * 0.524) * r, Y + uy * r + Math.sin(q * 0.524) * r, 0), at(X + ux * r + Math.cos(q * 0.524) * r, Y + uy * r + Math.sin(q * 0.524) * r, 1), 9); if (m > 0.8) n1++; } if (n1 < 7) break; size = r / D; } }
  const seg = (a: number, b: number) => med(ok.slice(Math.floor(ok.length * a), Math.floor(ok.length * b)).map((i) => side[i])), sA = flip ? seg(0.85, 1) : seg(0, 0.15), sB = flip ? seg(0, 0.15) : seg(0.85, 1);
  let day = 0; { const v: number[] = []; for (let i = 0; i < W * H; i += 97) v.push(Math.sqrt(0.2126 * im.d[i * 3] + 0.7152 * im.d[i * 3 + 1] + 0.0722 * im.d[i * 3 + 2])); day = med(v); }
  const cb = [0, 1, 2].map((k) => Math.max(1e-5, Math.max(...lift(prof(P, (r, j) => r[j * 3 + k]), 14)))), cs = cb[0] + cb[1] + cb[2];
  return { f: { v: c.v, len: (t1 - t0) / D, w: w / D, top, topL: Math.max(...B), asym: asym / all, hard, resid, spread, pos, e1: flip ? e2 : e1, fade: Math.min(e1, e2) / Math.max(e1, e2), noise: noise / mE, thru: ab / Math.sqrt(aa * bb), tex: Math.sqrt(bb / n), q10: qE(0.12), q50: qE(0.5), q90: qE(0.88), src, white, r: cb[0] / cs, b: cb[2] / cs, up: uy, div, rise: up1 / Math.max(1e-4, mE), cross: over.length / run.length, hold, size, sA, sB, day, edge: Math.min(A[0], A[1], W - A[0], H - A[1]) / D }, a: A, b: Z, w };
}
interface Sun { x: number; y: number; r: number; glow: number; lone: number; day: number }
function suns(im: Lin): Sun[] {
  const { w: W, h: H, d } = im, D = Math.max(W, H), far = new Float32Array(W * H), Y = new Float32Array(W * H);
  for (let i = 0; i < W * H; i++) { const a = d[i * 3], b = d[i * 3 + 1], c = d[i * 3 + 2]; Y[i] = 0.2126 * a + 0.7152 * b + 0.0722 * c; far[i] = Math.max(a, b, c) > 0.95 && a + b + c > 1.9 ? 1e3 : 0; }
  const g = (x: number, y: number) => (x < 0 || y < 0 || x >= W || y >= H ? 1e3 : far[y * W + x]);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) far[y * W + x] = Math.min(far[y * W + x], g(x - 1, y) + 1, g(x, y - 1) + 1, g(x - 1, y - 1) + 1.4, g(x + 1, y - 1) + 1.4);
  for (let y = H - 1; y >= 0; y--) for (let x = W - 1; x >= 0; x--) far[y * W + x] = Math.min(far[y * W + x], g(x + 1, y) + 1, g(x, y + 1) + 1, g(x + 1, y + 1) + 1.4, g(x - 1, y + 1) + 1.4);
  const all: { x: number; y: number; r: number }[] = [];
  for (let k = 0; k < 14; k++) { let b = -1; for (let i = 0; i < far.length; i++) { if (far[i] < 0.0035 * D || far[i] > 900 || (b >= 0 && far[i] <= far[b])) continue; const x = i % W, y = (i / W) | 0; if (all.every((q) => Math.hypot(q.x - x, q.y - y) > q.r * 1.5 + far[i])) b = i; } if (b < 0) break; all.push({ x: (b % W) + 0.5, y: ((b / W) | 0) + 0.5, r: far[b] }); }
  const v = Array.from({ length: 4000 }, (_, i) => Math.sqrt(Y[Math.floor((i * Y.length) / 4000)])).sort((a, b) => a - b), day = v[2000];
  // The light around it falls evenly in all directions
  const at = (x: number, y: number) => (x < 0 || y < 0 || x >= W || y >= H ? NaN : Math.sqrt(Y[(y | 0) * W + (x | 0)]));
  return all.slice(0, 3).map((s) => { const ring = (R: number) => { const q = Array.from({ length: 24 }, (_, i) => at(s.x + Math.cos(i * 0.2618) * R, s.y + Math.sin(i * 0.2618) * R)).filter((e) => !Number.isNaN(e)).sort((a, b) => a - b); return q.length ? q[q.length >> 1] : 0; }; return { ...s, glow: ring(s.r * 1.6 + 0.01 * D) - ring(s.r * 1.6 + 0.12 * D), lone: (all.filter((q) => q !== s).reduce((p, q) => p + q.r * q.r, 0)) / s.r ** 2, day }; });
}
const dim = (im: Lin) => med(Array.from({ length: 2000 }, (_, i) => { const o = Math.floor((i * im.w * im.h) / 2000) * 3; return Math.sqrt(0.2126 * im.d[o] + 0.7152 * im.d[o + 1] + 0.0722 * im.d[o + 2]); })) < 0.19;
/** Rays that start at the sun itself */
async function fromSun(im: Lin, s: Sun): Promise<Cand[]> {
  const { w: W, h: H } = im, D = Math.max(W, H), G = new Float32Array(W * H), out: Cand[] = [], st = 2;
  for (let i = 0; i < G.length; i++) G[i] = Math.sqrt(0.2126 * im.d[i * 3] + 0.7152 * im.d[i * 3 + 1] + 0.0722 * im.d[i * 3 + 2]);
  const at = (x: number, y: number) => (x < 0 || y < 0 || x >= W || y >= H ? NaN : G[(y | 0) * W + (x | 0)]);
  for (let a = 0; a < 360; a += 1.5) {
    if (a % 60 === 0) await rest();
    for (const off of [-0.6, -0.3, 0, 0.3, 0.6]) for (const w0 of [0.008, 0.014, 0.024]) {
    const th = (a * Math.PI) / 180, dx = Math.cos(th), dy = Math.sin(th), x0 = s.x - dy * off * s.r, y0 = s.y + dx * off * s.r; let r = s.r * 0.8; while (r < s.r * 3 + 0.1 * D && at(x0 + dx * r, y0 + dy * r) > 0.96) r += 1;
    const w = w0 * D, t0 = r + w * 0.4; let sum = 0, best = 0, b1 = 0, k = 0;
    for (let t = t0; ; t += st, k++) { const x = x0 + dx * t, y = y0 + dy * t, c = (at(x, y) + at(x - dy * w * 0.25, y + dx * w * 0.25) + at(x + dy * w * 0.25, y - dx * w * 0.25)) / 3, l = (at(x - dy * w, y + dx * w) + at(x - dy * w * 1.3, y + dx * w * 1.3)) / 2, q = (at(x + dy * w, y - dx * w) + at(x + dy * w * 1.3, y - dx * w * 1.3)) / 2, e = c - Math.max(l, q); if (Number.isNaN(e)) break; sum += Math.max(-1, Math.min(1, e / 0.03)) - 0.12; if (sum > best) { best = sum; b1 = t; } if (sum < best - 0.08 * D / st) break; }
    if (best * st > 0.06 * D) out.push({ x: x0, y: y0, th, w, t0, t1: b1, v: (best * st) / D });
    }
  }
  out.sort((p, q) => q.v - p.v); const keep: typeof out = [];
  for (const c of out) { if (keep.some((k) => Math.cos(k.th - c.th) > 0.985)) continue; keep.push(c); if (keep.length > 9) break; }
  return keep;
}
interface Hit { a: number[]; b: number[]; w: number; f: Record<string, number>; s: Sun | null; deg: number }
const flat = (deg: number) => Math.abs(Math.sin((deg * Math.PI) / 180)) < 0.15;
const okSun = (u: Sun) => u.r / 480 >= 0.018 && u.day >= 0.19 && u.glow >= 0.07 && u.lone < 5;
/** A sun behind branches falls into several white places: the second one counts together with the first */
const beside = (u: Sun, s: Sun) => u !== s && okSun(s) && u.r / 480 >= 0.012 && Math.hypot(u.x - s.x, u.y - s.y) < 0.14 * 480;
/** A ray that starts at the sun */
const ray = (f: F, deg: number) => f.cost < (f.pair ? 0.15 : 0.1) && (f.pair || f.next || f.v > 0.14 || f.cost < 0.09) && f.neg < 0.18 && f.mass > 0.085 && f.v > (f.pair ? 0.08 : f.next && f.cost < 0.08 ? 0.1 : 0.125) && (f.pair || f.zend <= 0.55 || f.pw < 2.2) && Math.abs(f.asym) < 0.4 && f.mass < (f.pair ? 0.34 : 0.32) && (flat(deg) ? f.pw < 2.2 && f.b > 0.16 : f.pw < 4); // a flat orange band beside a low sun is the evening sky itself
/** A streak that comes from the bright upper edge: the sun is just outside. It fades from there; one that does not has to fit the shape of a ray much better */
const edge = (f: F) => (f.up < 0 || f.cost < 0.06) && (f.cost < 0.09 || (f.cost < 0.23 && f.sA > 0.8 && f.sA - f.sB > 0.3)) && f.v > 0.13 && f.zend < 0.4 && f.mass < (f.sA > 0.8 ? 0.45 : 0.33) && f.pw < 4 && Math.abs(f.asym) < 0.4 && f.sA > 0.55 && f.day > 0.24 && f.hard < 0.6 && f.pos > 0.68 && f.top > 0.045 && f.b < 0.42;
/** Is the white disc the sun, or only a wide white place of the streak? */
function disc(im: Lin, s: Sun, a: number[], b: number[], z: number): boolean {
  const { w: W, h: H, d } = im, L = Math.hypot(b[0] - a[0], b[1] - a[1]), dx = (b[0] - a[0]) / L, dy = (b[1] - a[1]) / L, r = s.r * z;
  const white = (x: number, y: number) => { const X = x | 0, Y = y | 0; if (X < 0 || Y < 0 || X >= W || Y >= H) return false; const o = (Y * W + X) * 3; return Math.max(d[o], d[o + 1], d[o + 2]) > 0.95 && d[o] + d[o + 1] + d[o + 2] > 1.7; };
  const wide = (t: number) => { const X = s.x * z + dx * t, Y = s.y * z + dy * t; let l = 0, q = 0; while (l < 0.3 * W && white(X - dy * l, Y + dx * l)) l += 2; while (q < 0.3 * W && white(X + dy * q, Y - dx * q)) q += 2; return l + q; };
  const mid = (k: number) => [2, 2.4, 3].map((v) => wide(k * v * r)).sort((p, q) => p - q)[1];
  return Math.max(mid(1), mid(-1)) <= 1.1 * r;
}
const angle = (a: number[], b: number[]) => (Math.atan2(b[1] - a[1], b[0] - a[0]) * 180) / Math.PI;
/** Measures a candidate of the 480 px copy: how well it behaves like added light. `turn`: is the end `b` the one it comes from? */
function measure(im: Lin, small: Lin, c: Cand, turn: (a: number[], b: number[]) => boolean): Omit<Hit, 's'> | null {
  const z = 800 / 480, z2 = Math.max(im.w, im.h) / 800, r = feat(small, { ...c, x: c.x * z, y: c.y * z, w: c.w * z, t0: c.t0 * z, t1: c.t1 * z });
  if (!r) return null;
  const swap = turn(r.a, r.b), a = (swap ? r.b : r.a).map((v) => v * z2), b = (swap ? r.a : r.b).map((v) => v * z2), fit: F = {};
  withoutBeam(im, a, b, r.w * z2, fit);
  const f: F = { ...r.f, ...fit, v: c.v, pw: r.w / 8 };
  if (swap) [f.sA, f.sB] = [f.sB, f.sA];
  return { a, b, w: r.w * z2, f, deg: angle(a, b) };
}
/** The other half of a streak over leaves and clouds, where its line cannot be measured again: as it was found, as wide as the first half */
function other(im: Lin, c: Cand, w: number): Omit<Hit, 's'> {
  const k = Math.max(im.w, im.h) / 480, at = (t: number) => [(c.x + Math.cos(c.th) * t) * k, (c.y + Math.sin(c.th) * t) * k], a = at(c.t0), b = at(c.t1), fit: F = {};
  withoutBeam(im, a, b, w, fit);
  return { a, b, w, f: { ...fit, v: c.v, asym: 0, pw: 1, b: 1 }, deg: angle(a, b) };
}
async function strongest(im: Lin, all: Sun[], done: Hit[], outside: boolean, signal: AbortSignal): Promise<Hit | null> {
  const M = Math.max(im.w, im.h), s = shrink(im, M / 480), small = shrink(im, M / 800);
  let best: Hit | null = null, top = 0, first = false;
  // The second size only when the first shows nothing: what is found must not depend on how the pixels fell
  for (const size of [480, 410]) for (const u of all) {
    if (size < 480 && first) break;
    const k = 480 / size;
    let mine: Hit | null = null, most = 0;
    for (const c0 of await fromSun(k === 1 ? s : shrink(im, M / size), { ...u, x: u.x / k, y: u.y / k, r: u.r / k })) {
      const c = { ...c0, x: c0.x * k, y: c0.y * k, w: c0.w * k, t0: c0.t0 * k, t1: c0.t1 * k };
      if (signal.aborted) return null;
      const twin = done.find((p) => p.s === u && Math.cos((p.deg * Math.PI) / 180 - c.th) < -0.985), pair = +!!twin; // the other half of one that is found already may be shorter
      if (c.v < (pair ? 0.08 : done.length ? 0.1 : 0.12) || done.some((p) => p.s === u && Math.cos((p.deg * Math.PI) / 180 - c.th) > 0.995)) continue;
      let h = measure(im, small, c, (a, b) => (b[0] - a[0]) * Math.cos(c.th) + (b[1] - a[1]) * Math.sin(c.th) < 0);
      await rest();
      if (twin && !(h && ray({ ...h.f, pair }, h.deg))) { h = other(im, c, twin.w); await rest(); }
      if (!h || !ray({ ...h.f, pair, next: done.length }, h.deg)) continue;
      if (!disc(im, u, h.a, h.b, M / 480)) { if (done.some((p) => p.s === u)) continue; mine = null; break; } // a white place in the middle of a streak: nothing starts there
      const q = c.v * (0.16 - h.f.cost);
      if (q > most) { most = q; mine = { ...h, s: u }; }
    }
    if (mine && most > top) { top = most; best = mine; first ||= size === 480; }
  }
  if (best || !outside) return best;
  await rest();
  for (const c of await ridges(s)) {
    if (signal.aborted) return null;
    if (c.v < 0.13 || done.some((p) => !p.s && Math.abs(Math.cos((p.deg * Math.PI) / 180 - c.th)) > 0.9985 && Math.abs((p.a[1] - c.y * (M / 480)) * Math.cos(c.th) - (p.a[0] - c.x * (M / 480)) * Math.sin(c.th)) < 0.02 * M) || Math.min(...[c.t0, c.t1].map((t) => c.y + Math.sin(c.th) * t)) > 0.07 * 480 || Math.abs(Math.sin(c.th)) < 0.5) continue;
    const h = measure(im, small, c, (a, b) => a[1] > b[1]);
    await rest();
    if (!h || !edge(h.f)) continue;
    const q = c.v * (0.25 - h.f.cost);
    if (q > top) { top = q; best = { ...h, s: null }; }
  }
  return best;
}

/** How much of the way is pure white: nothing of the scene is left there to bring back */
function white(im: Lin, { a, b, s }: Hit): number {
  const D = Math.max(im.w, im.h), k = D / 480, L = Math.hypot(b[0] - a[0], b[1] - a[1]);
  let n = 0, all = 1;
  for (let t = 0; t < L; t += 3) {
    const x = Math.floor(a[0] + ((b[0] - a[0]) * t) / L), y = Math.floor(a[1] + ((b[1] - a[1]) * t) / L);
    if (x < 0 || y < 0 || x >= im.w || y >= im.h || (s && Math.hypot(x - s.x * k, y - s.y * k) < s.r * k * 1.5)) continue;
    const o = (y * im.w + x) * 3;
    all++;
    if (Math.max(im.d[o], im.d[o + 1], im.d[o + 2]) > 0.93) n++;
  }
  return n / all;
}
/** Did it come off? The middle of the way must no longer be brighter than both sides, but for a short part */
function off(was: Lin, now: Lin, { a, b, w }: Hit): boolean {
  const D = Math.max(was.w, was.h), L = Math.hypot(b[0] - a[0], b[1] - a[1]), dx = (b[0] - a[0]) / L, dy = (b[1] - a[1]) / L;
  const lift = (im: Lin, t: number) => {
    const mean = (s: number) => { let q = 0, n = 0; for (let k = -8; k <= 8; k += 2) { const x = Math.floor(a[0] + dx * (t + k) - dy * s), y = Math.floor(a[1] + dy * (t + k) + dx * s); if (x < 0 || y < 0 || x >= im.w || y >= im.h) continue; const o = (y * im.w + x) * 3; q += Math.sqrt(0.2126 * im.d[o] + 0.7152 * im.d[o + 1] + 0.0722 * im.d[o + 2]); n++; } return n ? q / n : NaN; };
    return mean(0) - (mean(-1.8 * w) + mean(1.8 * w)) / 2;
  };
  let all = 0, left = 0;
  for (let t = 0.04 * D; t < L; t += 0.02 * D) { const o = lift(was, t), n = lift(now, t); if (!(o > 0.03)) continue; all += o; if (n > o * 0.6) left += o; }
  return left <= all * 0.3;
}

type Ray = Extract<EraseOp, { kind: 'ray' }>;
const discOf = (o: Ray, w: number, h: number) => (o.sun ? { x: o.sun.at[0] * w, y: o.sun.at[1] * h, r: o.sun.r * Math.max(w, h) } : { x: 0, y: 0, r: 0 });
/** The photo without this streak */
export const withoutRay = (im: Lin, o: Ray, quick = false) => withoutBeam(im, [o.a[0] * im.w, o.a[1] * im.h], [o.b[0] * im.w, o.b[1] * im.h], o.w * Math.max(im.w, im.h), undefined, discOf(o, im.w, im.h), quick);

/** All streaks of the sun, the strongest first: each next one is looked for in the photo without the previous ones. `outside`: also of a sun that is not in the photo */
export async function findRays(img: Lin, people: Uint8Array, signal: AbortSignal, outside: boolean): Promise<Ray[]> {
  const { w, h } = img, D = Math.max(w, h), small = shrink(img, D / 480), all = suns(small).slice(0, 2), found: Hit[] = [], out: Ray[] = [];
  if (!all.length ? dim(small) : all[0].day < 0.19) return []; // evening and lamps have their own search
  const real = all.filter((u) => okSun(u) || beside(u, all[0]));
  for (let im = img; found.length < 8 && !signal.aborted; ) {
    const hit = await strongest(im, real, found, outside, signal);
    if (!hit) break;
    if (white(im, hit) > 0.75) return []; // one half gone and the other left looks worse than the whole
    const fit: F = {};
    await rest();
    withoutBeam(im, hit.a, hit.b, hit.w * 0.7, fit);
    const { s } = hit, k = D / 480, op: Ray = { kind: 'ray', a: [hit.a[0] / w, hit.a[1] / h], b: [hit.b[0] / w, hit.b[1] / h], w: (hit.w * (fit.cost < hit.f.cost * 0.8 ? 0.7 : 1)) / D, auto: true, ...(s ? { sun: { at: [(s.x * k) / w, (s.y * k) / h] as [number, number], r: (s.r * k) / D } } : {}) };
    found.push(hit);
    // People are never touched. A streak they cover for the most part would stay in pieces, so it stays as a whole
    await rest();
    const next = withoutRay(im, op, true);
    await rest();
    if (!s && !off(im, next, hit)) continue;
    let all = 0, kept = 0;
    for (let i = 0; i < w * h; i++) { const e = im.d[i * 3 + 1] - next.d[i * 3 + 1]; all += e; kept += (e * people[i]) / 255; }
    if (kept < all * 0.2) out.push(op);
    im = next;
    await rest();
  }
  // Many hair-thin rays: the star of a sun in a narrow gap, not a smear
  return out.length > 3 && out.filter((o) => o.w < 0.0055).length > out.length / 2 ? [] : out;
}

/** A lamp in fog: wide beams go from it in many directions between the leaves. That is real light, not a smear, which draws one or two lines */
export async function foggy(img: Lin): Promise<boolean> {
  const M = Math.max(img.w, img.h), s = shrink(img, M / 480), small = shrink(img, M / 800);
  for (const u of suns(s).slice(0, 2)) {
    const beams: number[] = [];
    for (const c of await fromSun(s, u)) {
      if (c.v < 0.09) continue;
      const h = measure(img, small, c, (a, b) => (b[0] - a[0]) * Math.cos(c.th) + (b[1] - a[1]) * Math.sin(c.th) < 0);
      await rest();
      if (h && h.f.pw > 1.9 && h.f.pw < 4.5 && h.f.cost < 0.16 && Math.abs(h.f.asym) < 0.4 && beams.every((b) => Math.cos(b - c.th) < 0.985)) beams.push(c.th);
    }
    if (beams.length > 4) return true;
  }
  return false;
}
