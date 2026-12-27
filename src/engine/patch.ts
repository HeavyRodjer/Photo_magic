// Multi-scale PatchMatch inpainting for the areas where a flare clipped the sensor and nothing can be recovered.
// Runs on a small crop (<= ~220 px), so it takes tens of milliseconds on a phone.

export interface Crop {
  w: number;
  h: number;
  d: Float32Array; // RGB
}

const R = 3; // 7x7 patches

/** Deterministic PRNG: the same strokes always give the same pixels (preview = export). */
function rng(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function half(c: Crop, hole: Uint8Array): { c: Crop; hole: Uint8Array } {
  const w = Math.max(1, c.w >> 1), h = Math.max(1, c.h >> 1);
  const d = new Float32Array(w * h * 3), m = new Uint8Array(w * h);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      let n = 0, r = 0, g = 0, b = 0;
      for (let k = 0; k < 4; k++) {
        const i = Math.min(c.h - 1, y * 2 + (k >> 1)) * c.w + Math.min(c.w - 1, x * 2 + (k & 1));
        if (hole[i]) continue;
        n++;
        r += c.d[i * 3];
        g += c.d[i * 3 + 1];
        b += c.d[i * 3 + 2];
      }
      const o = y * w + x;
      if (n) d.set([r / n, g / n, b / n], o * 3);
      else m[o] = 1;
    }
  return { c: { w, h, d }, hole: m };
}

/** Fills hole pixels from the rest of the crop. `init` seeds the coarsest guess (smooth fill). */
export function patchFill(src: Crop, hole: Uint8Array, init: Float32Array): Float32Array {
  const levels: { c: Crop; hole: Uint8Array }[] = [{ c: { ...src, d: src.d.slice() }, hole }];
  while (Math.min(levels[levels.length - 1].c.w, levels[levels.length - 1].c.h) > 36 && levels.length < 5) {
    const l = levels[levels.length - 1];
    levels.push(half(l.c, l.hole));
  }
  const rand = rng(src.w * 7919 + src.h);
  let prev: Float32Array | null = null, pw = 0, ph = 0;

  for (let lv = levels.length - 1; lv >= 0; lv--) {
    const { c, hole: hm } = levels[lv];
    const { w, h, d } = c;
    const holes: number[] = [];
    const usable = new Uint8Array(w * h);
    const bad = new Int32Array((w + 1) * (h + 1));
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) bad[(y + 1) * (w + 1) + x + 1] = hm[y * w + x] + bad[y * (w + 1) + x + 1] + bad[(y + 1) * (w + 1) + x] - bad[y * (w + 1) + x];
    const src0: number[] = [];
    for (let y = R; y < h - R; y++)
      for (let x = R; x < w - R; x++) {
        const s = bad[(y + R + 1) * (w + 1) + x + R + 1] - bad[(y - R) * (w + 1) + x + R + 1] - bad[(y + R + 1) * (w + 1) + x - R] + bad[(y - R) * (w + 1) + x - R];
        if (!s) {
          usable[y * w + x] = 1;
          src0.push(y * w + x);
        }
      }
    for (let i = 0; i < hm.length; i++) if (hm[i]) holes.push(i);
    const scale = 2 ** lv;
    for (const i of holes) {
      const x = i % w, y = (i / w) | 0;
      const from = prev ? prev : init;
      const fw = prev ? pw : src.w, fh = prev ? ph : src.h, k = prev ? 0.5 : scale;
      const j = Math.min(fh - 1, Math.floor(y * k)) * fw + Math.min(fw - 1, Math.floor(x * k));
      d.set([from[j * 3], from[j * 3 + 1], from[j * 3 + 2]], i * 3);
    }
    if (src0.length < 12) {
      prev = d;
      pw = w;
      ph = h;
      continue;
    }
    // Every patch that touches the hole gets a nearest source patch.
    const centres: number[] = [];
    for (let y = R; y < h - R; y++) for (let x = R; x < w - R; x++) if (!usable[y * w + x]) centres.push(y * w + x);
    const nn = new Int32Array(w * h).fill(-1), cost = new Float32Array(w * h).fill(Infinity);
    const dist = (a: number, b: number, lim: number) => {
      let s = 0;
      for (let yy = -R; yy <= R; yy++) {
        let p = (a + yy * w - R) * 3, q = (b + yy * w - R) * 3;
        for (let e = p + (2 * R + 1) * 3; p < e; p++, q++) {
          const v = d[p] - d[q];
          s += v * v;
        }
        if (s > lim) return s;
      }
      return s;
    };
    const tryIt = (a: number, b: number) => {
      if (b < 0 || b >= usable.length || !usable[b]) return;
      const s = dist(a, b, cost[a]);
      if (s < cost[a]) {
        cost[a] = s;
        nn[a] = b;
      }
    };
    const em = lv === 0 ? 2 : 5;
    for (let it = 0; it < em; it++) {
      for (const a of centres) {
        cost[a] = Infinity;
        if (nn[a] < 0) nn[a] = src0[(rand() * src0.length) | 0];
        cost[a] = dist(a, nn[a], Infinity);
      }
      for (let pm = 0; pm < 4; pm++) {
        const dir = pm % 2 ? -1 : 1;
        for (let n = 0; n < centres.length; n++) {
          const a = centres[dir > 0 ? n : centres.length - 1 - n];
          const l = a - dir, u = a - dir * w;
          if (nn[l] >= 0) tryIt(a, nn[l] + dir);
          if (u >= 0 && u < nn.length && nn[u] >= 0) tryIt(a, nn[u] + dir * w);
          const bx = nn[a] % w, by = (nn[a] / w) | 0;
          for (let rad = Math.max(w, h); rad >= 1; rad >>= 1) {
            const x = (bx + (rand() * 2 - 1) * rad) | 0, y = (by + (rand() * 2 - 1) * rad) | 0;
            if (x >= R && y >= R && x < w - R && y < h - R) tryIt(a, y * w + x);
          }
        }
      }
      // Vote: overlapping patches are averaged by similarity; the last pass takes the single best (keeps texture).
      const acc = new Float32Array(w * h * 3), wt = new Float32Array(w * h);
      const last = lv === 0 && it === em - 1;
      for (const a of centres) {
        const b = nn[a], k = Math.exp(-cost[a] * (last ? 60 : 12)) + 1e-5;
        const rr = last ? 1 : R;
        for (let yy = -rr; yy <= rr; yy++)
          for (let xx = -rr; xx <= rr; xx++) {
            const p = a + yy * w + xx, q = b + yy * w + xx;
            if (!hm[p]) continue;
            acc[p * 3] += d[q * 3] * k;
            acc[p * 3 + 1] += d[q * 3 + 1] * k;
            acc[p * 3 + 2] += d[q * 3 + 2] * k;
            wt[p] += k;
          }
      }
      for (const i of holes) if (wt[i] > 0) for (let c3 = 0; c3 < 3; c3++) d[i * 3 + c3] = acc[i * 3 + c3] / wt[i];
    }
    prev = d;
    pw = w;
    ph = h;
  }
  return prev!;
}
