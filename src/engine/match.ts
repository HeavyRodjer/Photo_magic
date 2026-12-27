import type { Lin } from './analysis';
const sm = (a: number, b: number, x: number) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
const med = (v: number[], q = 0.5) => (v.length ? v.sort((a, b) => a - b)[Math.min(v.length - 1, Math.floor(v.length * q))] : NaN);
/** Where the same thing is on both sides (leaves, a wall, a road), the place of the streak must be as bright as they are on the average along the way.
 *  Only a part of the light that was taken away may be given back or taken in addition */
export function match(im: Lin, out: Lin, a: number[], b: number[], w: number): Lin {
  const { w: W, h: H, d } = im, D = Math.max(W, H), L = Math.hypot(b[0] - a[0], b[1] - a[1]), dx = (b[0] - a[0]) / L, dy = (b[1] - a[1]) / L;
  const st = 2, from = -0.1 * D, N = Math.ceil((L + 0.45 * D) / st), HJ = 24, J = 2 * HJ + 1, js = (3.6 * w) / HJ;
  const P = new Float32Array(N * J * 3), T = new Float32Array(N * J * 3);
  for (let i = 0; i < N; i++) for (let j = 0; j < J; j++) { const t = from + i * st, s = (j - HJ) * js, X = a[0] + dx * t - dy * s - 0.5, Y = a[1] + dy * t + dx * s - 0.5, x0 = Math.floor(X), y0 = Math.floor(Y), o = (i * J + j) * 3; if (x0 < 0 || y0 < 0 || x0 >= W - 1 || y0 >= H - 1) { for (let c = 0; c < 3; c++) P[o + c] = T[o + c] = NaN; continue; } const u = X - x0, v = Y - y0, q = (y0 * W + x0) * 3, get = (m: Float32Array, c: number) => (m[q + c] * (1 - u) + m[q + 3 + c] * u) * (1 - v) + (m[q + W * 3 + c] * (1 - u) + m[q + W * 3 + 3 + c] * u) * v; for (let c = 0; c < 3; c++) { P[o + c] = get(d, c); T[o + c] = get(out.d, c); } }
  const K = Math.max(1, Math.round((0.01 * D) / st)), n = Math.ceil(N / K) + 1, h = Math.round((0.028 * D) / st), add = new Float32Array(n * J * 3), sure = new Float32Array(n);
  for (let k = 0; k < n; k++) { const i = k * K, lane = (V: Float32Array, j: number, c: number) => { const v: number[] = []; for (let q = -h; q <= h; q++) { const e = V[((i + q) * J + j) * 3 + c]; if (e !== undefined && !Number.isNaN(e) && i + q >= 0) v.push(e); } return v; };
    const took = [0, 1, 2].map((c) => Array.from({ length: J }, (_, j) => { const p = lane(P, j, c), t = lane(T, j, c); return p.length > h * 0.8 ? p.reduce((s, e) => s + e, 0) / p.length - t.reduce((s, e) => s + e, 0) / t.length : 0; })), sum = took[0].map((_, j) => took[0][j] + took[1][j] + took[2][j]), top = Math.max(...sum); if (top < 0.01) continue;
    let A = HJ, B = HJ; while (A > 3 && sum[A - 1] > top * 0.03) A--; while (B < J - 4 && sum[B + 1] > top * 0.03) B++; if (A > HJ - 2 || B < HJ + 2) continue;
    const l: number[] = [], r: number[] = []; let same = 1;
    for (let c = 0; c < 3; c++) { const v = [0, 1, 2, 3].flatMap((q) => lane(T, Math.max(0, A - 1 - q), c)), u = [0, 1, 2, 3].flatMap((q) => lane(T, Math.min(J - 1, B + 1 + q), c)); if (v.length < 2 * h || u.length < 2 * h) { same = 0; break; } l[c] = med(v); r[c] = med(u); for (const q of [0.5, 0.2, 0.8]) same = Math.min(same, 1 - sm(0.035, 0.09, Math.abs(Math.sqrt(med(v, q)) - Math.sqrt(med(u, q))))); }
    if (!same) continue; sure[k] = same;
    for (let c = 0; c < 3; c++) for (let j = A; j <= B; j++) { const v = lane(T, j, c); if (v.length < h) continue; const t = (j - A) / Math.max(1, B - A), g = l[c] * (1 - t) + r[c] * t, lim = 0.35 * Math.max(0, took[c][j]); add[(k * J + j) * 3 + c] = Math.max(-lim, Math.min(lim, g - med(v))) * same; } }
  // slowly along the way
  const S = add.slice(); for (let k = 0; k < n; k++) for (let o = 0; o < J * 3; o++) S[k * J * 3 + o] = (add[Math.max(0, k - 1) * J * 3 + o] + 2 * add[k * J * 3 + o] + add[Math.min(n - 1, k + 1) * J * 3 + o]) / 4;
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { const X = x + 0.5 - a[0], Y = y + 0.5 - a[1], t = (X * dx + Y * dy - from) / st / K, s = (-X * dy + Y * dx) / js + HJ; if (s < 0 || s >= J - 1 || t < 0 || t >= n - 1) continue; const i0 = Math.floor(t), fi = t - i0, j0 = Math.floor(s), fj = s - j0, q = (i0 * J + j0) * 3, o = (y * W + x) * 3;
    for (let c = 0; c < 3; c++) { const e = (S[q + c] * (1 - fj) + S[q + 3 + c] * fj) * (1 - fi) + (S[q + J * 3 + c] * (1 - fj) + S[q + J * 3 + 3 + c] * fj) * fi; if (e) out.d[o + c] = Math.min(d[o + c], Math.max(out.d[o + c] * 0.25, out.d[o + c] + e)); } }
  return out;
}
