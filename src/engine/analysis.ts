import { srgbToLin } from './look';

// CPU part of automatic streak removal: finds lamps, measures their rays and glow on a ~1280 px linear-light copy.
// The result is a small list of shapes; estimation and subtraction of the light itself is done on the GPU.

/** Linear-light RGB image, 3 floats per pixel. */
export interface Lin {
  w: number;
  h: number;
  d: Float32Array;
}

export interface Light {
  x: number;
  y: number;
  r: number;
  flux: number;
  /** Disc-like blob (a lamp), as opposed to a clipped streak */
  round: boolean;
}
export interface Ray {
  x: number;
  y: number;
  dx: number;
  dy: number;
  r: number;
  len: number;
  /** Half width of the corridor, px */
  sb: number;
  score: number;
  /** Colour of the ray light, max channel = 1 */
  color: [number, number, number];
}
export interface Halo {
  x: number;
  y: number;
  radius: number;
  /** HALO_BINS x RGB, linear light */
  profile: Float32Array;
  /** Luminance of the surroundings without the glow */
  ambient: number;
}
export interface FlareMap {
  lights: Light[];
  rays: Ray[];
  halos: Halo[];
}

export const HALO_BINS = 48;
const LUT8 = Float32Array.from({ length: 256 }, (_, i) => srgbToLin(i / 255));

export function linFromRgba(data: Uint8ClampedArray, w: number, h: number): Lin {
  const d = new Float32Array(w * h * 3);
  for (let i = 0, j = 0; j < d.length; i += 4, j += 3) {
    d[j] = LUT8[data[i]];
    d[j + 1] = LUT8[data[i + 1]];
    d[j + 2] = LUT8[data[i + 2]];
  }
  return { w, h, d };
}

/** Perceived lamp brightness: coloured lamps (tail lights, neon) count too. */
function brightness(img: Lin): Float32Array {
  const p = new Float32Array(img.w * img.h);
  for (let i = 0, j = 0; i < p.length; i++, j += 3) {
    const r = img.d[j], g = img.d[j + 1], b = img.d[j + 2];
    p[i] = 0.6 * Math.max(r, g, b) + 0.4 * (0.2126 * r + 0.7152 * g + 0.0722 * b);
  }
  return p;
}

function box3(p: Float32Array, w: number, h: number): Float32Array {
  const o = new Float32Array(p.length);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const x0 = x ? x - 1 : 0, x1 = x < w - 1 ? x + 1 : x, y0 = (y ? y - 1 : 0) * w, y1 = (y < h - 1 ? y + 1 : y) * w, yc = y * w;
      o[yc + x] = (p[y0 + x0] + p[y0 + x] + p[y0 + x1] + p[yc + x0] + p[yc + x] + p[yc + x1] + p[y1 + x0] + p[y1 + x] + p[y1 + x1]) / 9;
    }
  return o;
}

/** Bright blobs that are compact enough to be a lamp (a sky or a window is not). */
export function findLights(img: Lin, thresholdPct: number, max = 32): Light[] {
  const { w, h } = img;
  const P = brightness(img);
  const thr = srgbToLin(thresholdPct / 100);
  const dt = new Float32Array(w * h);
  for (let i = 0; i < dt.length; i++) dt[i] = P[i] >= thr ? 1e6 : 0;
  // Chamfer distance to the edge of the blob = thickness; thin saturated streaks stay thin, the lamp is thick.
  const D = Math.SQRT2;
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      if (!dt[i]) continue;
      let v = dt[i];
      if (x) v = Math.min(v, dt[i - 1] + 1);
      if (y) v = Math.min(v, dt[i - w] + 1, x ? dt[i - w - 1] + D : 1e6, x < w - 1 ? dt[i - w + 1] + D : 1e6);
      dt[i] = v;
    }
  const long = Math.max(w, h);
  for (let y = h - 1; y >= 0; y--)
    for (let x = w - 1; x >= 0; x--) {
      const i = y * w + x;
      if (!dt[i]) continue;
      let v = dt[i];
      if (x < w - 1) v = Math.min(v, dt[i + 1] + 1);
      if (y < h - 1) v = Math.min(v, dt[i + w] + 1, x ? dt[i + w - 1] + D : 1e6, x < w - 1 ? dt[i + w + 1] + D : 1e6);
      dt[i] = Math.min(v, long);
    }
  const seen = new Uint8Array(w * h);
  const out: Light[] = [];
  const stack: number[] = [];
  for (let s = 0; s < dt.length; s++) {
    if (!dt[s] || seen[s]) continue;
    const comp: number[] = [];
    stack.push(s);
    seen[s] = 1;
    while (stack.length) {
      const i = stack.pop()!;
      comp.push(i);
      const x = i % w;
      for (const n of [x ? i - 1 : -1, x < w - 1 ? i + 1 : -1, i - w, i + w])
        if (n >= 0 && n < dt.length && dt[n] && !seen[n]) {
          seen[n] = 1;
          stack.push(n);
        }
    }
    if (comp.length < 3) continue;
    comp.sort((a, b) => dt[b] - dt[a]);
    const top = dt[comp[0]];
    if (top > long * 0.06) continue; // window, sky, white wall
    const local: Light[] = [];
    for (const i of comp) {
      if (dt[i] < top * 0.5 || local.length >= 3) break;
      const x = i % w, y = (i / w) | 0;
      if (local.some((l) => Math.hypot(l.x - x, l.y - y) < Math.max(l.r, dt[i]) * 2.6 + 3)) continue;
      // plateau centre: average of equally deep neighbours
      let sx = 0, sy = 0, sw = 0;
      const R = Math.ceil(dt[i] * 0.6 + 1);
      for (let yy = Math.max(0, y - R); yy <= Math.min(h - 1, y + R); yy++)
        for (let xx = Math.max(0, x - R); xx <= Math.min(w - 1, x + R); xx++) {
          const k = dt[yy * w + xx] ** 3;
          sx += xx * k;
          sy += yy * k;
          sw += k;
        }
      local.push({ x: sx / sw + 0.5, y: sy / sw + 0.5, r: dt[i], flux: P[i] * dt[i] * dt[i], round: comp.length < 5 * Math.PI * Math.max(dt[i], 1.2) ** 2 });
    }
    out.push(...local);
  }
  return out.sort((a, b) => b.flux - a.flux).slice(0, max);
}

/** Sharpest edge along a band, 1 = light that falls evenly from the axis to the side (R px away). Lens light is soft; curbs, columns
 *  and painted stripes are not. */
export function steepness(img: Lin, x0: number, y0: number, dx: number, dy: number, len: number, R: number): number {
  const SEG = 60, all: number[] = [];
  for (let t = 0; t + Math.min(SEG, len) <= len; t += SEG) {
    const row: number[] = [];
    for (let o = -R; o <= R; o++) {
      let s = 0, n = 0;
      for (let u = t; u < t + SEG; u++) {
        const x = Math.floor(x0 + dx * u - dy * o), y = Math.floor(y0 + dy * u + dx * o);
        if (x < 0 || y < 0 || x >= img.w || y >= img.h) continue;
        const i = (y * img.w + x) * 3;
        s += Math.min(1, img.d[i]) + Math.min(1, img.d[i + 1]) + Math.min(1, img.d[i + 2]);
        n++;
      }
      row.push(n > SEG * 0.6 ? s / n / 3 : NaN);
    }
    const ok = row.filter((v) => !Number.isNaN(v)).sort((p, q) => p - q);
    if (ok.length < R || !ok.length) continue;
    let top = 0;
    for (let i = 3; i < row.length; i++) top = Math.max(top, Math.abs(row[i] - row[i - 3]) || 0);
    all.push((top / (ok[Math.floor(ok.length * 0.97)] - ok[Math.floor(ok.length * 0.1)] + 0.004)) * (R / 3));
  }
  return all.sort((p, q) => p - q)[all.length >> 1] ?? 0;
}

/** Lamps plus the rays and glow around them. `angle` (degrees) forces one streak direction for every lamp. */
export function analyseFlare(img: Lin, o: { threshold: number; angle: number | null }): FlareMap {
  const { w, h } = img;
  const long = Math.max(w, h);
  const scale = long / 1280;
  const P = box3(brightness(img), w, h);
  // A lamp shines out of something darker. White shirts, clouds and windows are just as bright but sit in a bright scene or
  // next to other bright things: treating them as lamps would invent rays across faces. An angle set by hand lifts the scene test.
  const sample = Float32Array.from({ length: 4096 }, (_, i) => P[Math.floor(((i + 0.5) / 4096) * P.length)]).sort();
  const day = o.angle === null && sample[2048] > 0.12;
  const need = Math.min(0.97, srgbToLin(o.threshold / 100 + 0.1)); // the core of a lamp is blown out, a white cloth hardly ever
  const lights = day ? [] : findLights(img, o.threshold).filter((l) => {
    let core = 0;
    for (let y = -1; y <= 1; y++) for (let x = -1; x <= 1; x++) {
      const i = (Math.min(h - 1, Math.max(0, (l.y | 0) + y)) * w + Math.min(w - 1, Math.max(0, (l.x | 0) + x))) * 3;
      core += Math.max(img.d[i], img.d[i + 1], img.d[i + 2]) / 9;
    }
    if (core < need && l.r > 2) return false;
    const R = l.r * 2.2 + 4, ring: number[] = [];
    for (let k = 0; k < 32; k++) {
      const x = (l.x + Math.cos((k * Math.PI) / 16) * R) | 0, y = (l.y + Math.sin((k * Math.PI) / 16) * R) | 0;
      if (x >= 0 && y >= 0 && x < w && y < h) ring.push(P[y * w + x]);
    }
    ring.sort((a, b) => a - b);
    return !ring.length || ring[Math.floor(ring.length * 0.7)] < 0.35 * Math.max(P[(l.y | 0) * w + (l.x | 0)], 0.6);
  });
  const at = (x: number, y: number) => {
    const xi = x | 0, yi = y | 0;
    return xi < 0 || yi < 0 || xi >= w || yi >= h ? -1 : P[yi * w + xi];
  };
  const WIDTHS = [6, 11, 20, 34].map((v) => v * scale);

  interface Probe { score: number; len: number; hits: number; n: number }
  const probe = (l: Light, th: number, sb: number, rMax: number): Probe => {
    const dx = Math.cos(th), dy = Math.sin(th);
    let score = 0, hits = 0, n = 0, miss = 0, len = 0;
    const step = Math.max(1.5, 2 * scale);
    for (let t = l.r * 1.5 + 3 * scale; t < rMax; t += step) {
      const x = l.x + dx * t, y = l.y + dy * t;
      const c = at(x, y);
      if (c < 0) break;
      const a = at(x - dy * sb, y + dx * sb), b = at(x + dy * sb, y - dx * sb);
      const side = Math.max(a, b);
      if (side < 0) break;
      if (c > 0.6 && t > l.r * 3 && lights.some((q) => q !== l && Math.hypot(q.x - x, q.y - y) < q.r * 3)) continue; // another lamp on the way is not evidence
      n++;
      const e = c - side;
      if (e > 0.0022 + 0.13 * side) {
        hits++;
        miss = 0;
        score += Math.min(e, 0.3) ** 0.5;
        len = t;
      } else if (++miss > 7) break;
    }
    return { score, len, hits, n };
  };

  const rays: Ray[] = [];
  const evalAt = (l: Light, th: number): (Probe & { sb: number }) | null => {
    let best: (Probe & { sb: number }) | null = null;
    for (const sb of WIDTHS) {
      const p = probe(l, th, sb, long * 0.75);
      if (!best || p.score > best.score * 1.22) best = { ...p, sb };
    }
    return best;
  };
  const halos = lights.slice(0, 24).map((l) => haloOf(img, l));
  /** Colour and fall-off of the light along a ray, measured as excess over both sides. */
  const measure = (l: Light, th: number, sb: number, len: number) => {
    const dx = Math.cos(th), dy = Math.sin(th), t0 = l.r * 1.5 + 2 * scale;
    const px = (x: number, y: number) => {
      const xi = x | 0, yi = y | 0;
      return xi < 0 || yi < 0 || xi >= w || yi >= h ? -1 : (yi * w + xi) * 3;
    };
    const s: { t: number; e: number[]; y: number }[] = [];
    for (let k = 0; k < 90; k++) {
      const t = t0 + ((len - t0) * k) / 90, x = l.x + dx * t, y = l.y + dy * t;
      const c = px(x, y), a = px(x - dy * sb, y + dx * sb), b = px(x + dy * sb, y - dx * sb);
      if (c < 0 || a < 0 || b < 0) continue;
      const e = [0, 1, 2].map((q) => Math.min(1, img.d[c + q]) - 0.5 * (img.d[a + q] + img.d[b + q]));
      if (Math.max(img.d[c], img.d[c + 1], img.d[c + 2]) < 0.95) s.push({ t, e, y: e[0] + e[1] + e[2] });
    }
    const mid = (v: number[]) => v.sort((p, q) => p - q)[v.length >> 1] ?? 0;
    const third = Math.ceil(s.length / 3);
    const near = mid(s.slice(0, third).map((v) => v.y)), far = mid(s.slice(-third).map((v) => v.y));
    // Colour: median of per-sample ratios, so a yellow window under the ray does not tint the estimate
    const col = [0, 1, 2].map((q) => Math.max(0, mid(s.filter((v) => v.y > near * 0.15 && v.y > 0.002).map((v) => v.e[q] / v.y))));
    const mx = Math.max(...col);
    // Along a real ray the light only fades. A row of white stars or windows goes up and down instead.
    const bins = Array.from({ length: 8 }, (_, k) => mid(s.slice(Math.floor((k * s.length) / 8), Math.floor(((k + 1) * s.length) / 8)).map((v) => v.y)));
    const rise = bins.reduce((a, v, k) => a + (k ? Math.max(0, v - bins[k - 1]) : 0), 0);
    return { near, far, rise, color: (mx > 0 ? col.map((v) => Math.max(0.04, v / mx)) : [1, 1, 1]) as [number, number, number] };
  };
  /** Exact angle: median position of the ridge across the ray (windows and other lamps on the way are outliers). */
  const centre = (l: Light, th0: number, sb: number, len: number) => {
    let th = th0;
    for (const reach of [Math.min(sb, 12 * scale), 5 * scale]) {
      const dx = Math.cos(th), dy = Math.sin(th), off: number[] = [];
      for (let t = l.r * 2 + 8 * scale; t < Math.min(len, long * 0.36); t += 3 * scale) {
        let best = -1, at0 = 0;
        for (let s = -reach; s <= reach; s += scale) {
          const v = at(l.x + dx * t - dy * s, l.y + dy * t + dx * s);
          if (v > best) { best = v; at0 = s; }
        }
        if (best > 0 && best < 0.6 && Math.abs(at0) < reach - scale * 0.5) off.push(at0 / t);
      }
      if (off.length >= 6) th += off.sort((p, q) => p - q)[off.length >> 1];
    }
    return th;
  };
  const push = (l: Light, th: number, p: Probe & { sb: number }, sure = false) => {
    // A ray that runs into another lamp ends there: beyond it (and next to it) the light belongs to that lamp's own ray.
    for (const q of lights) {
      if (q === l) continue;
      const t = (q.x - l.x) * Math.cos(th) + (q.y - l.y) * Math.sin(th), s = Math.abs((q.y - l.y) * Math.cos(th) - (q.x - l.x) * Math.sin(th));
      if (t > 0 && s < p.sb * 1.6 + q.r) p = { ...p, len: Math.min(p.len, q.flux > l.flux ? t * 0.5 : Math.max(t - q.r, l.r * 2)) };
    }
    const m = measure(l, th, p.sb, p.len);
    if (!sure) {
      if (m.near > 1.1 || (m.near > 0.5 && m.rise > m.near * 0.1)) return; // almost white, or bright and uneven: a lit facade, a lamp post
      if (m.near <= 0.002 || m.far > m.near * 0.8 || m.rise > m.near * 0.6) return; // constant along its length: a wall edge or a gap, not a flare
      const q = halos[lights.indexOf(l)]?.profile;
      if (q) {
        // A flare has the colour of its lamp
        const top = Math.max(q[0], q[1], q[2], 1e-6);
        if (top > 0.01 && Math.max(...m.color.map((v, i) => Math.abs(v - q[i] / top))) > 0.42) return;
      }
    }
    // Glow and rays are the same light: the glow is measured over a whole ring, so its colour is far more reliable.
    const hp = halos[lights.indexOf(l)]?.profile, ht = hp ? Math.max(hp[0], hp[1], hp[2]) : 0;
    if (ht > 0.015) m.color = [0, 1, 2].map((i) => 0.8 * Math.max(0.04, hp![i] / ht) + 0.2 * m.color[i]) as [number, number, number];
    rays.push({ color: m.color, x: l.x, y: l.y, dx: Math.cos(th), dy: Math.sin(th), r: l.r, len: p.len * 1.2 + 6 * scale, sb: p.sb, score: p.score });
  };

  const DEG = Math.PI / 180;
  if (o.angle !== null) {
    for (const l of lights) for (const half of [0, 180]) {
      let best = evalAt(l, (o.angle + half) * DEG)!, th = (o.angle + half) * DEG;
      for (let d = -3; d <= 3; d += 0.5) {
        const p = evalAt(l, (o.angle + half + d) * DEG)!;
        if (p.score > best.score) { best = p; th = (o.angle + half + d) * DEG; }
      }
      push(l, th, best.hits > 2 ? best : { ...best, len: long * 0.3, sb: WIDTHS[1] }, true);
    }
  } else {
    const N = 180;
    for (const l of lights) {
      const near = l.r * 1.5 + 80 * scale;
      const prof = Array.from({ length: N }, (_, k) => {
        const a = probe(l, k * 2 * DEG, WIDTHS[1], near), b = probe(l, k * 2 * DEG, WIDTHS[2], near);
        const p = a.score > b.score ? a : b;
        return p.n > 3 && p.hits / p.n > 0.5 ? p.score : 0;
      });
      const cand = prof
        .map((s, k) => ({ s, k }))
        .filter(({ s, k }) => s > 0 && [-3, -2, -1, 1, 2, 3].every((d) => prof[(k + d + N) % N] <= s))
        .sort((a, b) => b.s - a.s)
        .slice(0, 16);
      const own: { th: number; p: Probe & { sb: number } }[] = [];
      for (const { k } of cand) {
        let th = k * 2 * DEG, best = evalAt(l, th)!;
        for (const st of [0.5, 0.15]) {
          const c0 = th;
          for (let d = -4; d <= 4; d++) {
            const t = c0 + d * st * DEG, p = evalAt(l, t)!;
            if (p.score > best.score) { best = p; th = t; }
          }
        }
        th = centre(l, th, best.sb, best.len);
        if (best.len - l.r * 1.5 < Math.max(l.r * 2, long * 0.018) || best.hits / best.n < 0.55) continue;
        if (own.some((q) => Math.abs(Math.atan2(Math.sin(q.th - th), Math.cos(q.th - th))) < 4 * DEG)) continue;
        own.push({ th, p: best });
      }
      own.forEach((q) => push(l, q.th, q.p));
    }
    // A smear on the lens draws parallel streaks through every lamp: apply the dominant direction to all of them.
    const hist = new Float32Array(90);
    let sum = 0;
    for (const r of rays) {
      const a = ((Math.atan2(r.dy, r.dx) / DEG + 360) % 180) / 2;
      hist[Math.floor(a) % 90] += r.score;
      sum += r.score;
    }
    let top = 0, val = 0;
    for (let k = 0; k < 90; k++) {
      const s = hist[k] + hist[(k + 1) % 90] + hist[(k + 89) % 90];
      if (s > val) { val = s; top = k; }
    }
    if (rays.length >= 3 && val > sum * 0.4)
      for (const l of lights) for (const half of [0, 180]) {
        const th0 = top * 2 + 1 + half;
        if (rays.some((r) => r.x === l.x && r.y === l.y && Math.abs(Math.atan2(Math.sin(Math.atan2(r.dy, r.dx) - th0 * DEG), Math.cos(Math.atan2(r.dy, r.dx) - th0 * DEG))) < 6 * DEG)) continue;
        let best = evalAt(l, th0 * DEG)!, th = th0 * DEG;
        for (let d = -3; d <= 3; d += 0.5) {
          const p = evalAt(l, (th0 + d) * DEG)!;
          if (p.score > best.score) { best = p; th = (th0 + d) * DEG; }
        }
        if (best.hits > 4) push(l, th, best);
      }
    // Parallel streaks share one exact angle: average it over all lamps and use it where it fits about as well.
    if (rays.length >= 3 && val > sum * 0.4) {
      const mod = (r: Ray) => ((Math.atan2(r.dy, r.dx) / DEG + 540 - (top * 2 + 1) + 90) % 180) - 90;
      const near = rays.filter((r) => Math.abs(mod(r)) < 3.2);
      const sorted = near.map((r) => ({ a: mod(r), s: r.score })).sort((p, q) => p.a - q.a);
      let acc = 0;
      const half = sorted.reduce((p, q) => p + q.s, 0) / 2;
      const dom = sorted.find((q) => (acc += q.s) >= half)?.a ?? 0;
      for (const r of near) {
        const l = lights.find((q) => q.x === r.x && q.y === r.y)!;
        const th = Math.atan2(r.dy, r.dx) + (dom - mod(r)) * DEG, p = evalAt(l, th)!;
        if (p.score > r.score * 0.72) Object.assign(r, { dx: Math.cos(th), dy: Math.sin(th) });
      }
    }
  }
  if (o.angle === null) {
    // A lens smears a lamp to both sides, or lamps all in one direction. A single one-sided ray is a lit panel, a strut or a real beam
    const lone = rays.filter((r) => {
      const own = rays.filter((q) => q.x === r.x && q.y === r.y), along = (q: Ray) => q.dx * r.dx + q.dy * r.dy;
      return own.length < 4 && !own.some((q) => along(q) < -0.97) && rays.filter((q) => !own.includes(q) && Math.abs(along(q)) > 0.997).length < 2;
    });
    for (const r of lone) rays.splice(rays.indexOf(r), 1);
  }
  rays.sort((a, b) => b.score - a.score);

  return { lights, rays: rays.slice(0, 220), halos: halos.filter((x): x is Halo => !!x) };
}

/** Radial glow of a lamp: a low percentile over the angle, so rays, objects and other lamps do not count as glow. */
function haloOf(img: Lin, l: Light): Halo | null {
  const { w, h, d } = img;
  const radius = Math.max(w, h) * 0.38;
  const prof = new Float32Array(HALO_BINS * 3);
  const valid: boolean[] = [];
  for (let b = 0; b < HALO_BINS; b++) {
    const rho = (b / (HALO_BINS - 1)) ** 2 * radius; // dense near the lamp
    const s: { y: number; i: number }[] = [];
    for (let k = 0; k < 40; k++) {
      const th = (k / 40) * Math.PI * 2 + b * 0.37;
      const x = (l.x + Math.cos(th) * rho) | 0, y = (l.y + Math.sin(th) * rho) | 0;
      if (x < 0 || y < 0 || x >= w || y >= h) continue;
      const i = (y * w + x) * 3;
      s.push({ y: d[i] + d[i + 1] + d[i + 2], i });
    }
    valid[b] = s.length >= 10;
    if (!valid[b]) continue;
    s.sort((p, q) => p.y - q.y);
    const from = Math.floor(s.length * 0.06), to = Math.max(from + 1, Math.floor(s.length * 0.3));
    for (let c = 0; c < 3; c++) {
      let a = 0;
      for (let k = from; k < to; k++) a += d[s[k].i + c];
      prof[b * 3 + c] = a / (to - from);
    }
  }
  const inner = Math.min(HALO_BINS - 2, Math.ceil(Math.sqrt((l.r * 1.2 + 1.5) / radius) * (HALO_BINS - 1)));
  // Glow fades fast and then meets the background. In a bright scene that plateau IS the background (sky, wall) and must
  // stay; in a dark one the slow tail is veiling glare, so the floor may go down to the darkest ring.
  const Y = (b: number) => 0.2126 * prof[b * 3] + 0.7152 * prof[b * 3 + 1] + 0.0722 * prof[b * 3 + 2];
  let plateau = -1;
  for (let b = inner + 1; b + 5 < HALO_BINS && valid[b + 5]; b++) if (Y(b) - Y(b + 5) < 0.12 * Y(b)) { plateau = b; break; }
  const bright = plateau < 0 ? 0 : Math.min(1, Math.max(0, (Y(plateau) - 0.018) / 0.03));
  let peak = 0, ambient = 0;
  for (let c = 0; c < 3; c++) {
    let floor = Infinity;
    for (let b = inner; b < HALO_BINS; b++) if (valid[b]) floor = Math.min(floor, prof[b * 3 + c]);
    if (!Number.isFinite(floor)) return null;
    if (plateau >= 0) floor += (Math.max(floor, prof[plateau * 3 + c]) - floor) * bright;
    const outer = Array.from({ length: HALO_BINS }, (_, b) => b).filter((b) => valid[b] && b > HALO_BINS * 0.55).map((b) => prof[b * 3 + c]).sort((p, q) => p - q);
    ambient += Math.max(floor, outer[outer.length >> 1] ?? floor) * [0.2126, 0.7152, 0.0722][c];
    let prev = Infinity;
    for (let b = 0; b < HALO_BINS; b++) {
      const src = Math.max(b, inner);
      const v = valid[src] ? Math.max(0, prof[src * 3 + c] - floor) : 0;
      prev = Math.min(prev, v); // glow only fades with distance
      prof[b * 3 + c] = prev;
      peak = Math.max(peak, prev);
    }
  }
  return peak < 0.003 ? null : { x: l.x, y: l.y, radius, profile: prof, ambient };
}
