import type { Lin } from './analysis';
const sm = (a: number, b: number, x: number) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
const med = (v: number[], q = 0.5) => (v.length ? v.sort((a, b) => a - b)[Math.min(v.length - 1, Math.floor(v.length * q))] : NaN);
/** Over an even sky nothing has to be guessed: the light of the sky is the same at the same distance from the sun, so it is taken from both sides along the arc */
export function overSky(im: Lin, out: Lin, a: number[], b: number[], w: number, disc?: { x: number; y: number; r: number }): Lin {
  const { w: W, h: H, d } = im, D = Math.max(W, H), L = Math.hypot(b[0] - a[0], b[1] - a[1]), th = Math.atan2(b[1] - a[1], b[0] - a[0]), ux = Math.cos(th), uy = Math.sin(th);
  // the middle of the arcs: the sun, brought onto the line of the streak; far away when it is outside the photo
  const far = disc?.r ? (a[0] - disc.x) * ux + (a[1] - disc.y) * uy : 20 * D, cx = a[0] - ux * far, cy = a[1] - uy * far, r = disc?.r ?? 0;
  const st = 2, from = r ? r * 0.25 : far - 0.12 * D, to = far + L + 0.35 * D, N = Math.ceil((to - from) / st), HJ = 32, J = 2 * HJ + 1, js = (4.6 * w) / HJ, tight = (rho: number) => Math.min(1, (1.25 * rho) / (4.6 * w));
  const P = new Float32Array(N * J * 3), root = new Float32Array(N * J);
  for (let i = 0; i < N; i++) { const rho = from + i * st, z = tight(rho) * js; for (let j = 0; j < J; j++) { const f = th + ((j - HJ) * z) / rho, X = cx + Math.cos(f) * rho - 0.5, Y = cy + Math.sin(f) * rho - 0.5, x0 = Math.floor(X), y0 = Math.floor(Y), o = (i * J + j) * 3; if (x0 < 0 || y0 < 0 || x0 >= W - 1 || y0 >= H - 1) { P[o] = P[o + 1] = P[o + 2] = root[i * J + j] = NaN; continue; } const u = X - x0, v = Y - y0, q = (y0 * W + x0) * 3; for (let c = 0; c < 3; c++) P[o + c] = (d[q + c] * (1 - u) + d[q + 3 + c] * u) * (1 - v) + (d[q + W * 3 + c] * (1 - u) + d[q + W * 3 + 3 + c] * u) * v; root[i * J + j] = Math.sqrt(0.3 * P[o] + 0.5 * P[o + 1] + 0.2 * P[o + 2]); } }
  // How wide it is at every distance: from the middle to where it stops falling
  const h = Math.max(3, Math.round((0.014 * D) / st)), K = 4, n = Math.ceil(N / K), A = new Float32Array(n), B = new Float32Array(n), even = new Float32Array(n), known = new Uint8Array(n), alike = new Float32Array(n), cut = new Uint8Array(n);
  const row = (i: number) => { const l = new Float32Array(J); for (let j = 0; j < J; j++) { const v: number[] = []; for (let k = -h; k <= h; k += 2) { const e = root[Math.min(N - 1, Math.max(0, i + k)) * J + j]; if (!Number.isNaN(e)) v.push(e); } l[j] = v.length > h * 0.6 ? med(v) : NaN; } return l; };
  for (let k = 0; k < n; k++) { const l = row(Math.min(N - 1, k * K)), m = Math.max(...[-3, -2, -1, 0, 1, 2, 3].map((q) => l[HJ + q]).filter((e) => !Number.isNaN(e)), 0);
    const edge = (s: number) => { for (let q = 5; q <= HJ - 3; q++) { const v = l[HJ + s * q]; if (Number.isNaN(v)) return NaN; let low = v; for (let g = q + 1; g <= Math.min(HJ, q + 7); g++) { const u = l[HJ + s * g]; if (u < low) low = u; } if (m - v > 0.01 && v - low < Math.max(0.006, (m - v) * 0.06)) return q; } return m - l[HJ + s * (HJ - 3)] > 0.01 ? NaN : 8; }; // no brighter than what is beside it: all white, or the streak has ended
    A[k] = edge(-1); B[k] = edge(1); }
  const steady = (v: Float32Array) => { const q = Math.round((0.05 * D) / st / K); return v.map((_, k) => { const u: number[] = []; for (let g = -q; g <= q; g++) { const e = v[k + g]; if (e !== undefined && !Number.isNaN(e)) u.push(e); } return Number.isNaN(v[k]) && u.length < q ? NaN : med(u, 0.6); }); };
  // by the edge of the photo one side is cut off: as wide as nearby
  const near = (v: Float32Array) => { const q = Math.round((0.12 * D) / st / K); return v.map((e, k) => { if (!Number.isNaN(e)) return e; for (let g = 1; g <= q; g++) for (const u of [v[k - g], v[k + g]]) if (u !== undefined && !Number.isNaN(u)) return u; return NaN; }); };
  const eA = near(steady(A)), eB = near(steady(B)), F = new Float32Array(N * J * 3), bg = new Float32Array(N * J * 3);
  // How even both sides are, without the steady change along the way
  const rough = (i: number, j: number) => { const v: number[] = []; const g = Math.max(2, h >> 1); for (let k = -h; k <= h; k += 2) for (const q of [0, 3]) { const J0 = j + (j < HJ ? -q : q); if (J0 < 0 || J0 >= J) continue; const e0 = root[(i + k - g) * J + J0], e1 = root[(i + k) * J + J0], e2 = root[(i + k + g) * J + J0]; const e = Math.abs(e1 - (e0 + e2) / 2); if (!Number.isNaN(e)) v.push(e); } return v.length > 5 ? med(v, 0.65) : NaN; };
  const l0 = (i: number, j: number) => root[Math.min(N - 1, i) * J + j];
  for (let k = 0; k < n; k++) { const i = k * K; if (Number.isNaN(eA[k]) || Number.isNaN(eB[k])) continue; const jl = HJ - eA[k], jr = HJ + eB[k], ql = rough(i, jl - 1), qr = rough(i, jr + 1), cutL = Number.isNaN(ql) || Number.isNaN(l0(i, jl)), cutR = Number.isNaN(qr) || Number.isNaN(l0(i, jr)), q = cutL && cutR ? NaN : Math.max(cutL ? 0 : ql, cutR ? 0 : qr, ...[0.5, 0.25, 0, -0.25, -0.5].map((g) => rough(i, HJ - 3 + Math.round(g < 0 ? g * eA[k] : g * eB[k])) * 0.8 || 0)), l = row(i); known[k] = +!Number.isNaN(q); cut[k] = +(cutL || cutR); alike[k] = cutL || cutR ? 1 : 1 - sm(0.05, 0.12, Math.abs(l[jl] - l[jr])) || 0;
    const lr = cutL || cutR ? 0 : Math.abs(l[jl] - l[jr]) * (r ? sm(0.4, 2.5, (from + i * st) / r - 0.6) : 1);
    // darker between them than at both sides: the edge of a wall or a cloud lies under the streak
    let step = 0; for (let j = Math.round(jl) + 1; j < jr; j++) { const t = (j - jl) / (jr - jl), e = l[Math.round(jl)] * (1 - t) + l[Math.round(jr)] * t - l[j]; if (e > step) step = e; }
    even[k] = Number.isNaN(q) ? 0 : (1 - sm(0.014, 0.026, q)) * (1 - sm(0.08, 0.16, lr)) * (1 - sm(0.02, 0.045, step)) || 0; }
  // the edge of the disc itself is steep: there it counts as even when the ring around it is
  if (r) { const k1 = Math.ceil((1.25 * r - from) / st / K), k2 = Math.ceil((1.5 * r - from) / st / K), ring = med(Array.from(even.subarray(k1, k2 + 1))); for (let k = 0; k < k1; k++) if (known[k]) even[k] = ring * alike[k]; }
  const L2 = new Float32Array(N * 3).fill(NaN), R2 = new Float32Array(N * 3).fill(NaN), both: number[] = [], lane = (i: number, v: Float32Array) => { const kf = Math.min(n - 1.001, i / K), k0 = Math.floor(kf), f = kf - k0; return v[k0] * (1 - f) + v[k0 + 1] * f; };
  for (let i = 0; i < N; i++) { const jl = HJ - lane(i, eA), jr = HJ + lane(i, eB); if (Number.isNaN(jl) || Number.isNaN(jr)) continue;
    const side = (j: number, s: number, c: number) => { const v: number[] = [], g0 = Math.min(6, Math.max(1, Math.round((from + i * st - r * 0.9) / 8))); for (let k = -g0; k <= g0; k++) for (let q = 0; q < 4; q++) { const g = Math.round(j) + s * q; if (g < 0 || g >= J || i + k < 0 || i + k >= N) continue; const e = P[((i + k) * J + g) * 3 + c]; if (!Number.isNaN(e)) v.push(e); } return v.length > 2 * g0 ? med(v) : NaN; };
    for (let c = 0; c < 3; c++) { L2[i * 3 + c] = side(jl, -1, c); R2[i * 3 + c] = side(jr, 1, c); } if (!Number.isNaN(L2[i * 3]) && !Number.isNaN(R2[i * 3]) && !cut[Math.floor(i / K)] && even[Math.floor(i / K)] > 0.8 && [0, 1, 2].every((c) => Math.abs(L2[i * 3 + c] - R2[i * 3 + c]) < 0.25 * Math.max(L2[i * 3 + c], R2[i * 3 + c]) + 0.01)) both.push(i); }
  // the very place the background is taken from: when one side is already on a wall the sides do not agree
  for (let k = 0; k < n; k++) { const i = k * K; if (cut[k] || i >= N || Number.isNaN(L2[i * 3]) || Number.isNaN(R2[i * 3])) continue; const v = (V: Float32Array) => Math.sqrt(0.3 * V[i * 3] + 0.5 * V[i * 3 + 1] + 0.2 * V[i * 3 + 2]); even[k] *= 1 - sm(0.08, 0.16, Math.abs(v(L2) - v(R2)) * (r ? sm(0.4, 2.5, (from + i * st) / r - 0.6) : 1)); }
  // one side only: it counts when an even place with both sides is near
  for (let k = 0; k < n; k++) if (cut[k] && !both.some((e) => Math.abs(e - k * K) * st < 0.12 * D)) even[k] = 0;
  for (let i = 0; i < N; i++) { const lost = Number.isNaN(L2[i * 3]), gone = Number.isNaN(R2[i * 3]); if (lost === gone) continue; let b = -1; for (const e of both) if (b < 0 || Math.abs(e - i) < Math.abs(b - i)) b = e; if (b < 0 || Math.abs(b - i) * st > 0.12 * D) { even[Math.min(n - 1, Math.floor(i / K))] = 0; continue; } for (let c = 0; c < 3; c++) { const k = (R2[b * 3 + c] + 0.01) / (L2[b * 3 + c] + 0.01); if (lost) L2[i * 3 + c] = R2[i * 3 + c] / k; else R2[i * 3 + c] = L2[i * 3 + c] * k; } }
  for (let i = 0; i < N; i++) { const jl = HJ - lane(i, eA), jr = HJ + lane(i, eB); if (Number.isNaN(jl) || Number.isNaN(jr) || Number.isNaN(L2[i * 3])) { F.fill(NaN, i * J * 3, (i + 1) * J * 3); bg.fill(NaN, i * J * 3, (i + 1) * J * 3); continue; }
    for (let j = 0; j < J; j++) { const t = Math.min(1, Math.max(0, (j - jl) / (jr - jl))), inside = sm(jl - 1, jl + 2, j) * (1 - sm(jr - 2, jr + 1, j)); for (let c = 0; c < 3; c++) { const o = (i * J + j) * 3 + c, g = L2[i * 3 + c] * (1 - t) + R2[i * 3 + c] * t; bg[o] = g; F[o] = Math.max(0, P[o] - g) * inside; } } }
  // a place is even when everything around it is
  const q0 = Math.round((0.012 * D) / st / K), low = even.map((_, k) => { let v = 1; for (let g = -q0; g <= q0; g++) v = Math.min(v, even[Math.min(n - 1, Math.max(0, k + g))]); return v; }), soft = low.map((_, k) => { let v = 0; for (let g = -q0; g <= q0; g++) v += low[Math.min(n - 1, Math.max(0, k + g))]; return v / (2 * q0 + 1); });
  // Steady along the way: wires, birds and grain are not the streak
  const E = new Float32Array(N * J * 3), hh = Math.max(3, Math.round((0.02 * D) / st));
  for (let i = 0; i < N; i += 2) for (let o = 0; o < J * 3; o++) { const v: number[] = []; const rho = from + i * st, g = Math.min(hh, Math.max(1, Math.round(((rho - r * 0.9) * 0.25) / st))); for (let k = -g; k <= g; k++) { const e = F[(i + k) * J * 3 + o]; if (e !== undefined && !Number.isNaN(e)) v.push(e); } E[i * J * 3 + o] = v.length ? med(v) : 0; }
  // from the middle to both sides it only falls: a second hump is a bright edge of a cloud
  for (let i = 0; i < N; i += 2) { for (let c = 0; c < 3; c++) for (const s of [-1, 1]) { let m = 1e9; for (let q = 0; q <= HJ; q++) { const o = (i * J + HJ + s * q) * 3 + c; if (q > 5) E[o] = Math.min(E[o], m * 1.05); m = q < 5 ? 1e9 : Math.min(m, E[o]); } } if (i + 1 < N) E.copyWithin((i + 1) * J * 3, i * J * 3, (i + 1) * J * 3); }
  // Between even places (over a roof, leaves, wires) the light is what it is before and after them: it changes slowly along the way
  const sure = new Float32Array(N), good = new Float32Array(N), G = E.slice(), rim2 = new Float32Array(N), sky = new Float32Array(N * J * 3).fill(NaN), by = new Float32Array(N), Gb = E.slice(), Sb = new Float32Array(N * J * 3).fill(NaN);
  for (let i = 0; i < N; i++) { const kf = Math.min(n - 1.001, i / K), k0 = Math.floor(kf); good[i] = Number.isNaN(bg[(i * J + HJ) * 3]) ? 0 : soft[k0] * (1 - kf + k0) + soft[k0 + 1] * (kf - k0); }
  // Over something short between even places (a wire, a roof edge) the light is what it is before and after: it changes slowly along the way
  { const last = known.lastIndexOf(1) * K, gap = (0.1 * D) / st, one = (0.05 * D) / st, side = (0.12 * D) / st, mean = (0.02 * D) / st, rim = (0.03 * D) / st, start = r ? Math.ceil((r * 1.8 - from) / st) : 0;
    const avg = (i: number, s: number, V = E) => { const v = new Float32Array(J * 3); let m = 0; for (let k = 0; k < mean; k++) { const g = i + s * k; if (g < 0 || g >= N) break; const u = good[g]; if (u < 0.5) continue; m += u; for (let o = 0; o < J * 3; o++) v[o] += V[g * J * 3 + o] * u; } return m > mean * 0.4 ? v.map((e) => e / m) : null; };
    for (let i = start; i < N; ) { if (good[i] >= 0.8) { i++; continue; } let e = i; while (e < N && good[e] < 0.8) e++; const l = i > start ? avg(i - 1, -1) : null, q = e < N ? avg(e, 1) : null;
      const lb = l && avg(i - 1, -1, bg), qb = q && avg(e, 1, bg);
      // the sky that goes on beside a roof or a tree: how bright it is there is known from the even place before it (with the sun in the photo it gets darker away from it)
      if (!r) for (let k = i; k < e; k++) { const x1 = l ? k - i : 1e9, x2 = q ? e - k : 1e9, o = Math.min(x1, x2); by[k] = 1 - sm(0.06 * D / st, 0.1 * D / st, o); if (!by[k]) continue; const u = x1 <= x2 ? l! : q!; for (let j = 0; j < J; j++) for (let c = 0; c < 3; c++) { let m = 0; for (let g = Math.max(0, j - 5); g <= Math.min(J - 1, j + 5); g++) m = Math.max(m, u[g * 3 + c]); Gb[(k * J + j) * 3 + c] = m; } Sb.set(x1 <= x2 ? lb! : qb!, k * J * 3); }
      if (l || q) for (let k = i; k < e; k++) { const t = (k - i + 1) / (e - i + 1), both = l && q ? 1 - sm(gap, gap * 1.5, e - i) : 0;
        // towards the sun it grows fast, so only away from it; to the edge of the photo both ways
        const in0 = Math.max(both, l ? 1 - sm(0, one, k - i) : 0); rim2[k] = Math.max(q && !r && i === 0 ? 1 - sm(side * 0.6, side, e - k) : 0, l && i >= last - rim ? 1 - sm(side * 0.6, side, k - i) : 0);
        sure[k] = Math.max(in0, rim2[k]); if (!sure[k]) continue; if (rim2[k]) sky.set(l && i >= last - rim ? lb! : qb!, k * J * 3);
        for (let o = 0; o < J * 3; o++) G[k * J * 3 + o] = l && q && both ? l[o] * (1 - t) + q[o] * t : l && (!q || k - i < e - k) ? l[o] : q ? q[o] : l![o]; }
      // it begins and ends softly, or its ends would be seen as thin arcs around the sun
      for (const [k0, s, top] of [[i - 1, -1, sure[i]], [e, 1, sure[e - 1]]]) for (let k = k0; k >= start && k < N && top; k += s) { const f = good[k] < 0.8 ? 0 : (1 - sm(0.8, 0.98, good[k])) * top; if (!f) break; sure[k] = Math.max(sure[k], f); }
      // the sky may grow brighter towards the edge of the photo: both sides show it as long as they agree and change little by little
      const from0 = i, top = !r && i === 0 && !!q, back = !!l && i >= last - rim; if (top || back) { let cur = Array.from((back ? lb! : qb!)); for (let g = 0; g < e - from0; g++) { const k = back ? from0 + g : e - 1 - g; if (!rim2[k]) continue; const o = k * J * 3, m = HJ * 3;
        if (!Number.isNaN(L2[k * 3]) && !Number.isNaN(R2[k * 3]) && [0, 1, 2].every((c) => Math.abs(bg[o + m + c] - cur[m + c]) < 0.05 * cur[m + c] + 0.002 && Math.abs(L2[k * 3 + c] - R2[k * 3 + c]) < 0.25 * cur[m + c])) cur = Array.from(bg.subarray(o, o + J * 3));
        sky.set(cur, o); } }
      i = e; } }
  /** how much the usual measure has missed there: 0 when it is already between both sides */
  const missed = (v: number, a1: number, b1: number) => (v > b1 ? sm(0, 0.15, (v - b1) / (b1 + 0.01)) : v < a1 ? sm(0, 0.15, (a1 - v) / (a1 + 0.01)) : 0);
  const low2 = (i: number, c: number) => { const l = L2[i * 3 + c], q = R2[i * 3 + c]; return Number.isNaN(l) ? (Number.isNaN(q) ? 0 : q) : Number.isNaN(q) ? l : Math.min(l, q); };
  // the disc stays; where only the streak is white inside its circle, the streak goes from there on
  let s0 = (r * 0.45) / st; for (let i = 0; i < s0; i += 2) { const v = [18, 22, 26].flatMap((q) => [root[i * J + HJ - q], root[i * J + HJ + q]]).filter((e) => !Number.isNaN(e)); if (v.length > 2 && med(v, 0.7) < 0.94) { s0 = i; break; } }
  const end = (i: number) => (r ? sm(s0, s0 + (r * 0.25) / st, i) : 1) * (1 - sm(N - (0.2 * D) / st, N - 4, i));
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { const X = x + 0.5 - cx, Y = y + 0.5 - cy, along = X * ux + Y * uy; const across = -X * uy + Y * ux, rho = Math.hypot(X, Y), z = tight(rho), wide = sm(1, 1.6, (1.25 * rho) / (4.6 * w)); if (Math.abs(across) > 4.6 * w || (along <= 0 && wide === 1)) continue; const i = (rho - from) / st, s = Math.min(J - 1.001, Math.max(0, (Math.atan2(across, along) * rho) / (z * js) + HJ)); if (i < 0 || i >= N - 1) continue;
    const i0 = Math.floor(i), e = good[i0] * end(i), e2 = sure[i0] * end(i), e3 = by[i0] * end(i); if (!e && !e2 && !e3) continue;
    const fi = i - i0, j0 = Math.floor(s), fj = s - j0, q = (i0 * J + j0) * 3, o = (y * W + x) * 3, at = (V: Float32Array, c: number) => (V[q + c] * (1 - fj) + V[q + 3 + c] * fj) * (1 - fi) + (V[q + J * 3 + c] * (1 - fj) + V[q + J * 3 + 3 + c] * fj) * fi, lost = sm(0.82, 0.97, Math.max(d[o], d[o + 1], d[o + 2]));
    const edge = 1 - wide * (1 - sm(0, 4, s) * (1 - sm(J - 5, J - 1, s))); // close to the sun the arc is shorter than the streak is wide: beside it nothing is taken
    let like = e3 * edge; if (like) for (let c = 0; c < 3; c++) { const g = at(Sb, c); like *= Number.isNaN(g) ? 0 : sm(0.84, 0.93, d[o + c] / g); }
    if (like) like *= sm(0.05, 0.12, Gb[(i0 * J + HJ) * 3 + 1]);
    let need = 1; if (e2) { const V = out.d[o + 1], g = rim2[i0] ? at(sky, 1) : NaN, l = L2[i0 * 3 + 1], q2 = R2[i0 * 3 + 1]; need = !Number.isNaN(g) ? missed(V, g * 0.97, g * 1.03) : Number.isNaN(l) || Number.isNaN(q2) ? 1 : missed(V, Math.min(l, q2), Math.max(l, q2)); }
    for (let c = 0; c < 3; c++) { let v = out.d[o + c]; const p = d[o + c];
      if (e2) { const l = at(G, c), g = rim2[i0] ? at(sky, c) : NaN, top = Number.isNaN(g) ? l : Math.max(l, ...[-4, -2, 2, 4].map((k) => G[(i0 * J + Math.min(J - 1, Math.max(0, j0 + k))) * 3 + c])); if (!Number.isNaN(l)) v += ((Number.isNaN(g) ? Math.max(p * 0.12, Math.min(p, low2(i0, c) * 0.8), p - l) : Math.max(Math.min(p, g), p - 1.6 * top)) - v) * e2 * need * edge * (Number.isNaN(g) ? 1 - lost * sm(0, 0.03, l) : 1); }
      if (like && !rim2[i0]) { const l = at(Gb, c), g = at(Sb, c); v += (Math.max(Math.min(p, g), p - 1.6 * l) - v) * like; }
      if (e) { const l = at(E, c), g = at(bg, c); if (!Number.isNaN(l) && !Number.isNaN(g)) { const sub = Math.min(Math.max(Math.min(p, g * 0.94), p - l), Math.max(out.d[o + c], g)); /* what the usual measure took from above the sky stays taken */ v += (sub + (Math.min(p, g) - sub) * lost * sm(0, 0.03, l) * sm(0.55, 0.8, g + l) - v) * e * edge; } }
      out.d[o + c] = v; } }
  return out;
}
