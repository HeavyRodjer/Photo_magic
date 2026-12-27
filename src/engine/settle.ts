import type { Lin } from './analysis';

// Last step of the one-touch cleaning. The light of all found streaks is already taken away; what is still there is
//   threads  thin stripes inside the streaks, at slightly other angles than the streak itself
//   veil     light the smeared glass spreads far around a streak: one and the same share of every streak in the photo
//   noise    grain of the bright streak, now on top of the dark scene
// Everything is measured from the light that was taken away, so places without streaks stay as they are.

export interface Way { a: [number, number]; b: [number, number]; w: number; lit?: boolean; fan?: [number, number] }

const smooth = (a: number, b: number, x: number) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
const lum = (d: ArrayLike<number>, i: number) => 0.2126 * d[i] + 0.7152 * d[i + 1] + 0.0722 * d[i + 2];

function blur(d: Float32Array, w: number, h: number, ch: number, r: number, passes = 2): Float32Array {
  let a = d.slice(), b = new Float32Array(d.length);
  const n = 2 * r + 1, row = w * ch, sum = new Float64Array(row);
  for (let p = 0; p < passes; p++) {
    for (let y = 0; y < h; y++) for (let c = 0; c < ch; c++) {
      const o = y * row + c, end = o + (w - 1) * ch;
      let s = 0;
      for (let k = -r; k <= r; k++) s += a[Math.min(end, Math.max(o, o + k * ch))];
      for (let i = o, u = o + (r + 1) * ch, v = o - r * ch; i <= end; i += ch, u += ch, v += ch) {
        b[i] = s / n;
        s += a[u < end ? u : end] - a[v > o ? v : o];
      }
    }
    // Down the columns row by row: the same sums, but memory is read in order
    sum.fill(0);
    for (let k = -r; k <= r; k++) { const o = Math.min(h - 1, Math.max(0, k)) * row; for (let x = 0; x < row; x++) sum[x] += b[o + x]; }
    for (let y = 0; y < h; y++) {
      const o = y * row, u = Math.min(h - 1, y + r + 1) * row, v = Math.max(0, y - r) * row;
      for (let x = 0; x < row; x++) { a[o + x] = sum[x] / n; sum[x] += b[u + x] - b[v + x]; }
    }
  }
  return a;
}

/** Direction of the streaks at every place: that of the nearest one. */
function directions(ways: Way[], w: number, h: number): Float32Array {
  const D = Math.max(w, h), G = 8, gw = Math.ceil(w / G), gh = Math.ceil(h / G), o = new Float32Array(gw * gh * 2);
  const l = ways.map((f) => {
    const x = f.a[0] * w, y = f.a[1] * h, dx = f.b[0] * w - x, dy = f.b[1] * h - y, len = Math.hypot(dx, dy) || 1;
    return { x, y, dx: dx / len, dy: dy / len, len, half: (f.w * D) / 2 };
  });
  for (let g = 0; g < gw * gh; g++) {
    const px = ((g % gw) + 0.5) * G, py = (((g / gw) | 0) + 0.5) * G;
    let best = Infinity;
    for (const f of l) {
      const u = (px - f.x) * f.dx + (py - f.y) * f.dy, v = Math.abs(-(px - f.x) * f.dy + (py - f.y) * f.dx), far = Math.max(0, -u, u - f.len) + v - f.half * 0.3;
      if (far < best) { best = far; o[g * 2] = f.dx; o[g * 2 + 1] = f.dy; }
    }
  }
  return o;
}

/** Thin stripes: brighter or darker than what is beside them, all along the streak. The middle value along the way is the stripe,
 *  the scene is what differs from it. */
function threads(S: Float32Array, T: Float32Array, w: number, h: number, dir: Float32Array): void {
  const G = 8, gw = Math.ceil(w / G), taps = 17, v = new Float32Array(taps);
  for (const r of [4, 2]) {
    const wide = blur(S, w, h, 3, r, 1), H = S.map((e, i) => e - wide[i]), out = new Float32Array(S.length), turn = new Float32Array(w * h).fill(9);
    const med = (x: number, y: number, dx: number, dy: number, c: number) => {
      let n = 0;
      for (let i = 0; i < taps; i++) {
        const t = (i - (taps >> 1)) * 2.5, X = Math.round(x + dx * t), Y = Math.round(y + dy * t);
        if (X >= 0 && Y >= 0 && X < w && Y < h) v[n++] = H[(Y * w + X) * 3 + c];
      }
      // Insertion sort: seventeen values
      for (let i = 1; i < n; i++) { const e = v[i]; let j = i - 1; for (; j >= 0 && v[j] > e; j--) v[j + 1] = v[j]; v[j + 1] = e; }
      return n < 9 ? 0 : v[n >> 1];
    };
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const i = y * w + x, o = i * 3, t = Math.max(T[o], T[o + 1], T[o + 2]);
      if (t < 0.004 || t < 0.03 * wide[o + 1]) continue;
      const g = (((y / G) | 0) * gw + ((x / G) | 0)) * 2, dx = dir[g], dy = dir[g + 1];
      let bx = dx, by = dy;
      let top = -1;
      if ((x | y) & 1 && turn[(y & ~1) * w + (x & ~1)] < 9) { const a = turn[(y & ~1) * w + (x & ~1)]; bx = dx - dy * a; by = dy + dx * a; }
      else for (const a of [-0.15, -0.1, -0.05, 0, 0.05, 0.1, 0.15]) {
        const ux = dx - dy * a, uy = dy + dx * a, e = Math.abs(med(x, y, ux, uy, 1));
        if (e > top * (a ? 1.1 : 1)) { top = e; bx = ux; by = uy; turn[i] = a; }
      }
      for (let c = 0; c < 3; c++) { const most = 0.3 * t + 0.001; out[o + c] = Math.min(most, Math.max(-most, med(x, y, bx, by, c))); }
    }
    for (let i = 0; i < S.length; i++) { S[i] -= out[i]; T[i] += out[i]; }
  }
}

/** Largest shares the glass can spread; more than that is a sky or a lit wall. Three widths around the streaks, two around their lamps. */
const MOST = [0.3, 0.3, 0.15, 1.2, 0.5];

/** Every streak, and the lamp it comes from, spreads a share of its light around itself. How large it is shows in the dark places
 *  near them: they are brighter than dark places further away, the more so the nearer. */
function veil(src: Lin, S: Float32Array, T: Float32Array): { V: Float32Array; dark: number[] } | null {
  const { w, h } = src, G = 4, gw = Math.ceil(w / G), gh = Math.ceil(h / G), n = gw * gh, s = new Float32Array(n * 3), t = new Float32Array(n * 3), lamp = new Float32Array(n * 3), count = new Float32Array(n);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x, o = i * 3, g = ((y / G) | 0) * gw + ((x / G) | 0);
    count[g]++;
    const white = smooth(0.7, 0.95, Math.min(src.d[o], src.d[o + 1], src.d[o + 2]));
    for (let c = 0; c < 3; c++) { s[g * 3 + c] += S[o + c]; t[g * 3 + c] += Math.max(0, T[o + c]); lamp[g * 3 + c] += white; }
  }
  for (let g = 0; g < n; g++) for (let c = 0; c < 3; c++) { s[g * 3 + c] /= count[g]; t[g * 3 + c] /= count[g]; lamp[g * 3 + c] /= count[g]; }
  // Only lamps with a streak on them
  const lit = blur(t, gw, gh, 3, 3, 2);
  for (let g = 0; g < n; g++) { const k = smooth(0.02, 0.1, lum(lit, g * 3)); for (let c = 0; c < 3; c++) lamp[g * 3 + c] *= k; }
  const even = blur(s, gw, gh, 3, 1, 1), floor = new Float32Array(n * 3), r = 3;
  for (let y = 0; y < gh; y++) for (let x = 0; x < gw; x++) for (let c = 0; c < 3; c++) {
    let m = Infinity;
    for (let v = Math.max(0, y - r); v <= Math.min(gh - 1, y + r); v++) for (let u = Math.max(0, x - r); u <= Math.min(gw - 1, x + r); u++) m = Math.min(m, even[(v * gw + u) * 3 + c]);
    floor[(y * gw + x) * 3 + c] = m;
  }
  const B = [blur(t, gw, gh, 3, 3, 3), blur(t, gw, gh, 3, 10, 3), blur(t, gw, gh, 3, 26, 3), blur(lamp, gw, gh, 3, 6, 3), blur(lamp, gw, gh, 3, 16, 3)], nb = B.length, P = nb + 3;
  const rows: number[] = [];
  for (let g = 0; g < n; g++) if (Math.max(floor[g * 3], floor[g * 3 + 1], floor[g * 3 + 2]) < 0.12) rows.push(g);
  if (rows.length < 200) return null;
  const skip = Math.ceil(rows.length / 12000);
  if (skip > 1) rows.splice(0, rows.length, ...rows.filter((_, i) => i % skip === 0));
  // As many places near the streaks as far from them, or the wide dark rest of the photo decides alone
  const near = (g: number) => lum(B[2], g * 3) + lum(B[4], g * 3), mid = rows.map(near).sort((a, b) => a - b), edge = Math.max(mid[mid.length - 1] * 0.12, 1e-4), many = rows.filter((g) => near(g) > edge).length / rows.length;
  // Quantile regression: floor = own darkness of the scene + shares of the spread light; four of five places may be brighter
  let k = new Float64Array(P);
  const use = new Array<boolean>(P).fill(true), fixed = new Float64Array(nb), Q = 0.2;
  for (let it = 0; it < 24; it++) {
    const A = Array.from({ length: P }, () => new Float64Array(P + 1)), f = new Float64Array(P);
    for (const g of rows) for (let c = 0; c < 3; c++) {
      let y = floor[g * 3 + c];
      for (let b = 0; b < nb; b++) y -= fixed[b] * B[b][g * 3 + c];
      f.fill(0);
      for (let b = 0; b < nb; b++) f[b] = use[b] ? B[b][g * 3 + c] : 0;
      f[nb + c] = 1;
      let e = y;
      for (let q = 0; q < P; q++) e -= k[q] * f[q];
      const weight = (it ? (e > 0 ? Q : 1 - Q) / (Math.abs(e) + 0.0008) : 1) * (near(g) > edge ? 1 / (many + 0.05) : 1);
      for (let p = 0; p < P; p++) if (f[p]) { for (let q = 0; q < P; q++) A[p][q] += weight * f[p] * f[q]; A[p][P] += weight * f[p] * y; }
    }
    for (let p = 0; p < P; p++) A[p][p] += 1e-9 + (use[p] ? 0 : 1);
    for (let p = 0; p < P; p++) for (let q = 0; q < P; q++) if (q !== p) { const m = A[q][p] / A[p][p]; for (let u = p; u <= P; u++) A[q][u] -= m * A[p][u]; }
    k = Float64Array.from(A, (row, p) => row[P] / row[p]);
    for (let b = 0; b < nb; b++) if (it > 1 && use[b] && (k[b] < 0 || k[b] > MOST[b])) { use[b] = false; fixed[b] = k[b] < 0 ? 0 : MOST[b]; k[b] = 0; }
  }
  for (let b = 0; b < nb; b++) k[b] = Math.max(0, k[b] + fixed[b]);
  // The share is the same everywhere, the smear on the glass is not quite: a dark place that is still too bright gives more of it, but only
  // light of the streak's own colour and never more than leaves the scene its own darkness in every channel
  const V = new Float32Array(n * 3), keep = blur(floor, gw, gh, 3, 4, 2), share = new Float32Array(n);
  // Colour of the dark places nearby that the veil hardly reaches: taking it away must not push a grey sky past that
  const open = new Float32Array(n), own = new Float32Array(n * 3);
  let peak = 1e-6;
  for (let g = 0; g < n; g++) { for (let b = 0; b < nb; b++) open[g] += k[b] * lum(B[b], g * 3); peak = Math.max(peak, open[g]); }
  for (let g = 0; g < n; g++) { open[g] = Math.exp(-open[g] / (peak * 0.02)) + 1e-5; for (let c = 0; c < 3; c++) own[g * 3 + c] = open[g] * keep[g * 3 + c]; }
  const pure = blur(own, gw, gh, 3, 24, 3), v3 = [0, 0, 0];
  for (let g = 0; g < n; g++) {
    let room = Infinity, dim = 0;
    for (let c = 0; c < 3; c++) {
      let v = 0;
      for (let b = 0; b < nb; b++) v += k[b] * B[b][g * 3 + c];
      const dark = Math.max(0.002, k[nb + c]), f = keep[g * 3 + c];
      V[g * 3 + c] = v3[c] = v;
      room = Math.min(room, Math.max(0, f - 0.7 * dark) / (v + 1e-6));
      dim = Math.max(dim, f / dark);
    }
    const Lf = lum(keep, g * 3) || 1e-6, Lp = lum(pure, g * 3) || 1e-6, Lv = lum(v3, 0);
    for (let c = 0; c < 3; c++) {
      const least = 0.98 * Math.min(keep[g * 3 + c] / Lf, Math.max(1, pure[g * 3 + c] / Lp)), more = v3[c] - least * Lv;
      if (more > 1e-7) room = Math.min(room, Math.max(0, keep[g * 3 + c] - least * Lf) / more);
    }
    share[g] = Math.min(room, 1 + 2 * (1 - smooth(3, 8, dim))); // not over a sky or a lit wall
  }
  const times = blur(share, gw, gh, 1, 4, 2);
  for (let g = 0; g < n; g++) for (let c = 0; c < 3; c++) V[g * 3 + c] *= Math.min(times[g], share[g] * 1.3);
  const soft = blur(V, gw, gh, 3, 2, 2), out = new Float32Array(w * h * 3);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const X = Math.min(gw - 1.001, Math.max(0, (x + 0.5) / G - 0.5)), Y = Math.min(gh - 1.001, Math.max(0, (y + 0.5) / G - 0.5)), x0 = X | 0, y0 = Y | 0, fx = X - x0, fy = Y - y0, o = (y0 * gw + x0) * 3;
    for (let c = 0; c < 3; c++) out[(y * w + x) * 3 + c] = (soft[o + c] * (1 - fx) + soft[o + 3 + c] * fx) * (1 - fy) + (soft[o + gw * 3 + c] * (1 - fx) + soft[o + gw * 3 + 3 + c] * fx) * fy;
  }
  return { V: out, dark: [0, 1, 2].map((c) => Math.min(0.02, Math.max(0, k[nb + c]))) };
}

/** The light of a streak is known to a few percent, and on a dark scene that is a visible band. Of all levels within that error the right one
 *  is what goes on from the clean places on both sides of the streak. Things brighter or darker than the error stay. */
function level(d: Float32Array, T: Float32Array, w: number, h: number, dir: Float32Array): Float32Array {
  const G = 4, gw = Math.ceil(w / G), gh = Math.ceil(h / G), n = gw * gh, m = new Float32Array(n * 3), t = new Float32Array(n * 3), count = new Float32Array(n), doubt = new Float32Array(n), dw = Math.ceil(w / 8);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const o = (y * w + x) * 3, g = ((y / G) | 0) * gw + ((x / G) | 0);
    count[g]++;
    for (let c = 0; c < 3; c++) { m[g * 3 + c] += d[o + c]; t[g * 3 + c] += Math.max(0, T[o + c]); }
  }
  for (let g = 0; g < n; g++) {
    for (let c = 0; c < 3; c++) { m[g * 3 + c] /= count[g]; t[g * 3 + c] /= count[g]; }
    doubt[g] = smooth(0.15, 1, Math.max(t[g * 3], t[g * 3 + 1], t[g * 3 + 2]) / (Math.max(0, lum(m, g * 3)) + 0.004));
  }
  const E = new Float32Array(n * 3), miss = new Float32Array(n * 3), low = new Float32Array(n * 3), high = new Float32Array(n * 3), between = new Float32Array(n * 3), firm = new Float32Array(n), held = new Float32Array(n), span = new Float32Array(n), known = new Uint8Array(n), far = Math.round(Math.max(gw, gh) * 0.12), side = [0, 0, 0, 0, 0, 0], dist = [0, 0];
  const way = (x: number, y: number) => ((y >> 1) * dw + (x >> 1)) * 2;
  /** The nearest clean places on both sides, looking from the cell along (nx, ny) */
  const look = (x: number, y: number, nx: number, ny: number) => {
    side.fill(0); dist[0] = dist[1] = 0;
    for (const q of [0, 1]) {
      let got = 0;
      for (let i = 1; i < far && got < 2; i++) {
        const X = Math.round(x + nx * i * (q ? 1 : -1)), Y = Math.round(y + ny * i * (q ? 1 : -1));
        if (X < 0 || Y < 0 || X >= gw || Y >= gh) break;
        const j = Y * gw + X;
        if (doubt[j] < 0.05) { if (!got) dist[q] = i; got++; for (let c = 0; c < 3; c++) side[q * 3 + c] += m[j * 3 + c]; }
      }
      if (got) for (let c = 0; c < 3; c++) side[q * 3 + c] /= got;
    }
  };
  // The gap between two lines of one streak is as unsure as the lines themselves (a wide streak has no such gaps)
  const most3 = new Float32Array(n);
  for (let y = 0; y < gh; y++) for (let x = 0; x < gw; x++) for (let v = Math.max(0, y - 1); v <= Math.min(gh - 1, y + 1); v++) for (let u = Math.max(0, x - 1); u <= Math.min(gw - 1, x + 1); u++) {
    const o = (v * gw + u) * 3;
    most3[y * gw + x] = Math.max(most3[y * gw + x], t[o], t[o + 1], t[o + 2]);
  }
  // Kerbs, walls and hedges rarely run square to the streak: across it goes the way on which both sides look most alike
  const turns = [0, -0.12, 0.12, -0.25, 0.25, -0.4, 0.4], cells: number[] = [], cost = turns.map(() => new Float32Array(n));
  for (let g = 0; g < n; g++) if (doubt[g] >= 0.02) cells.push(g);
  for (const g of cells) {
    const x = g % gw, y = (g / gw) | 0, e = way(x, y);
    if (x & 1 || y & 1) continue; // every other cell is enough: it is smoothed anyway
    turns.forEach((a, i) => {
      look(x, y, -dir[e + 1] + dir[e] * a, dir[e] + dir[e + 1] * a);
      let v = 1;
      if (dist[0] && dist[1]) { v = 0; for (let c = 0; c < 3; c++) v += Math.abs(Math.log((side[c] + 0.004) / (side[3 + c] + 0.004))) / 3; }
      cost[i][g] = Math.min(1, v) + 0.1 * Math.abs(a);
    });
  }
  const costs = cost.map((c) => blur(c, gw, gh, 1, 2, 2));
  for (const g of cells) {
    const x = g % gw, y = (g / gw) | 0, e = way(x, y);
    let best = 0;
    for (let i = 1; i < turns.length; i++) if (costs[i][g] < costs[best][g]) best = i;
    look(x, y, -dir[e + 1] + dir[e] * turns[best], dir[e] + dir[e + 1] * turns[best]);
    if (!dist[0] && !dist[1]) continue;
    known[g] = 1;
    span[g] = dist[0] + dist[1];
    const both = dist[0] && dist[1], P = dist[0] ? 0 : 3, Q = dist[1] ? 3 : 0, T = (most3[g] += (Math.max(t[g * 3], t[g * 3 + 1], t[g * 3 + 2]) - most3[g]) * smooth(12.5, 15.5, span[g])), L = Math.max(0, Math.min(lum(side, P), lum(side, Q)));
    // Only where the streak outshines both the scene beside it and what was found under it
    firm[g] = both ? smooth(0.6, 2, T / (Math.max(L, 0.6 * lum(m, g * 3)) + 0.004)) * (1 - smooth(18, 40, dist[0] + dist[1])) : 0;
    for (let c = 0; c < 3; c++) { low[g * 3 + c] = Math.min(side[P + c], side[Q + c]); high[g * 3 + c] = Math.max(side[P + c], side[Q + c]); }
    const a = !dist[0] ? 0 : !dist[1] ? 1 : dist[1] / (dist[0] + dist[1]);
    // Too bright: down to what goes on from side to side. Too dark: up to the darker side only, a lit thing beside the streak says nothing
    const dim = !dist[0] ? 1 : !dist[1] ? 0 : lum(side, 0) < lum(side, 3) ? 0 : 1;
    for (let c = 0; c < 3; c++) {
      const e = side[c] * a + side[3 + c] * (1 - a) - m[g * 3 + c];
      between[g * 3 + c] = Math.max(0, side[c] + 0.002) ** a * Math.max(0, side[3 + c] + 0.002) ** (1 - a) - 0.002;
      miss[g * 3 + c] = e < 0 ? e : Math.min(e, Math.max(0, side[dim * 3 + c] - m[g * 3 + c]));
    }
  }
  // Every lane of the streak by itself: the middle value along the way is the error, what differs from it is the scene
  const v = new Float32Array(11), mid = [0, 0, 0], own = [0, 0, 0];
  for (let y = 0; y < gh; y++) for (let x = 0; x < gw; x++) {
    const g = y * gw + x, e = way(x, y);
    if (!known[g]) continue;
    for (let c = 0; c < 3; c++) {
      let k = 0;
      for (let i = -5; i <= 5; i++) {
        const X = Math.round(x + dir[e] * i), Y = Math.round(y + dir[e + 1] * i);
        if (X >= 0 && Y >= 0 && X < gw && Y < gh && known[Y * gw + X]) v[k++] = miss[(Y * gw + X) * 3 + c];
      }
      mid[c] = v.subarray(0, k).sort()[k >> 1];
    }
    // Too bright in just the colour of the streak: that is more of the streak, not a thing
    const o = g * 3, same = -(mid[0] * t[o] + mid[1] * t[o + 1] + mid[2] * t[o + 2]) / (Math.hypot(...mid) * Math.hypot(t[o], t[o + 1], t[o + 2]) + 1e-9), part = 0.2 + 0.2 * smooth(0.85, 0.96, same);
    const top = most3[g], slack = 0.12 * Math.max(t[o], t[o + 1], t[o + 2]);
    // A white box on one side says nothing about the hedge before it: up only where both sides are alike, and beyond dark grey never far
    const apart = Math.log((lum(high, o) + 0.004) / (lum(low, o) + 0.004)), alike = 1 - smooth(0.3, 1, apart), even = (1 - smooth(0.34, 0.44, apart)) * (1 - smooth(12.5, 15.5, span[g]));
    let most = 0;
    for (let c = 0; c < 3; c++) {
      E[o + c] = doubt[g] * mid[c] * (1 - smooth(1.2, 2.5, Math.abs(mid[c]) / (part * t[o + c] + 1e-5)));
      // Two clean places close to each other: under a strong streak nothing in between is darker or brighter than both of them
      const now = m[o + c] + E[o + c], inside = Math.min(high[o + c], Math.max(low[o + c], now));
      own[c] = inside + Math.min(slack * alike, Math.max(-slack, between[o + c] - inside)) - now;
    }
    const Y = Math.max(0, lum(m, o)), up = Math.min(1, Math.max(0.12 * Y, 0.055 - Y, 0.15 * even) / Math.max(1e-6, lum(own, 0)));
    for (let c = 0; c < 3; c++) most = Math.max(most, Math.abs(own[c] *= up));
    held[g] = firm[g] * (1 - smooth(0.3, 0.6, most / (top + 1e-5)));
    for (let c = 0; c < 3; c++) E[o + c] += held[g] * own[c];
  }
  const goal = m.map((v, i) => v + E[i]), sureness = blur(held, gw, gh, 1, 1, 1), broad = blur(t, gw, gh, 3, 1, 1);
  let fix = blur(E, gw, gh, 3, 1, 1);
  for (let pass = 0; pass < 3; pass++) {
    m.fill(0);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const X = Math.min(gw - 1.001, Math.max(0, (x + 0.5) / G - 0.5)), Y = Math.min(gh - 1.001, Math.max(0, (y + 0.5) / G - 0.5)), x0 = X | 0, y0 = Y | 0, fx = X - x0, fy = Y - y0, o = (y0 * gw + x0) * 3, p = (y * w + x) * 3, g = (((y / G) | 0) * gw + ((x / G) | 0)) * 3;
      const at = (a: Float32Array, c: number) => (a[o + c] * (1 - fx) + a[o + 3 + c] * fx) * (1 - fy) + (a[o + gw * 3 + c] * (1 - fx) + a[o + gw * 3 + 3 + c] * fx) * fy;
      // The clean picture right beside the streak stays: there was no light to misjudge
      const k = smooth(0.05, 0.35, Math.max(T[p], T[p + 1], T[p + 2]) / (Math.max(at(broad, 0), at(broad, 1), at(broad, 2)) + 1e-5));
      for (let c = 0; c < 3; c++) { d[p + c] += k * at(fix, c); m[g + c] += d[p + c]; }
    }
    // What the smoothing left over, only where both sides are known
    fix = m.map((v, i) => { const g = (i / 3) | 0; return Math.min(held[g], sureness[g]) * (goal[i] - v / count[g]); });
  }
  return sureness;
}

/** Under a strong streak colour is a small difference of large numbers. How far it can be trusted is known; what is missing is taken
 *  from the nearest places that are sure of theirs. `held`: cells (4 px) that `level` has already matched to both sides. */
function colour(src: Float32Array, d: Float32Array, T: Float32Array, w: number, h: number, held: Float32Array): void {
  const G = 4, gw = Math.ceil(w / G), gh = Math.ceil(h / G), n = gw * gh, a = new Float32Array(n * 4), sure = new Float32Array(w * h), doubt = new Uint8Array(n);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x, o = i * 3, Y = Math.max(0, lum(d, o)), t = Math.max(0, T[o], T[o + 1], T[o + 2]), g = (((y / G) | 0) * gw + ((x / G) | 0)) * 4;
    const k = (sure[i] = 1 - smooth(0.25, 2.5, t / (Y + 0.002))), weight = k * k * (Y / (Y + 0.004)) + 1e-6;
    if (k < 0.995) doubt[g / 4] = 1;
    a[g] += weight; a[g + 1] += (weight * d[o]) / (Y + 0.0005); a[g + 2] += (weight * d[o + 1]) / (Y + 0.0005); a[g + 3] += (weight * d[o + 2]) / (Y + 0.0005);
  }
  // A place unsure of its colour takes it from sure places nearby that are about as bright: the wall goes on as a wall, the hedge as a hedge
  const tone = new Float32Array(n), least = new Float32Array(n), trust = new Float32Array(n), have = new Float32Array(n * 4), mean = new Float32Array(n * 3), R = 22;
  // By distance squared, worked out once: how much a place counts for the colour and for the brightness of its side
  const fall = Float64Array.from({ length: 2 * R * R + 1 }, (_, q) => 1 / (4 + q) ** 2.2), close = Float64Array.from({ length: 2 * R * R + 1 }, (_, q) => 1 / (1 + q) ** 2);
  for (let g = 0; g < n; g++) {
    let Y = 0, c = 0, r = 0, q = 0, b = 0;
    const x0 = (g % gw) * G, y0 = ((g / gw) | 0) * G;
    for (let y = y0; y < Math.min(h, y0 + G); y++) for (let x = x0; x < Math.min(w, x0 + G); x++) { const o = (y * w + x) * 3; Y += Math.max(0, lum(d, o)); r += d[o]; q += d[o + 1]; b += d[o + 2]; c++; }
    tone[g] = Math.log(Y / c + 0.003);
    trust[g] = a[g * 4] / c;
    mean[g * 3] = Math.max(0, r / (Y || 1)); mean[g * 3 + 1] = Math.max(0, q / (Y || 1)); mean[g * 3 + 2] = Math.max(0, b / (Y || 1));
  }
  for (let g = 0; g < n; g++) {
    if (trust[g] > 0.9) { for (let c = 0; c < 4; c++) have[g * 4 + c] = a[g * 4 + c] / a[g * 4]; continue; }
    const X = g % gw, Y = (g / gw) | 0;
    // The neighbours of doubtful cells are blended in as well
    if (!doubt[g] && !doubt[g + 1] && !doubt[g - 1] && !doubt[g + gw] && !doubt[g - gw] && !doubt[g + gw + 1] && !doubt[g - gw - 1] && !doubt[g + gw - 1] && !doubt[g - gw + 1]) { for (let c = 0; c < 4; c++) have[g * 4 + c] = a[g * 4 + c] / a[g * 4]; continue; }
    let m = 1e-9, r = 0, q = 0, b = 0;
    const sum = [0, 0, 0, 0], mass = [0, 0, 0, 0];
    let darkest = Infinity;
    for (let v = Math.max(0, Y - R); v <= Math.min(gh - 1, Y + R); v++) for (let u = Math.max(0, X - R); u <= Math.min(gw - 1, X + R); u++) {
      const e = v * gw + u, t = trust[e];
      if (t < 0.02) continue;
      const dx = u - X, dy = v - Y, far = dx * dx + dy * dy, off = tone[e] - tone[g], tt = t * t;
      const k = tt * tt * (tt * Math.exp(-(off * off) / 0.4) + 1e-4) * fall[far], s = k / a[e * 4];
      if (t > 0.5) { // brightness on each of the four sides, the nearest places first
        const side = Math.abs(dx) > Math.abs(dy) ? (dx > 0 ? 0 : 1) : dy > 0 ? 2 : 3, near = close[far];
        sum[side] += near * tone[e]; mass[side] += near;
        if (t > 0.6 && far < 200) darkest = Math.min(darkest, tone[e]);
      }
      m += k; r += s * a[e * 4 + 1]; q += s * a[e * 4 + 2]; b += s * a[e * 4 + 3];
    }
    const f = held[g];
    have.set([1, (r / m) * (1 - f) + mean[g * 3] * f, (q / m) * (1 - f) + mean[g * 3 + 1] * f, (b / m) * (1 - f) + mean[g * 3 + 2] * f], g * 4);
    const sides = sum.map((v, i) => (mass[i] > 1e-7 ? v / mass[i] : Infinity)), dim = Math.min(...sides);
    least[g] = Math.max(0, dim < Infinity ? 0.5 * (Math.exp(dim) - 0.003) : 0, darkest < Infinity ? 0.85 * (Math.exp(darkest) - 0.003) : 0);
  }
  const p = [0, 0, 0], ground = blur(least, gw, gh, 1, 1, 2), seen = blur(src, w, h, 3, 1, 2), light = blur(T, w, h, 3, 1, 2);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x, o = i * 3, k = sure[i] ** 1.7;
    if (k > 0.995) continue;
    const X = Math.min(gw - 1.001, Math.max(0, (x + 0.5) / G - 0.5)), Z = Math.min(gh - 1.001, Math.max(0, (y + 0.5) / G - 0.5)), x0 = X | 0, y0 = Z | 0, fx = X - x0, fy = Z - y0, g = (y0 * gw + x0) * 4;
    const at = (c: number) => (have[g + c] * (1 - fx) + have[g + 4 + c] * fx) * (1 - fy) + (have[g + gw * 4 + c] * (1 - fx) + have[g + gw * 4 + 4 + c] * fx) * fy;
    const low = () => { const e = y0 * gw + x0; return (ground[e] * (1 - fx) + ground[e + 1] * fx) * (1 - fy) + (ground[e + gw] * (1 - fx) + ground[e + gw + 1] * fx) * fy; };
    // Never far below the darkest side: there more light was taken than the streak had
    const Y0 = lum(d, o), Y = Math.max(Y0, low() * (1 - k), 0), m = at(0) || 1e-6;
    for (let c = 0; c < 3; c++) p[c] = at(c + 1) / m;
    // The photo is the scene plus the light of the streak: where it is warmer than that light, the scene is warmer still, never cooler
    const ls = Math.max(1e-5, lum(seen, o)), lt = Math.max(1e-5, lum(light, o));
    // (only where the two colours clearly differ and the streak is not many times brighter: else it is the error of the light that speaks)
    const clear = 1 - smooth(3, 4.5, lt / (Y + 0.002));
    let l = lum(p, 0) || 1, along = 0, far = 0;
    for (let c = 0; c < 3; c++) {
      const was = seen[o + c] / ls, t = light[o + c] / lt - was, q = p[c] / l;
      p[c] = q + ((t > 0 ? Math.min(q, was) : Math.max(q, was)) - q) * clear * smooth(0.09, 0.15, Math.abs(t) / (light[o + c] / lt + was + 0.1));
    }
    l = lum(p, 0) || 1;
    // What differs from the places around it in just the colour of the streak is a rest of the streak
    const own = Math.max(1e-5, lum(d, o));
    for (let c = 0; c < 3; c++) { const t = light[o + c] / lt - p[c] / l; along += (d[o + c] / own - p[c] / l) * t; far += t * t; }
    const K = k * (1 - 0.97 * smooth(0.1, 0.4, Math.abs(along) / (far + 0.02)) * smooth(0.5, 1.3, lt / (own + 0.002)));
    for (let c = 0; c < 3; c++) d[o + c] = d[o + c] * K + ((Y * p[c]) / l) * (1 - K); // k is 0 where nothing is known
  }
}

/** Noise of the photo at every place, in linear light, after the streak was taken away. */
function grain(T: Float32Array, w: number, h: number, part: number, edge: number): Float32Array {
  const s = new Float32Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x, t = Math.max(0, lum(T, i * 3), 0.4 * T[i * 3 + 2], 0.4 * T[i * 3]);
    let step = 0;
    for (const q of [x ? i - 1 : i, x < w - 1 ? i + 1 : i, y ? i - w : i, y < h - 1 ? i + w : i]) step = Math.max(step, Math.abs(lum(T, i * 3) - lum(T, q * 3)));
    s[i] = part * t + edge * step;
  }
  return blur(s, w, h, 1, 1, 1);
}

/** Lone dots are noise: under a bright streak no pixel may be darker or brighter than nearly all pixels around it. */
function dots(S: Float32Array, T: Float32Array, base: Float32Array, w: number, h: number): Float32Array {
  let a = S;
  const v = new Float32Array(16);
  for (const r of [1, 2, 1]) {
    const b = a.slice(), ring: number[] = [];
    for (let y = -r; y <= r; y++) for (let x = -r; x <= r; x++) if (Math.max(Math.abs(x), Math.abs(y)) === r) ring.push(y * w + x);
    for (let y = r; y < h - r; y++) for (let x = r; x < w - r; x++) {
      const i = y * w + x, k = smooth(0.5, 2, lum(T, i * 3) / (Math.max(0, lum(base, i * 3)) + 0.003));
      if (k <= 0) continue;
      for (let c = 0; c < 3; c++) {
        ring.forEach((o, j) => (v[j] = a[(i + o) * 3 + c]));
        const e = v.subarray(0, ring.length).sort(), at = r === 1 ? 2 : 4, n = a[i * 3 + c];
        const by = Math.min(e[ring.length - 1 - at], Math.max(e[at], n)) - n;
        b[i * 3 + c] = n + by * k * (1 - smooth(0.12, 0.3, Math.abs(by) / Math.max(T[i * 3 + c], 1e-6))); // noise is a small part of the streak; letters stand out more
      }
    }
    a = b;
  }
  return a;
}

/** Smooths only what is no larger than the noise; widening steps, colour more than brightness. Values below zero count: cutting them off
 *  first would leave a grey haze. */
function calm(S: Float32Array, T: Float32Array, sigma: Float32Array, w: number, h: number): Float32Array {
  let a: Float32Array = S, b: Float32Array = new Float32Array(S.length);
  const K = [0.375, 0.25, 0.0625];
  let left = 1;
  for (const step of [1, 2, 4, 8]) {
    const guide = blur(a, w, h, 3, 1, 1);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const i = y * w + x, o = i * 3, s = sigma[i];
      if (s < 0.0004 || s < 0.008 * lum(a, o)) { b[o] = a[o]; b[o + 1] = a[o + 1]; b[o + 2] = a[o + 2]; continue; }
      const Y = lum(guide, o), r0 = guide[o] - Y, b0 = guide[o + 2] - Y, sy = 1 / (2 * (1.6 * left * s) ** 2), sc = 1 / (2 * (3 * s) ** 2);
      let wy = 0, y1 = 0, wc = 0, r1 = 0, b1 = 0;
      for (let v = -2; v <= 2; v++) for (let u = -2; u <= 2; u++) {
        const X = x + u * step, Z = y + v * step;
        if (X < 0 || Z < 0 || X >= w || Z >= h) continue;
        const q = (Z * w + X) * 3, k = K[Math.abs(u)] * K[Math.abs(v)], yg = lum(guide, q), dy = (yg - Y) ** 2, dc = (guide[q] - yg - r0) ** 2 + (guide[q + 2] - yg - b0) ** 2, L = lum(a, q);
        const p = k * Math.exp(-dy * sy - dc * sc * 0.5), e = k * Math.exp(-dy * sy * 0.3 - dc * sc * 0.5);
        wy += p; y1 += p * L;
        wc += e; r1 += e * (a[q] - L); b1 += e * (a[q + 2] - L);
      }
      const L = y1 / wy, R = r1 / wc, Bl = b1 / wc;
      b[o] = L + R; b[o + 2] = L + Bl; b[o + 1] = L - (0.2126 * R + 0.0722 * Bl) / 0.7152;
    }
    [a, b] = [b, a === S ? new Float32Array(S.length) : a];
    left *= 0.6;
  }
  // What stands out far more than the noise, against the light of the streak and against its own ground, is a letter or an edge, however
  // thin: the smoothing cannot tell it, its guide is too soft. Specks of noise differ from their ground by a third at most, letters by half
  const out = Float32Array.from(sigma, (s, i) => {
    const Y = Math.max(0, lum(a, i * 3)) + 0.002, t = Math.max(0, lum(T, i * 3)), by = Math.abs(lum(S, i * 3) - lum(a, i * 3));
    return smooth(4, 8, by / (s + 1e-5)) * smooth(0.25, 0.7, by / (t + 1e-5)) * smooth(0.25, 0.5, by / Y) * (1 - smooth(1.5, 3, t / Y));
  }), many = blur(out, w, h, 1, 1, 2);
  for (let i = 0; i < sigma.length; i++) {
    const o = i * 3, k = smooth(0.15, 0.4, many[i]);
    if (k) for (let c = 0; c < 3; c++) a[o + c] += (S[o + c] - a[o + c]) * k;
  }
  return a;
}

/** On an even ceiling or wall every small rest of a streak is a stain. What is there goes on from the clean places around it, unless the
 *  surface itself has edges or a pattern, or what is left stands out too much to be a rest. */
function plain(src: Lin, d: Float32Array, T: Float32Array): void {
  const { w, h } = src, G = 4, gw = Math.ceil(w / G), gh = Math.ceil(h / G), n = gw * gh, m = new Float32Array(n * 3), count = new Float32Array(n), t = new Float32Array(n), fine = new Float32Array(n), soft = blur(d, w, h, 3, 2, 2), white = new Uint8Array(n);
  if (gw < 2 || gh < 2) return;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const o = (y * w + x) * 3, g = ((y / G) | 0) * gw + ((x / G) | 0), Y = Math.max(0, lum(soft, o)) + 0.004;
    count[g]++;
    for (let c = 0; c < 3; c++) m[g * 3 + c] += d[o + c];
    t[g] += Math.max(0, lum(T, o)) / Y;
    fine[g] = Math.max(fine[g], Math.abs(lum(d, o) - lum(soft, o)) / Y);
    if (Math.min(src.d[o], src.d[o + 1], src.d[o + 2]) > 0.8) white[g] = 1;
  }
  for (let g = 0; g < n; g++) { t[g] /= count[g]; for (let c = 0; c < 3; c++) m[g * 3 + c] = Math.max(0, m[g * 3 + c] / count[g]); }
  const reach = blur(t, gw, gh, 1, 1, 2), hole: number[] = [], U = m.slice(), known = new Float32Array(n * 4), open = new Uint8Array(n);
  for (let g = 0; g < n; g++) if (reach[g] > 0.006 && !white[g]) { hole.push(g); open[g] = 1; } else known.set([m[g * 3], m[g * 3 + 1], m[g * 3 + 2], 1], g * 4);
  if (!hole.length) return;
  const done = new Uint8Array(n);
  for (let r = 1, left = hole.length; left && r < Math.max(gw, gh); r *= 2) {
    const b = blur(known, gw, gh, 4, r, 2);
    for (const g of hole) if (!done[g] && b[g * 4 + 3] > 0.05) { done[g] = 1; left--; for (let c = 0; c < 3; c++) U[g * 3 + c] = b[g * 4 + c] / b[g * 4 + 3]; }
  }
  for (let i = 0; i < 300; i++) for (const g of i & 1 ? hole : hole.slice().reverse()) {
    const x = g % gw, l = x ? g - 1 : g, r = x < gw - 1 ? g + 1 : g, a = g >= gw ? g - gw : g, b = g + gw < n ? g + gw : g;
    for (let c = 0; c < 3; c++) U[g * 3 + c] += 1.7 * ((U[l * 3 + c] + U[r * 3 + c] + U[a * 3 + c] + U[b * 3 + c]) / 4 - U[g * 3 + c]);
  }
  // How even the clean places are: 0 where they have clouds, bricks, edges
  const bend = new Float32Array(n * 2);
  for (let y = 0; y < gh; y++) for (let x = 0; x < gw; x++) {
    const g = y * gw + x, q = 3;
    if (open[g] || white[g] || x < q || y < q || x >= gw - q || y >= gh - q) continue;
    const Y = lum(m, g * 3) + 0.004, side = Math.max(Math.abs(lum(m, (g - q) * 3) + lum(m, (g + q) * 3) - 2 * Y + 0.008), Math.abs(lum(m, (g - q * gw) * 3) + lum(m, (g + q * gw) * 3) - 2 * Y + 0.008)) / Y;
    bend[g * 2] = Math.min(0.1, side + fine[g]); bend[g * 2 + 1] = 1;
  }
  const near = blur(bend, gw, gh, 2, 5, 2), wider = blur(bend, gw, gh, 2, 14, 2), edge = blur(fine, gw, gh, 1, 1, 1), k = new Float32Array(n), E = new Float32Array(n * 3);
  for (const g of hole) {
    const Y = lum(U, g * 3) + 0.004, off = Math.max(...[0, 1, 2].map((c) => Math.abs(m[g * 3 + c] - U[g * 3 + c]))) / Y, from = near[g * 2 + 1] > 0.08 ? near : wider, rough = from[g * 2 + 1] > 0.02 ? from[g * 2] / from[g * 2 + 1] : 1;
    k[g] = (1 - smooth(0.05, 0.08, rough)) * (1 - smooth(0.12, 0.25, off)) * (1 - smooth(0.05, 0.12, edge[g]));
  }
  const kk = blur(k, gw, gh, 1, 1, 2);
  for (const g of hole) for (let c = 0; c < 3; c++) E[g * 3 + c] = Math.min(k[g], kk[g]) * (U[g * 3 + c] - m[g * 3 + c]);
  const fix = blur(E, gw, gh, 3, 1, 1);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const X = Math.min(gw - 1.001, Math.max(0, (x + 0.5) / G - 0.5)), Z = Math.min(gh - 1.001, Math.max(0, (y + 0.5) / G - 0.5)), x0 = X | 0, y0 = Z | 0, fx = X - x0, fy = Z - y0, o = (y0 * gw + x0) * 3, p = (y * w + x) * 3;
    for (let c = 0; c < 3; c++) d[p + c] += (fix[o + c] * (1 - fx) + fix[o + 3 + c] * fx) * (1 - fy) + (fix[o + gw * 3 + c] * (1 - fx) + fix[o + gw * 3 + 3 + c] * fx) * fy;
  }
}

/** Where red and green are used up and only blue is left, nothing is known of the scene: it goes on from around, instead of a pure blue the photo never had */
function noBlue(src: Lin, d: Float32Array, T: Float32Array): void {
  const { w, h } = src, n = w * h, bad = new Float32Array(n), good = new Float32Array(n * 4);
  let any = false;
  for (let i = 0; i < n; i++) {
    const o = i * 3, most = Math.max(d[o], d[o + 1], 0), had = src.d[o + 2] / (Math.max(src.d[o], src.d[o + 1]) + 1e-6);
    if (d[o + 2] > Math.max(3.5, 2.5 * had) * most + 0.008 && lum(T, o) > 0.01) { bad[i] = 1; any = true; }
  }
  if (!any) return;
  const wide = blur(bad, w, h, 1, 2, 2);
  for (let i = 0; i < n; i++) { const k = (1 - smooth(0.02, 0.15, wide[i])) ; good.set([d[i * 3] * k, d[i * 3 + 1] * k, d[i * 3 + 2] * k, k], i * 4); }
  const from = blur(good, w, h, 4, 7, 2);
  for (let i = 0; i < n; i++) {
    const k = smooth(0.02, 0.4, wide[i]), s = from[i * 4 + 3];
    if (k && s > 0.02) for (let c = 0; c < 3; c++) d[i * 3 + c] += (Math.min(src.d[i * 3 + c], from[i * 4 + c] / s) - d[i * 3 + c]) * k;
  }
}

export interface Settled {
  /** Light of the scene */
  d: Float32Array;
  /** Coverage, and how much detail of the full-size photo may come through */
  cover: Float32Array;
  loose: Float32Array;
}

/** `raw` is the photo without the light of the streaks (it may go below zero).
 *  Stops between its steps, so that a busy button can keep the screen moving. */
export function* settle(src: Lin, raw: Float32Array, ways: Way[], quick: boolean): Generator<void, Settled> {
  const { w, h } = src, S = raw.slice(), lit = ways.every((f) => f.lit); // over a bright wall the light itself is measured well: only thin rests and noise are left there
  // Where the photo is white the streak cannot be told from the lamp, only from the sky at both sides of the sun: there it is dealt with already
  const sun = ways.some((f) => f.fan);
  for (let i = 0; i < S.length; i += 3) {
    const white = smooth(lit ? 0.92 : 0.8, lit ? 0.99 : 0.97, Math.min(src.d[i], src.d[i + 1], src.d[i + 2]));
    if (white && !sun) for (let c = 0; c < 3; c++) S[i + c] += (src.d[i + c] - S[i + c]) * white;
  }
  const T = src.d.map((v, i) => v - S[i]);
  const dir = directions(ways, w, h);
  threads(S, T, w, h, dir);
  yield;
  const rest = quick || lit ? null : veil(src, S, T), dark = rest?.dark ?? [0, 0, 0];
  if (rest) for (let i = 0; i < S.length; i++) S[i] -= rest.V[i];
  yield;
  const sigma = grain(T, w, h, 0.012, 0.15), base = blur(S, w, h, 3, 4, 2);
  // Where the streak was many times brighter than the scene only noise is left of the fine things
  for (let i = 0; i < sigma.length; i++) sigma[i] *= 1 + 1.6 * smooth(4, 20, lum(T, i * 3) / (Math.max(0, lum(base, i * 3)) + 0.003));
  const rough = grain(T, w, h, 0.05, 1), even = dots(S, T, base, w, h); // stripes finer than this copy are in the full-size photo too
  yield;
  const d = calm(even, T, sigma, w, h), cover = new Float32Array(w * h), loose = new Float32Array(w * h);
  yield;
  if (!lit) {
    const held = level(d, T, w, h, dir);
    yield;
    colour(src.d, d, T, w, h, held);
  } else if (!quick) plain(src, d, T);
  yield;
  // No lone black dots: under a streak nothing is much darker than what is around it
  const around = blur(d, w, h, 3, 3, 2), wide = blur(src.d, w, h, 3, 1, 1);
  for (let i = 0; i < cover.length; i++) {
    const o = i * 3, much = smooth(0.3, 2, lum(T, o) / (Math.max(0, lum(around, o)) + 0.002)) * 0.6;
    for (let c = 0; c < 3; c++) d[o + c] = Math.max(d[o + c], around[o + c] * much, dark[c] * much);
  }
  noBlue(src, d, T);
  // Where a white streak had a sharp edge the full-size photo has a sharper one, that one must not come back
  const L = Float32Array.from({ length: sun ? w * h : 0 }, (_, i) => lum(T, i * 3)), mean = sun ? blur(L, w, h, 1, 2, 2) : L, rim = sun ? blur(L.map((v, i) => Math.abs(v - mean[i])), w, h, 1, 1, 2) : L;
  for (let i = 0; i < cover.length; i++) {
    const o = i * 3, gone = Math.max(src.d[o] - d[o], src.d[o + 1] - d[o + 1], src.d[o + 2] - d[o + 2]), Y = Math.max(0, lum(d, o));
    for (let c = 0; c < 3; c++) d[o + c] = Math.min(Math.max(src.d[o + c], wide[o + c]), Math.max(d[o + c], 0.12 * Y, 0)); // light only adds (the camera sharpens: a thin gap between two lines is too dark in the photo)
    // A lamp keeps its colour: less of its own warm light must not leave it blue
    const warm = sun ? 0 : smooth(0.08, 0.3, Y) * smooth(0, 0.1, (src.d[o] - src.d[o + 2]) / (src.d[o] + 1e-6) + 0.05);
    for (let c = 1; c < 3; c++) {
      const was = src.d[o + c] / (src.d[o] + 1e-6);
      d[o + c] += Math.min(0, d[o] * Math.max(was, Math.min(1, 0.4 + 0.6 * was)) - d[o + c]) * warm;
    }
    cover[i] = smooth(0.0003, 0.002, gone);
    const strong = Math.max(smooth(0.03, 0.4, rough[i] / (Y + 0.004)), sun ? smooth(0.004, 0.02, rim[i]) : 0);
    loose[i] = (1 - strong) ** 3 + 0.06 * Y * strong;
  }
  return { d, cover, loose };
}
