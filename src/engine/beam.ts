import type { Lin } from './analysis';
import { overSky } from './sky';
import { match } from './match';

// A smear streak of the sun is light added on top of the scene: one soft shape across it, a strength that changes slowly along it, one colour.
// All three are measured from differences between neighbouring lanes, so what is behind (leaves, roofs, wires, clouds) stays as it is.

const sm = (a: number, b: number, x: number) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
/** weighted median */
function wmed(v: number[], w: number[]): number { const i = v.map((_, k) => k).sort((a, b) => v[a] - v[b]); let s = 0; for (const k of i) s += w[k]; let c = 0; for (const k of i) { c += w[k]; if (c >= s / 2) return v[k]; } return 0; }
const med = (v: number[], q = 0.5) => (v.length ? v.sort((a, b) => a - b)[Math.min(v.length - 1, Math.floor(v.length * q))] : 0);
/** One streak: light = strength along the way x soft shape across it, one shape per colour and stretch. `quick` is enough while searching: without the last touches over the sky, leaves and walls */
export function withoutBeam(im: Lin, a: number[], b: number[], w: number, probe?: Record<string, number>, disc?: { x: number; y: number; r: number }, quick = false): Lin {
  const { w: W, h: H, d } = im, D = Math.max(W, H), L0 = Math.hypot(b[0] - a[0], b[1] - a[1]), dx = (b[0] - a[0]) / L0, dy = (b[1] - a[1]) / L0;
  const from = -0.12 * D, to = L0 + 0.35 * D, st = 2, N = Math.ceil((to - from) / st), HJ = 26, J = 2 * HJ + 1, R = 4.2 * w, js = R / HJ;
  const at = (x: number, y: number, k: number) => { const X = x - 0.5, Y = y - 0.5, x0 = Math.floor(X), y0 = Math.floor(Y); if (x0 < 0 || y0 < 0 || x0 >= W - 1 || y0 >= H - 1) return NaN; const u = X - x0, v = Y - y0, o = (y0 * W + x0) * 3 + k; return (d[o] * (1 - u) + d[o + 3] * u) * (1 - v) + (d[o + W * 3] * (1 - u) + d[o + W * 3 + 3] * u) * v; };
  const P = new Float32Array(N * J * 3);
  for (let i = 0; i < N; i++) for (let j = 0; j < J; j++) { const t = from + i * st, s = (j - HJ) * js; for (let c = 0; c < 3; c++) P[(i * J + j) * 3 + c] = at(a[0] + dx * t - dy * s, a[1] + dy * t + dx * s, c); }
  const clip = (i: number, j: number) => { const o = (i * J + j) * 3; return Math.max(P[o], P[o + 1], P[o + 2]) > 0.93; };

  const inA = Math.max(0, Math.round((0 - from) / st)), inB = Math.min(N - 1, Math.round((L0 - from) / st));
  /** What is behind, row by row and colour by colour: from both sides of the streak */
  const back = new Float32Array(N * 3);
  { const l = Math.round(HJ - (2.6 * w) / js), q = Math.round(HJ + (2.6 * w) / js); for (let c = 0; c < 3; c++) { let last = 0.3; for (let i = 0; i < N; i++) { const v: number[] = []; for (let k = -4; k <= 4; k++) for (const j of [l, l - 3, q, q + 3]) { const e = P[(Math.min(N - 1, Math.max(0, i + k)) * J + j) * 3 + c]; if (!Number.isNaN(e)) v.push(e); } if (v.length) last = med(v); back[i * 3 + c] = Math.min(0.95, last); } } }
  const dark = new Float32Array(N * 3);
  { const l = Math.round((2.2 * w) / js), h3 = Math.round((0.03 * D) / st); for (let c = 0; c < 3; c++) for (let i = 0; i < N; i += 4) { const v: number[] = []; for (let k = -h3; k <= h3; k += 2) for (const o of [l, l + 3, l + 6, -l, -l - 3, -l - 6]) { const e = P[(Math.min(N - 1, Math.max(0, i + k)) * J + HJ + o) * 3 + c]; if (!Number.isNaN(e)) v.push(e); } const u: number[] = []; if (!quick && !disc?.r) for (let k = -h3 * 3; k <= h3 * 3; k += 3) for (const o of [l, l + 3, l + 6, -l, -l - 3, -l - 6]) { const e = P[(Math.min(N - 1, Math.max(0, i + k)) * J + HJ + o) * 3 + c]; if (!Number.isNaN(e)) u.push(e); } const m0 = v.length ? med(v, 0.06) : 0, m1 = u.length ? med(u, 0.1) : m0, m = (m1 < m0 ? m1 + (m0 - m1) * sm(0.3, 0.5, m1 / m0) : m0) * 0.8; for (let k = 0; k < 4 && i + k < N; k++) dark[(i + k) * 3 + c] = m; } }
  const kn = Math.max(8, Math.round((to - from) / (0.03 * D))), half = (0.035 * D) / st;
  /** Shape at stretch g of G: middle steps from lane to lane, brought to zero at both ends */
  const G = 5;
  const profile = (c: number, i0: number, i1: number, p: number) => { const l = new Float32Array(J); for (let j = 1; j < J; j++) { const v: number[] = []; for (let i = Math.max(0, Math.round(i0)); i < Math.min(N, i1); i++) { const e = (P[(i * J + j) * 3 + c] - P[(i * J + j - 1) * 3 + c]) / (1 - back[i * 3 + c]) ** p; if (!Number.isNaN(e) && !clip(i, j) && !clip(i, j - 1)) v.push(e); } l[j] = l[j - 1] + (v.length > 8 ? med(v) : 0); } return l; };
  const lift = (tot: Float32Array) => {
    let A = HJ - 5, B = HJ + 5; for (let j = 1; j <= HJ - 5; j++) if (tot[j] <= tot[A]) A = j; for (let j = HJ + 5; j < J - 1; j++) if (tot[j] < tot[B]) B = j;
    const m = Math.max(...tot.subarray(HJ - 4, HJ + 5)); for (let j = HJ - 5; j > A; j--) if (tot[j] < (m - tot[A]) * 0.05 + tot[A]) { A = j; break; } for (let j = HJ + 5; j < B; j++) if (tot[j] < (m - tot[B]) * 0.05 + tot[B]) { B = j; break; }
    return tot.map((v, j) => (j <= A || j >= B ? 0 : Math.max(0, v - tot[A] - ((tot[B] - tot[A]) * (j - A)) / (B - A)))); };
  interface Fit { shape: Float32Array[][]; Z: number[][]; S: number[][]; cost: number }
  const solve = (p: number): Fit => {
    const shape: Float32Array[][] = [];
    for (let c = 0; c < 3; c++) {
      const loc: Float32Array[] = [], all = new Float32Array(J);
      for (let g = 0; g < G; g++) { const m = inA + ((inB - inA) * (g + 0.5)) / G, r = Math.max(((inB - inA) / G) * 0.75, (0.04 * D) / st), l = lift(profile(c, m - r, m + r, p)); loc.push(l); l.forEach((v, j) => (all[j] += v)); }
      const top = Math.max(1e-6, ...all); for (let j = 0; j < J; j++) all[j] /= top;
      shape.push(loc.map((l) => { const s = all.map((v, j) => l[j] + v * 0.06), t = Math.max(1e-6, ...s); return s.map((v) => v / t); }));
    }
    const sh = (c: number, i: number, j: number) => { const g = Math.min(G - 1.001, Math.max(0, ((i - inA) / (inB - inA)) * G - 0.5)), g0 = Math.floor(g), f = g - g0; return shape[c][g0][j] * (1 - f) + shape[c][Math.min(G - 1, g0 + 1)][j] * f; };
    const S: number[][] = [], Q: number[][] = [];
    for (let k = 0; k <= kn; k++) { const ic = (k / kn) * (N - 1), s: number[] = [], q: number[] = []; for (let c = 0; c < 3; c++) { const v: number[] = [], u: number[] = []; const G2 = Array.from({ length: J }, (_, j) => (j < 2 || j > J - 3 ? 0 : sh(c, ic, j + 2) - sh(c, ic, j - 2)));
      for (let i = Math.max(0, Math.round(ic - half)); i < Math.min(N, ic + half); i++) for (let j = 2; j < J - 2; j++) { const g = G2[j]; if (Math.abs(g) < 0.06) continue; const e = (P[(i * J + j + 2) * 3 + c] - P[(i * J + j - 2) * 3 + c]) / (1 - back[i * 3 + c]) ** p; if (Number.isNaN(e) || clip(i, j + 2) || clip(i, j - 2)) continue; v.push(e / g); u.push(Math.abs(g)); }
      if (v.length < 40) { s.push(NaN); q.push(0); continue; } const m = wmed(v, u); s.push(m); q.push(1 / (0.01 + wmed(v.map((x) => Math.abs(x - m)), u) / Math.sqrt(v.length / 30))); } S.push(s); Q.push(q); }
    const Z = S.map((s) => s.slice()); let cost = 0, norm = 1e-6;
    for (let c = 0; c < 3; c++) { const y = S.map((s) => s[c]), qv = Q.map((s) => s[c]), z = y.map((v) => (Number.isNaN(v) ? 0 : Math.max(0, v))), lam = 12; let ww = qv.slice();
      for (let it = 0; it < 8; it++) { for (let g = 0; g < 120; g++) for (let k = 0; k <= kn; k++) { let nu = Number.isNaN(y[k]) ? 0 : ww[k] * y[k], de = Number.isNaN(y[k]) ? 0 : ww[k]; const add = (v: number, m: number) => { nu += lam * m * v; de += lam * m; }; if (k > 0 && k < kn) add((z[k - 1] + z[k + 1]) / 2, 4); if (k > 1) add(2 * z[k - 1] - z[k - 2], 1); if (k < kn - 1) add(2 * z[k + 1] - z[k + 2], 1); z[k] = de ? Math.max(0, nu / de) : 0; }
        ww = qv.map((q, k) => (Number.isNaN(y[k]) ? 0 : q / (1 + (Math.abs(y[k] - z[k]) / (0.02 + 0.3 * z[k])) ** 2))); }
      z.forEach((v, k) => { Z[k][c] = v; if (!Number.isNaN(y[k])) { const u = Math.min(60, qv[k]); cost += u * Math.min(0.5, Math.abs(y[k] - v)); norm += u * Math.max(0.02, v); } }); }
    return { shape, Z, S, cost: cost / norm };
  };
  let best: Fit | null = null, bp = 0; 
  for (const p of [0]) { const f = solve(p), c = f.cost * (1 + p * 0.03); if (!best || c < best.cost * (1 + bp * 0.03)) { best = f; bp = p; } }
  const { shape, Z, S } = best!;
  if (probe) {
    const A = (inA / (N - 1)) * kn, B = (inB / (N - 1)) * kn, lum = Z.map((z) => 0.3 * z[0] + 0.5 * z[1] + 0.2 * z[2]), ks = lum.map((_, k) => k).filter((k) => k >= A - 1 && k <= B + 1), top = Math.max(...ks.map((k) => lum[k])), pk = ks.find((k) => lum[k] === top)!;
    let rise = 0, low = top; for (const k of ks) if (k > pk) { low = Math.min(low, lum[k]); rise = Math.max(rise, lum[k] - low); }
    const endv = lum[ks[ks.length - 1]] / top, valid = ks.filter((k) => !Number.isNaN(S[k][1])).length / ks.length;
    let hu = 0, hn = 0; const H0 = [0, 0, 0]; for (const k of ks) for (let c = 0; c < 3; c++) H0[c] += Z[k][c]; const h1 = Math.hypot(...H0) || 1; for (const k of ks) { const q = Math.hypot(...Z[k]); if (q < top * 0.15) continue; hu += q * (1 - (Z[k][0] * H0[0] + Z[k][1] * H0[1] + Z[k][2] * H0[2]) / q / h1); hn += q; }
    let shp = 0, sn = 0; for (let g = 1; g < G; g++) { let ab = 0, aa = 1e-9, bb = 1e-9; for (let j = 0; j < J; j++) { ab += shape[1][g][j] * shape[1][g - 1][j]; aa += shape[1][g][j] ** 2; bb += shape[1][g - 1][j] ** 2; } shp += ab / Math.sqrt(aa * bb); sn++; }
    const neg = ks.filter((k) => S[k][1] < top * 0.02).length / ks.length, mass = shape[1].reduce((p, q) => p + q.reduce((a, b) => a + b, 0), 0) / G / J, cen = shape[1].map((q) => q.reduce((a, b, j) => a + b * (j - HJ), 0) / (q.reduce((a, b) => a + b, 0) + 1e-9) / HJ);
    Object.assign(probe, { cost: best!.cost, zrise: rise / top, zend: endv, zpk: (pk - ks[0]) / ks.length, ztop: top, valid, hue: hu / (hn || 1), shp: shp / sn, neg, mass, wob: Math.max(...cen) - Math.min(...cen) }); return im;
  }
  const out = { w: W, h: H, d: d.slice() };
  const E = new Float32Array(N * J * 3);
  for (let i = 0; i < N; i++) { const kf = (i / (N - 1)) * kn, k0 = Math.min(kn - 1, Math.floor(kf)), fk = kf - k0, g = Math.min(G - 1.001, Math.max(0, ((i - inA) / (inB - inA)) * G - 0.5)), g0 = Math.floor(g), fg = g - g0; for (let j = 0; j < J; j++) for (let c = 0; c < 3; c++) E[(i * J + j) * 3 + c] = (Z[k0][c] * (1 - fk) + Z[k0 + 1][c] * fk) * (shape[c][g0][j] * (1 - fg) + shape[c][Math.min(G - 1, g0 + 1)][j] * fg); }
  /** light e over a thing x gives x + e(1-x)^p */
  const under = (y: number, e: number) => { if (!bp) return y - e; let x = Math.max(0, y - e * (1 - Math.min(1, y)) ** bp); for (let k = 0; k < 6; k++) x = 0.5 * x + 0.5 * Math.max(0, y - e * (1 - Math.min(0.98, x)) ** bp); return x; };
  for (let pass = 0; pass < 2; pass++) { // what is still there or went too far, measured the same way on the result
    const T = P.slice(); for (let o = 0; o < T.length; o++) T[o] = under(P[o], E[o]);
    const kk = Math.round((to - from) / (0.035 * D)), h2 = (0.05 * D) / st, add = new Float32Array((kk + 1) * J * 3), l = new Float32Array(J);
    for (let k = 0; k <= kk; k++) { const ic = (k / kk) * (N - 1); if (ic < inA - 10 || ic > inB + 20) continue; for (let c = 0; c < 3; c++) { l[0] = 0; for (let j = 1; j < J; j++) { const v: number[] = []; for (let i = Math.max(0, Math.round(ic - h2)); i < Math.min(N, ic + h2); i++) { const e = (T[(i * J + j) * 3 + c] - T[(i * J + j - 1) * 3 + c]) / (1 - back[i * 3 + c]) ** bp; if (!Number.isNaN(e) && !clip(i, j) && !clip(i, j - 1)) v.push(e); } l[j] = l[j - 1] + (v.length > 12 ? med(v) : 0); }
      let jA = 2, jB = J - 3; const cur = (j: number) => E[(Math.round(ic) * J + j) * 3 + c], pk = Math.max(...Array.from({ length: J }, (_, j) => cur(j))); if (pk < 0.004) continue; while (jA < HJ && cur(jA + 2) < pk * 0.02) jA++; while (jB > HJ && cur(jB - 2) < pk * 0.02) jB--;
      for (let j = jA; j <= jB; j++) add[(k * J + j) * 3 + c] = Math.max(-0.7 * cur(j), Math.min(0.5 * pk, l[j] - l[jA] - ((l[jB] - l[jA]) * (j - jA)) / (jB - jA))); } }
    for (let i = 0; i < N; i++) { const kf = (i / (N - 1)) * kk, k0 = Math.min(kk - 1, Math.floor(kf)), f = kf - k0; for (let o = 0; o < J * 3; o++) E[i * J * 3 + o] = Math.max(0, E[i * J * 3 + o] + 0.8 * (add[k0 * J * 3 + o] * (1 - f) + add[(k0 + 1) * J * 3 + o] * f)); }
  }
  // One colour for a stretch: what differs from lane to lane in colour only is the scene
  { const hue = new Float32Array(N * 3), h4 = Math.round((0.05 * D) / st); for (let i = 0; i < N; i++) { const m = [0, 0, 0]; for (let j = 0; j < J; j++) for (let c = 0; c < 3; c++) m[c] += E[(i * J + j) * 3 + c]; for (let c = 0; c < 3; c++) hue[i * 3 + c] = m[c]; }
    const wide = new Float32Array(N * 3); for (let c = 0; c < 3; c++) { let q = 0; for (let k = 0; k < Math.min(N, h4); k++) q += hue[k * 3 + c]; for (let i = 0; i < N; i++) { wide[i * 3 + c] = q; if (i + h4 < N) q += hue[(i + h4) * 3 + c]; if (i - h4 >= 0) q -= hue[(i - h4) * 3 + c]; } }
    for (let i = 0; i < N; i++) { const u = [wide[i * 3], wide[i * 3 + 1], wide[i * 3 + 2]], uu = u[0] ** 2 + u[1] ** 2 + u[2] ** 2; if (uu < 1e-9) continue; for (let j = 0; j < J; j++) { const o = (i * J + j) * 3, k = (E[o] * u[0] + E[o + 1] * u[1] + E[o + 2] * u[2]) / uu; for (let c = 0; c < 3; c++) E[o + c] = 0.35 * E[o + c] + 0.65 * k * u[c]; } } }
  // Suns on the axis: white discs that are wider than the streak. Real light stays
  const discs: { x: number; y: number; r: number }[] = disc?.r ? [disc] : [];
  if (!disc || disc.r) { const white = (x: number, y: number) => { const X = x | 0, Y = y | 0; if (X < 0 || Y < 0 || X >= W || Y >= H) return true; const o = (Y * W + X) * 3; return Math.max(d[o], d[o + 1], d[o + 2]) > 0.95 && d[o] + d[o + 1] + d[o + 2] > 1.7; }, all: { x: number; y: number; r: number }[] = [], least = Math.max(0.8 * w, 0.008 * D);
    for (let t = -0.1 * D; t < L0; t += 3) for (let q = -1; q <= 1; q += 0.5) { const X = a[0] + dx * t - dy * q * w, Y = a[1] + dy * t + dx * q * w; if (X < 0 || Y < 0 || X >= W || Y >= H) continue; let r = 0; for (; r < 0.2 * D; r += 2) { let n = 0; for (let k = 0; k < 16; k++) if (white(X + Math.cos(k * 0.3927) * r, Y + Math.sin(k * 0.3927) * r)) n++; if (n < 15) break; } if (r >= least) all.push({ x: X, y: Y, r }); }
    all.sort((p, q) => q.r - p.r);
    for (let n = 0; n < 4 && all.length; n++) { const s = all[0]; // a wide place of the streak is no sun: beside the sun the white ends soon
      const wide = (t: number) => { const X = s.x + dx * t, Y = s.y + dy * t; if (X < 0 || Y < 0 || X >= W || Y >= H) return 0; let l = 0, r = 0; while (l < 0.3 * D && white(X - dy * l, Y + dx * l)) l += 2; while (r < 0.3 * D && white(X + dy * r, Y - dx * r)) r += 2; return l + r; };
      if ((disc && s.r > 1.2 * w) || Math.max(wide(2.4 * s.r), wide(-2.4 * s.r)) <= s.r * 1.44) discs.push(s);
      for (let k = all.length - 1; k >= 0; k--) if (Math.hypot(all[k].x - s.x, all[k].y - s.y) < s.r * 1.5 + all[k].r) all.splice(k, 1); } }
  // It starts at the sun and ends softly
  { const ts = disc?.r ? ((disc.x - a[0]) * dx + (disc.y - a[1]) * dy - from) / st : -1e9, rs = Math.max(6, ((disc?.r ?? 0) * 0.9) / st), n = Math.round((0.06 * D) / st); for (let i = 0; i < N; i++) { const k = (disc?.r ? sm(ts - rs * 0.2, ts + rs, i) : disc ? 1 : sm(0, n / 2, i)) * (1 - sm(N - n, N - 2, i)); if (k < 1) for (let o = i * J * 3; o < (i + 1) * J * 3; o++) E[o] *= k; } }
  const flat = new Float32Array(N * 6); // both sides row by row, for places where the photo is white
  { const l = Math.round((2.1 * w) / js), h5 = Math.round((0.012 * D) / st); for (let c = 0; c < 3; c++) for (let q = 0; q < 2; q++) for (let i = 0; i < N; i++) { const v: number[] = []; for (let k = -h5; k <= h5; k += 2) for (const o of [l, l + 2, l + 4]) { const e = P[(Math.min(N - 1, Math.max(0, i + k)) * J + HJ + (q ? o : -o)) * 3 + c]; if (!Number.isNaN(e)) v.push(e); } flat[(i * 2 + q) * 3 + c] = v.length ? med(v) : NaN; } }
  // Over an even background nothing may get darker than what is beside it
  { const h6 = Math.round((0.012 * D) / st), cut = new Float32Array(N * J * 3), ev = new Float32Array(N * 3), l = Math.round((2.1 * w) / js);
    for (let i = 0; i < N; i++) for (let c = 0; c < 3; c++) { const v: number[] = [], u: number[] = []; for (let k = -h6; k <= h6; k += 2) for (const o of [l, l + 2, l + 4]) { const q = Math.min(N - 1, Math.max(0, i + k)) * J + HJ, p1 = P[(q - o) * 3 + c], p2 = P[(q + o) * 3 + c]; if (!Number.isNaN(p1)) v.push(Math.sqrt(p1)); if (!Number.isNaN(p2)) u.push(Math.sqrt(p2)); } if (v.length < 6 || u.length < 6) continue; const s1 = med(v, 0.9) - med(v, 0.1), s2 = med(u, 0.9) - med(u, 0.1), m1 = med(v), m2 = med(u); ev[i * 3 + c] = (1 - sm(0.03, 0.08, Math.max(s1, s2))) * (1 - sm(0.08, 0.2, Math.abs(m1 - m2))); }
    for (let c = 0; c < 3; c++) for (let j = 0; j < J; j++) { let q = 0, n = 0; const val = (i: number) => (Number.isNaN(P[(i * J + j) * 3 + c]) ? 0 : P[(i * J + j) * 3 + c] - E[(i * J + j) * 3 + c]), has = (i: number) => (Number.isNaN(P[(i * J + j) * 3 + c]) ? 0 : 1); for (let k = 0; k < h6; k++) { q += val(k); n += has(k); }
      for (let i = 0; i < N; i++) { const lo = Math.min(flat[(i * 2) * 3 + c], flat[(i * 2 + 1) * 3 + c]); if (n > 3 && ev[i * 3 + c] > 0 && !Number.isNaN(lo)) cut[(i * J + j) * 3 + c] = Math.max(0, lo * 0.97 - q / n) * ev[i * 3 + c]; if (i + h6 < N) { q += val(i + h6); n += has(i + h6); } if (i - h6 >= 0) { q -= val(i - h6); n -= has(i - h6); } } }
    const m = J * 3, run = new Float32Array(N); for (let o = 0; o < m; o++) for (let pass = 0; pass < 2; pass++) { let q = 0; for (let i = 0; i < N; i++) run[i] = cut[i * m + o]; for (let k = 0; k < h6; k++) q += run[k]; for (let i = 0; i < N; i++) { cut[i * m + o] = q / (2 * h6); q += (run[i + h6] ?? 0) - (run[i - h6] ?? 0); } }
    for (let o = 0; o < E.length; o++) E[o] = Math.max(0, E[o] - cut[o]); }
  // Colour that is left in a lane along a longer way, unlike both sides, is the rest of the streak
  const K = new Float32Array(N * J * 3).fill(1);
  { const h8 = Math.round((0.03 * D) / st), V = new Float32Array(N * 3), U = new Float32Array(N * 3), smooth = (get: (i: number) => number, put: (i: number, v: number) => void) => { let q = 0, n = 0; const add = (i: number, s: number) => { if (i < 0 || i >= N) return; const e = get(i); if (!Number.isNaN(e)) { q += s * e; n += s; } }; for (let k = 0; k < h8; k++) add(k, 1); for (let i = 0; i < N; i++) { add(i + h8, 1); put(i, n > 3 ? q / n : NaN); add(i - h8, -1); } };
    const side = [new Float32Array(N * 3), new Float32Array(N * 3)]; for (let s = 0; s < 2; s++) for (let c = 0; c < 3; c++) smooth((i) => flat[(i * 2 + s) * 3 + c], (i, v) => { side[s][i * 3 + c] = v; });
    const lum = (a: Float32Array, o: number) => 0.3 * a[o] + 0.5 * a[o + 1] + 0.2 * a[o + 2];
    for (let j = 1; j < J - 1; j++) { const f = Math.min(1, Math.max(0, (j / (J - 1) - 0.25) * 2)); for (let c = 0; c < 3; c++) { const ok = (i: number) => { const q = (i * J + j) * 3; return Math.max(P[q], P[q + 1], P[q + 2]) < 0.9; }; smooth((i) => (ok(i) ? Math.max(0, P[(i * J + j) * 3 + c] - E[(i * J + j) * 3 + c]) : NaN), (i, v) => { V[i * 3 + c] = v; }); smooth((i) => (ok(i) ? E[(i * J + j) * 3 + c] : NaN), (i, v) => { U[i * 3 + c] = v; }); }
      for (let i = 0; i < N; i++) { const o = i * 3, l0 = lum(side[0], o), l1 = lum(side[1], o), lv = lum(V, o), le = lum(U, o); if (!(l0 > 0.002 && l1 > 0.002 && lv > 0.002)) continue; let off = 0; for (let c = 0; c < 3; c++) off = Math.max(off, Math.abs(side[0][o + c] / l0 - side[1][o + c] / l1)); const wt = sm(0.05, 0.3, le / (lv + le)) * (1 - sm(0.25, 0.7, off)); if (!wt) continue;
        for (let c = 0; c < 3; c++) K[(i * J + j) * 3 + c] = 1 + (Math.min(1.5, Math.max(0.6, ((side[0][o + c] / l0) * (1 - f) + (side[1][o + c] / l1) * f) / Math.max(0.02, V[o + c] / lv))) - 1) * wt; } } }
  // White places: nothing is left there, so it is taken from the nearest places on both sides that still have something
  const F = new Float32Array(N * J * 3);
  { const lo = new Float32Array(N * J), G3 = new Float32Array(N * J * 3), res = (q: number, c: number) => Math.min(P[q * 3 + c], Math.max(P[q * 3 + c] * 0.06, P[q * 3 + c] - E[q * 3 + c]) * K[q * 3 + c]);
    for (let q = 0; q < N * J; q++) { const t = Math.max(P[q * 3], P[q * 3 + 1], P[q * 3 + 2]); lo[q] = Number.isNaN(t) ? 2 : sm(0.82, 0.97, t) * sm(0.04, 0.2, Math.max(E[q * 3], E[q * 3 + 1], E[q * 3 + 2])); }
    for (let i = 0; i < N; i++) { const pick = (j: number, s: number): number[] | null => { while (j > 0 && j < J - 1 && lo[i * J + j] > 0.12) j += s; const v = [0, 0, 0]; let n = 0; for (let k = 0; k < 4; k++) { const g = j + s * k; if (g < 0 || g >= J || lo[i * J + g] > 0.12) continue; for (let c = 0; c < 3; c++) v[c] += res(i * J + g, c); n++; } return n ? [v[0] / n, v[1] / n, v[2] / n, j] : null; };
      for (let j = 0; j < J; j++) { if (lo[i * J + j] <= 0.12) { for (let c = 0; c < 3; c++) G3[(i * J + j) * 3 + c] = res(i * J + j, c); continue; } if (lo[i * J + j] > 1) { for (let c = 0; c < 3; c++) G3[(i * J + j) * 3 + c] = NaN; continue; } const l = pick(j, -1), q = pick(j, 1); const v = l && q ? [0, 1, 2].map((c) => l[c] + ((q[c] - l[c]) * (j - l[3])) / Math.max(1, q[3] - l[3])) : (l ?? q);
        if (l && q && v) { // it was white, so what is behind is at least what the streak could not give
          const lum = (e: number[]) => 0.3 * e[0] + 0.5 * e[1] + 0.2 * e[2], u = lum([0, 1, 2].map((c) => res(i * J + j, c))), b = lum(l) > lum(q) ? l : q, k = Math.min(1, Math.max(0, (u - lum(v)) / Math.max(0.01, lum(b) - lum(v)))); for (let c = 0; c < 3; c++) v[c] += (b[c] - v[c]) * k; }
        for (let c = 0; c < 3; c++) G3[(i * J + j) * 3 + c] = v ? v[c] : NaN; } }
    const h7 = Math.max(2, Math.round((0.004 * D) / st)); for (let o = 0; o < J * 3; o++) for (let i = 0; i < N; i++) { let v = 0, n = 0; for (let k = -h7; k <= h7; k++) { const e = G3[Math.min(N - 1, Math.max(0, i + k)) * J * 3 + o]; if (!Number.isNaN(e)) { v += e; n++; } } F[i * J * 3 + o] = n ? v / n : NaN; } }
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { const X = x + 0.5 - a[0], Y = y + 0.5 - a[1], t = (X * dx + Y * dy - from) / st, s = (-X * dy + Y * dx) / js + HJ; if (s < 0 || s >= J - 1 || t < 0 || t >= N - 1) continue; const i0 = Math.floor(t), fi = t - i0, j0 = Math.floor(s), fj = s - j0, q = (i0 * J + j0) * 3, o = (y * W + x) * 3;
    let sun = 1; for (const u of discs) sun = Math.min(sun, sm(1.0, 1.35 + Math.min(0.55, Math.max(0, (w / u.r - 0.25) * 3)), Math.hypot(x - u.x, y - u.y) / u.r)); if (!sun) continue;
    const e = [0, 1, 2].map((c) => (E[q + c] * (1 - fj) + E[q + 3 + c] * fj) * (1 - fi) + (E[q + J * 3 + c] * (1 - fj) + E[q + J * 3 + 3 + c] * fj) * fi), top = Math.max(d[o], d[o + 1], d[o + 2]), lost = sm(0.82, 0.97, top) * sm(0.04, 0.2, Math.max(...e));
    for (let c = 0; c < 3; c++) { const sub = Math.min(d[o + c], Math.max(dark[i0 * 3 + c], d[o + c] * 0.06, d[o + c] - e[c]) * ((K[q + c] * (1 - fj) + K[q + 3 + c] * fj) * (1 - fi) + (K[q + J * 3 + c] * (1 - fj) + K[q + J * 3 + 3 + c] * fj) * fi)), bg = (F[q + c] * (1 - fj) + F[q + 3 + c] * fj) * (1 - fi) + (F[q + J * 3 + c] * (1 - fj) + F[q + J * 3 + 3 + c] * fj) * fi, v = Number.isNaN(bg) ? sub : sub + (Math.min(d[o + c], bg) - sub) * lost; out.d[o + c] = d[o + c] + (v - d[o + c]) * sun; } }
  return quick ? out : match(im, overSky(im, out, a, b, w, disc), a, b, w);
}
