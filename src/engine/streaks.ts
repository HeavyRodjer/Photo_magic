import { analyseFlare, findLights, steepness, type Lin } from './analysis';
import { rest } from './pace';
import type { EraseOp } from './params';

// Broad streaks: a smeared phone lens draws wide soft bands, often of several colours, and many of them start outside the
// frame or at a lamp that is not even bright. Walls, curbs and clothes are bright bands too, so
// the one-touch cleaning takes only bands that behave like lens light: they come from a lamp or the frame edge, fade, have
// soft edges and share one direction. Anything else waits for the user's finger, and is measured from there.

type Line = Extract<EraseOp, { kind: 'line' }>;
interface Band { x: number; y: number; th: number; sb: number; s: number }
interface Found extends Band { x0: number; y0: number; len: number; rough?: number; bulb?: boolean; tiny?: boolean }

const SIDE = 320; // long side of the search image
const WIDTHS = [4, 6, 9, 13, 19]; // distance from the axis to the background beside the band, search pixels
const DEG = Math.PI / 180;

/** The bands that share one direction, when most of the total length does; otherwise none. */
function main<T extends { th: number; len: number }>(all: T[]): T[] {
  let best: T[] = [], top = 0, sum = 0;
  for (const f of all) {
    const near = all.filter((q) => Math.abs(Math.cos(q.th - f.th)) > 0.85), len = near.reduce((s, q) => s + q.len, 0);
    sum += f.len;
    if (len > top) { top = len; best = near; }
  }
  return top > sum * 0.65 ? best : [];
}

/** The photo a little smaller and brighter, for another independent look. */
function variant(img: Lin, people: Uint8Array | null, s: number, gain: number): [Lin, Uint8Array | null] {
  const w = Math.round(img.w * s), h = Math.round(img.h * s), d = new Float32Array(w * h * 3), p = people && new Uint8Array(w * h), kx = img.w / w, ky = img.h / h;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const fx = Math.max(0, (x + 0.5) * kx - 0.5), fy = Math.max(0, (y + 0.5) * ky - 0.5), X = Math.min(img.w - 2, fx | 0), Y = Math.min(img.h - 2, fy | 0), a = fx - X, b = fy - Y, i = Y * img.w + X;
    for (let c = 0; c < 3; c++) {
      const u = i * 3 + c, v = u + img.w * 3;
      d[(y * w + x) * 3 + c] = Math.min(1, gain * ((img.d[u] * (1 - a) + img.d[u + 3] * a) * (1 - b) + (img.d[v] * (1 - a) + img.d[v + 3] * a) * b));
    }
    if (p) p[y * w + x] = people[i];
  }
  return [{ w, h, d }, p];
}

/** Turns and shifts a found line until the streak's cross profile (the median along the line, so the scene hardly counts) is at
 *  its sharpest: a line a few degrees off erases beside the streak and leaves its edges behind. */
function align(img: Lin, op: Line): Line {
  const D = Math.max(img.w, img.h), ax = op.a[0] * img.w, ay = op.a[1] * img.h, bx = op.b[0] * img.w, by = op.b[1] * img.h;
  const len = Math.hypot(bx - ax, by - ay), th0 = Math.atan2(by - ay, bx - ax), cx = (ax + bx) / 2, cy = (ay + by) / 2;
  const step = Math.max(1, D / 800), lanes = Math.ceil((op.w * D * 0.7) / step), rows = 64, v = new Float32Array(rows);
  const sharp = (th: number, o: number) => {
    const dx = Math.cos(th), dy = Math.sin(th);
    let e = 0;
    for (let c = 0; c < 3; c++) for (let j = -lanes, last = NaN; j <= lanes; j++) {
      let n = 0;
      for (let i = 0; i < rows; i++) {
        const t = ((i + 0.5) / rows - 0.5) * len, s = o + j * step, x = (cx + dx * t - dy * s) | 0, y = (cy + dy * t + dx * s) | 0;
        if (x >= 0 && y >= 0 && x < img.w && y < img.h) v[n++] = Math.sqrt(img.d[(y * img.w + x) * 3 + c]);
      }
      const m = n < rows / 3 ? NaN : v.subarray(0, n).sort()[n >> 1];
      if (!Number.isNaN(m - last)) e += (m - last) ** 2;
      last = m;
    }
    return e;
  };
  let th = th0, o = 0, top = sharp(th, o);
  for (const [turn, shift] of [[3, 6], [1.5, 3], [0.7, 1.5], [0.35, 0.8]]) for (let again = 0; again < 2; again++) {
    const t0 = th, o0 = o;
    for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) {
      const a = t0 + i * turn * DEG, b = o0 + j * shift * step, e = Math.abs(a - th0) > 7 * DEG || Math.abs(b) > op.w * D * 0.4 ? 0 : sharp(a, b);
      if (e > top * 1.01) { top = e; th = a; o = b; }
    }
  }
  const dx = Math.cos(th), dy = Math.sin(th), mx = cx - dy * o, my = cy + dx * o;
  return { ...op, a: [(mx - (dx * len) / 2) / img.w, (my - (dy * len) / 2) / img.h], b: [(mx + (dx * len) / 2) / img.w, (my + (dy * len) / 2) / img.h] };
}

/** Thin rests of a found streak where it goes on over something dark (a car window, a roof): too narrow for the search picture,
 *  they are looked for in the full one, only right behind the streak and only in its direction. */
export function findThreads(img: Lin, people: Uint8Array | null, known: Line[]): Line[] {
  const D = Math.max(img.w, img.h), out: Line[] = [], glow: Line[] = [], rows = 28, v = new Float32Array(rows);
  const at = (x: number, y: number) => {
    const i = (y | 0) * img.w + (x | 0);
    return x < 0 || y < 0 || x >= img.w || y >= img.h || (people && people[i] > 8) ? NaN : (img.d[i * 3] + img.d[i * 3 + 1] + img.d[i * 3 + 2]) / 3;
  };
  for (const op of known) for (const back of [false, true]) {
    const [p, q] = back ? [op.b, op.a] : [op.a, op.b], x1 = q[0] * img.w, y1 = q[1] * img.h, th0 = Math.atan2(y1 - p[1] * img.h, x1 - p[0] * img.w), half = op.w * D * 0.75;
    /** How clearly a thin bright line stands out from both its sides, all along */
    const score = (t: number, o: number, th: number, sb: number, len: number) => {
      const cx = x1 + Math.cos(th0) * t - Math.sin(th0) * o, cy = y1 + Math.sin(th0) * t + Math.cos(th0) * o, dx = Math.cos(th), dy = Math.sin(th);
      let n = 0;
      for (let i = 0; i < rows; i++) {
        const u = ((i + 0.5) / rows - 0.5) * len, x = cx + dx * u, y = cy + dy * u;
        const mean = (s: number) => (at(x - dy * (s - 1), y + dx * (s - 1)) + at(x - dy * s, y + dx * s) + at(x - dy * (s + 1), y + dx * (s + 1))) / 3;
        const side = Math.max(mean(sb), mean(-sb)), e = (mean(0) - side) / (side + 0.008);
        if (!Number.isNaN(e)) v[n++] = e;
      }
      return n < rows * 0.7 ? 0 : v.subarray(0, n).sort()[Math.floor(n * 0.2)];
    };
    const L = D * 0.06;
    const soft = (b: { t: number; o: number; th: number; sb: number }) => {
      const X = x1 + Math.cos(th0) * b.t - Math.sin(th0) * b.o, Y = y1 + Math.sin(th0) * b.t + Math.cos(th0) * b.o, dx = Math.cos(b.th), dy = Math.sin(b.th), more: number[][] = [[], []];
      for (let u = -L / 2; u < L / 2; u += 2) for (const k of [0, 1]) {
        const px = (s: number) => img.d[(Math.min(img.h - 1, Math.max(0, (Y + dy * u + dx * s) | 0)) * img.w + Math.min(img.w - 1, Math.max(0, (X + dx * u - dy * s) | 0))) * 3 + k * 2];
        more[k].push(px(0) - (px(b.sb) + px(-b.sb)) / 2);
      }
      const [red, blue] = more.map((l) => l.sort((p, q) => p - q)[l.length >> 1]);
      return red > 0 && red < blue * 1.1 && steepness(img, X - (dx * L) / 2, Y - (dy * L) / 2, dx, dy, L, b.sb) < 4;
    };
    for (let again = 0; again < 4; again++) {
      let best = { s: 0, t: 0, o: 0, th: 0, sb: 0 };
      for (let t = -L; t < D * 0.2; t += L / 3) for (let o = -half; o <= half; o += 2) for (let d = -4; d <= 4; d += 2) for (const sb of [5, 8, 12]) {
        const th = th0 + d * DEG, s = score(t, o, th, sb, L);
        if (s > best.s && ![...out, ...glow].some((r) => { const mx = x1 + Math.cos(th0) * t - Math.sin(th0) * o - ((r.a[0] + r.b[0]) / 2) * img.w, my = y1 + Math.sin(th0) * t + Math.cos(th0) * o - ((r.a[1] + r.b[1]) / 2) * img.h; return Math.abs(mx * Math.sin(th) - my * Math.cos(th)) < sb + (r.w * D) / 2 && Math.abs(mx * Math.cos(th) + my * Math.sin(th)) < L; })) best = { s, t, o, th, sb };
      }
      if (best.s < 0.04) break;
      // Stronger than that it is mostly the scene: when beams, curbs or wires run this way, nothing here is safe. Only cold soft light is still a streak
      if (best.s > 0.25 && !(best.s < 0.6 && soft(best))) break;
      let from = best.t, to = best.t;
      const goes = (t: number) => { const s = score(t, best.o + Math.tan(best.th - th0) * (t - best.t), best.th, best.sb, L); return s > best.s * 0.3 && s < 0.4; };
      while (from > -L * 2 && goes(from - L / 4)) from -= L / 4;
      while (to < D * 0.25 && goes(to + L / 4)) to += L / 4;
      const cx = x1 + Math.cos(th0) * best.t - Math.sin(th0) * best.o, cy = y1 + Math.sin(th0) * best.t + Math.cos(th0) * best.o, dx = Math.cos(best.th), dy = Math.sin(best.th), a = from - best.t - L / 2, b = to - best.t + L / 2;
      const line: Line = { kind: 'line', a: [(cx + dx * a) / img.w, (cy + dy * a) / img.h], b: [(cx + dx * b) / img.w, (cy + dy * b) / img.h], w: (best.sb * 2) / D, auto: true, thin: true };
      // The round glow of a lamp also stands out from both sides: it is as bright across as along
      let peak = 0, u = 0;
      for (let i = a; i <= b; i++) { const e = at(cx + dx * i, cy + dy * i); if (e > peak) { peak = e; u = i; } }
      const beside = (r: number, x: number, y: number) => (at(cx + dx * u + x * r, cy + dy * u + y * r) + at(cx + dx * u - x * r, cy + dy * u - y * r)) / 2, far = L * 0.25;
      (peak > 0.5 && beside(far, dx, dy) < beside(far, -dy, dx) * 1.5 ? glow : out).push(line);
    }
  }
  return out;
}

/** The one-touch search. Every test of a single look has a limit, and grain or a JPEG save is enough to tip a photo over it;
 *  so the photo is looked at ten times, slightly resized and brightened, and only what most looks agree on is a streak. */
export async function findStreaks(img: Lin, people: Uint8Array | null, known: Line[] = [], signal?: AbortSignal): Promise<Line[]> {
  if (Math.min(img.w, img.h) < 8) return [];
  const looks = [1, 0.8, 0.94, 0.72, 0.88].flatMap((s) => [[s, 1], [s, 1.1]]), found: Line[][] = [], half = looks.length * (known.length ? 0.7 : 0.5); // short pieces beside sure streaks need more of them
  for (const [i, [s, gain]] of looks.entries()) {
    const [v, p] = variant(img, people, s, gain), l = new StreakFinder(v).auto(v, p, known);
    if (l.length) found.push(l);
    if (found.length + looks.length - 1 - i < half) return [];
    await rest(); // the screen keeps moving
    if (signal?.aborted) return [];
  }
  const W = img.w / Math.max(img.w, img.h), H = img.h / Math.max(img.w, img.h);
  const all = found.flatMap((l, look) => l.map((op) => {
    const x = op.a[0] * W, y = op.a[1] * H, dx = op.b[0] * W - x, dy = op.b[1] * H - y, len = Math.hypot(dx, dy) || 1e-6;
    return { op, look, x, y, dx: dx / len, dy: dy / len, len };
  }));
  type F = (typeof all)[number];
  /** The same streak: one direction, one axis, and most of the shorter one lies along the other */
  const same = (p: F, q: F) => {
    if (Math.abs(p.dx * q.dx + p.dy * q.dy) < 0.985) return false;
    const mx = q.x + q.dx * q.len * 0.5 - p.x, my = q.y + q.dy * q.len * 0.5 - p.y, t = mx * p.dx + my * p.dy;
    return Math.abs(my * p.dx - mx * p.dy) < Math.max(p.op.w, q.op.w) * 0.4 && Math.min(p.len, t + q.len / 2) - Math.max(0, t - q.len / 2) > Math.min(p.len, q.len) * 0.5;
  };
  const out: Line[] = [];
  let left = all;
  while (left.length) {
    const groups = left.map((p) => left.filter((q) => same(p, q))), votes = groups.map((g) => new Set(g.map((q) => q.look)).size);
    const n = Math.max(...votes);
    if (n < Math.max(3, known.length ? half : found.length * 0.4)) break;
    const g = groups.filter((_, i) => votes[i] === n).sort((p, q) => q.length - p.length)[0];
    // Of all versions the middle one by area: neither the shortest nor the one that ran on
    out.push(align(img, g.slice().sort((p, q) => p.len * p.op.w - q.len * q.op.w)[g.length >> 1].op));
    left = left.filter((q) => !g.includes(q));
    if (known.length && Math.hypot((out.at(-1)!.b[0] - out.at(-1)!.a[0]) * W, (out.at(-1)!.b[1] - out.at(-1)!.a[1]) * H) < out.at(-1)!.w) out.pop(); // too short to be measured: it would only blur
  }
  return out;
}

/** Weak wide streaks that come in over the top edge beside sure ones. Alone nobody could tell them from a tree trunk, but a smeared
 *  lens draws all its streaks as one fan: the direction at every place is known, and the light goes on over whatever is behind it. */
export function findWeak(img: Lin, people: Uint8Array | null, known: Line[]): Line[] {
  const { w: W, h: H } = img, D = Math.max(W, H), N = Math.round(D * 0.2), out: Line[] = [];
  const fan = known.map((o) => {
    let dx = (o.b[0] - o.a[0]) * W, dy = (o.b[1] - o.a[1]) * H;
    if (dy < 0) { dx = -dx; dy = -dy; }
    return { x: ((o.a[0] + o.b[0]) / 2) * W - (dx / dy) * ((o.a[1] + o.b[1]) / 2) * H, th: Math.atan2(dy, dx), len: Math.hypot(dx, dy) };
  }).filter((f) => Math.abs(Math.cos(f.th)) < 0.6);
  if (fan.length < 4) return out;
  const sum = (v: (f: (typeof fan)[number]) => number) => fan.reduce((s, f) => s + f.len * v(f), 0), all = sum(() => 1), mx = sum((f) => f.x) / all, mt = sum((f) => f.th) / all;
  const slope = sum((f) => (f.x - mx) * (f.th - mt)) / (sum((f) => (f.x - mx) ** 2) + 1e-6);
  const L = (x: number, y: number) => {
    const X = x | 0, Y = y | 0, i = (Y * W + X) * 3;
    return x < 0 || y < 0 || X >= W || Y >= H ? NaN : (img.d[i] + img.d[i + 1] + img.d[i + 2]) / 3;
  };
  const found: { x: number; th: number; sb: number; s: number; len: number }[] = [];
  for (let x = 0; x < W; x += 3) for (let d = -8; d <= 8; d += 2) for (const sb of [12, 18, 26]) {
    const th = mt + Math.max(-0.5, Math.min(0.5, slope * (x - mx))) + d * DEG, dx = Math.cos(th), dy = Math.sin(th), e: number[] = [];
    let man = 0;
    for (let t = 2; t < N; t += 4) {
      const mean = (o: number) => { let s = 0; for (let q = -4; q <= 4; q += 2) s += L(x + dx * t - dy * (o + q), dy * t + dx * (o + q)); return s / 5; };
      const l = mean(sb), r = mean(-sb), v = (mean(0) - Math.max(l, r)) / ((l + r) / 2 + 0.008);
      if (Number.isNaN(v)) continue;
      e.push(v);
      if (people && people[((dy * t) | 0) * W + ((x + dx * t) | 0)] > 64) man++;
    }
    if (e.length < N / 5 || man) continue;
    // Even the weaker places of every quarter of the way count
    const n = e.length >> 2, q = [0, 1, 2, 3].map((i) => e.slice(i * n, (i + 1) * n).sort((a, b) => a - b)[n >> 2]);
    if (Math.min(...q) > 0.2) found.push({ x, th, sb, s: 1 + Math.min(...q), len: N * 1.02 });
    else if (q[0] > 0.25 && q[1] > 0.1) found.push({ x, th, sb, s: Math.min(q[0], q[1] * 3), len: N * (q[2] > 0.1 ? 0.75 : 0.5) });
  }
  found.sort((a, b) => b.s - a.s);
  for (const f of found) {
    if (out.length >= 4) break;
    if (out.some((o) => Math.abs(o.a[0] * W - f.x) < f.sb * 2 + (o.w * D) / 2)) continue;
    out.push({ kind: 'line', a: [f.x / W, 0], b: [(f.x + Math.cos(f.th) * f.len) / W, (Math.sin(f.th) * f.len) / H], w: (f.sb * 1.9) / D, auto: true });
  }
  return out;
}

export class StreakFinder {
  private w: number;
  private h: number;
  private L: Float32Array;
  private light: Float32Array;
  /** Cold light only: lamps smear blue-white while a night scene is warm, so streaks stand out here and walls vanish */
  private cold: Float32Array;
  private v = new Float32Array(9);
  /** Direction of the streaks of this photo, once known */
  private lead: number | null = null;
  /** Looking beside streaks that are already sure */
  private beside = false;

  constructor(img: Lin) {
    const k = Math.max(1, Math.max(img.w, img.h) / SIDE), w = (this.w = Math.max(1, Math.floor(img.w / k))), h = (this.h = Math.max(1, Math.floor(img.h / k)));
    this.light = this.L = new Float32Array(w * h);
    this.cold = new Float32Array(w * h);
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x++) {
        let s = 0, n = 0, r = 0, b = 0;
        for (let yy = Math.floor(y * k); yy < (y + 1) * k && yy < img.h; yy++)
          for (let xx = Math.floor(x * k); xx < (x + 1) * k && xx < img.w; xx++) {
            const i = (yy * img.w + xx) * 3;
            s += (Math.min(1, img.d[i]) + Math.min(1, img.d[i + 1]) + Math.min(1, img.d[i + 2])) / 3;
            r += Math.min(1, img.d[i]);
            b += Math.min(1, img.d[i + 2]);
            n++;
          }
        this.L[y * w + x] = s / n;
        this.cold[y * w + x] = Math.max(0, b - 0.8 * r) / n;
      }
  }

  private at(x: number, y: number) {
    return x < 0 || y < 0 || x >= this.w || y >= this.h ? NaN : this.L[(y | 0) * this.w + (x | 0)];
  }
  /** Light of the band above the brighter side, and that side; NaN outside the frame. */
  private excess(x: number, y: number, dx: number, dy: number, sb: number): [number, number] {
    const o = sb * 0.35, c = (this.at(x, y) + this.at(x - dy * o, y + dx * o) + this.at(x + dy * o, y - dx * o)) / 3;
    const a = this.at(x - dy * sb, y + dx * sb), b = this.at(x + dy * sb, y - dx * sb);
    const side = Number.isNaN(a) ? b : Number.isNaN(b) ? a : Math.max(a, b);
    return [c - side, side];
  }
  /** How far even the weaker parts of the band stand out, relative to the brightness around. */
  private score(x: number, y: number, th: number, sb: number, reach = 4) {
    const dx = Math.cos(th), dy = Math.sin(th);
    let n = 0;
    for (let i = -reach; i <= reach; i++) {
      const [e, s] = this.excess(x + dx * i * 5, y + dy * i * 5, dx, dy, sb);
      if (!Number.isNaN(e)) this.v[n++] = e / (s + 0.02);
    }
    return n <= reach ? 0 : this.v.subarray(0, n).sort()[Math.floor(n * 0.25)];
  }
  private refine(b: Band): Band {
    for (const st of [2.5, 1.2, 0.6]) for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) {
      const th = b.th + i * st * DEG, x = b.x - Math.sin(b.th) * j * st, y = b.y + Math.cos(b.th) * j * st, s = this.score(x, y, th, b.sb);
      if (s > b.s) b = { ...b, x, y, th, s };
    }
    return b;
  }
  /** At the border a slanted band leaves the frame before it can be wrong: prefer the angle with most light along its whole length. */
  private border(b: Band): Band {
    const sum = (x: number, y: number, th: number): [number, number] => {
      let s = 0, n = 0;
      for (let i = -8; i <= 8; i++) {
        const [e] = this.excess(x + Math.cos(th) * i * 5, y + Math.sin(th) * i * 5, Math.cos(th), Math.sin(th), b.sb);
        if (!Number.isNaN(e)) { s += Math.min(e, 0.25); n++; }
      }
      return [s, n];
    };
    const [s0, n0] = sum(b.x, b.y, b.th);
    let top = s0 * 1.15;
    if (n0 > 12) return b;
    for (let d = -24; d <= 24; d += 3) for (let o = -8; o <= 8; o += 2) {
      const th = b.th + d * DEG, x = b.x - Math.sin(b.th) * o, y = b.y + Math.cos(b.th) * o, [s] = sum(x, y, th);
      if (s > top) { top = s; b = { ...b, x, y, th, s: this.score(x, y, th, b.sb) }; }
    }
    return b;
  }
  /** Same for a beam that has to pass through its lamp: only the angle is free. */
  private aim(b: Band, l: { x: number; y: number }): Band {
    const R = Math.hypot(b.x - l.x, b.y - l.y), all = (th: number) => [0, 14].reduce((s, o) => s + this.score(l.x + Math.cos(th) * (R + o), l.y + Math.sin(th) * (R + o), th, b.sb), 0);
    let top = all(b.th);
    for (const st of [3, 1]) for (const i of [-1, 1]) {
      const th = b.th + i * st * DEG, s = all(th);
      if (s > top) { top = s; b = { ...b, th, x: l.x + Math.cos(th) * R, y: l.y + Math.sin(th) * R }; }
    }
    return b;
  }
  /** Follows the band both ways until it is no longer brighter than its sides. */
  private extend(b: Band, weak: number, stop = 0.2): Found {
    const dx = Math.cos(b.th), dy = Math.sin(b.th);
    // Where the band is a small part of its light under the finger, it is something else
    const near = [-8, -4, 0, 4, 8].map((t) => this.excess(b.x + dx * t, b.y + dy * t, dx, dy, b.sb)[0]).filter((e) => !Number.isNaN(e)).sort((p, q) => p - q);
    const ref = Math.max(0, near[near.length >> 1] ?? 0);
    const walk = (sg: number) => {
      let last = 0, miss = 0, faint = ref;
      for (let t = 0; ; t += 2) {
        const [e, s] = this.excess(b.x + dx * t * sg, b.y + dy * t * sg, dx, dy, b.sb);
        if (Number.isNaN(e)) return last + (miss < 4 ? b.sb : 0); // runs out of the frame
        faint = Math.min(faint, Math.max(e, ref * 0.1));
        // Light that has already faded does not flare up again: that is the next object
        if (e > Math.max(0.0015 + s * weak, ref * stop) && !(faint < ref * 0.5 && e > faint * 3)) { last = t; miss = 0; } else if (++miss > 7) return last;
      }
    };
    const p = walk(-1), q = walk(1);
    return { ...b, x0: b.x - dx * p, y0: b.y - dy * p, len: p + q };
  }
  private found(o: Line): Found {
    const x0 = o.a[0] * this.w, y0 = o.a[1] * this.h, dx = o.b[0] * this.w - x0, dy = o.b[1] * this.h - y0;
    return { x0, y0, x: x0 + dx / 2, y: y0 + dy / 2, th: Math.atan2(dy, dx), len: Math.hypot(dx, dy), sb: (o.w * Math.max(this.w, this.h)) / 1.9, s: 1 };
  }
  private line(f: Found): Line {
    const n = (x: number, y: number): [number, number] => [x / this.w, y / this.h];
    return { kind: 'line', a: n(f.x0, f.y0), b: n(f.x0 + Math.cos(f.th) * f.len, f.y0 + Math.sin(f.th) * f.len), w: (f.sb * 2 * 0.95) / Math.max(this.w, this.h) };
  }

  /** The streak under a finger (0..1 coordinates), or null when nothing there looks like one. */
  near(x: number, y: number): Line | null {
    const X = x * this.w, Y = y * this.h;
    let best: Band | null = null, top = 0;
    for (let a = 0; a < 180; a += 3)
      for (const sb of WIDTHS)
        for (let o = -8; o <= 8; o += 2) {
          const th = a * DEG, bx = X - Math.sin(th) * o, by = Y + Math.cos(th) * o, s = this.score(bx, by, th, sb), v = s * (1 - Math.abs(o) * 0.04) * (1 - sb * 0.015);
          if (v > top) { top = v; best = { x: bx, y: by, th, sb, s }; }
        }
    if (!best || best.s < 0.06) return null;
    const f = this.extend(this.refine(best), 0.03);
    return f.len < 12 ? null : this.line(f);
  }

  /** Broad cold streaks that start at a lamp or come in from outside the frame, for the one-touch cleaning. */
  auto(img: Lin, people: Uint8Array | null, known: Line[] = []): Line[] {
    const { w, h } = this, all: Band[] = [], out: Found[] = [];
    this.beside = known.length > 0;
    const tone = Float32Array.from(this.light).sort();
    // Blue twilight or blue stage light all over: there everything is cold, and this search says nothing
    if (Float32Array.from(this.cold).sort()[Math.floor(w * h * 0.75)] > 0.04) return [];
    // An edited photo may end below pure white: its lamps are measured from its own brightest point
    const whites = new Uint32Array(256);
    for (let i = 0; i < img.d.length; i += 3) whites[Math.min(255, (Math.min(img.d[i], img.d[i + 1], img.d[i + 2]) * 255) | 0)]++;
    let top = 255;
    for (let n = 0; top > 0 && (n += whites[top]) < img.w * img.h * 5e-5; ) top--;
    let flat = 0; // clipped lamps make a plateau at the top; a bright splash of water does not
    for (let v = Math.floor(top * 0.93); v < 256; v++) flat += whites[v];
    // Daylight, a lit room, or a dark scene where nothing is as bright as a lamp
    if (!known.length && (tone[(w * h) >> 1] > 0.12 || tone[Math.floor(w * h * 0.75)] > 0.19 || tone[Math.floor(w * h * 0.1)] > 0.034 || (top < 247 && (top < 200 || flat < img.w * img.h * 4e-4)))) return [];
    if (top < 247) img = { ...img, d: img.d.map((v) => (v * 252) / top) };
    const k = Math.max(img.w, img.h) / Math.max(w, h);
    const strict = analyseFlare(img, { threshold: 85, angle: null }).lights;
    // A lantern with frames and glow of its own fails the strict test, but it is still a white core in the dark
    // (a brighter photo melts it together with its frame: then only a higher threshold sees the lamp itself)
    const big: typeof strict = [];
    for (const level of [92, 97, 99]) for (const l of findLights(img, level, 60)) {
      if (l.r < 4 || [...strict, ...big].some((q) => Math.hypot(q.x - l.x, q.y - l.y) < q.r + l.r)) continue;
      const ring = Array.from({ length: 24 }, (_, i) => this.at((l.x + Math.cos(i * 0.262) * l.r * 5) / k, (l.y + Math.sin(i * 0.262) * l.r * 5) / k)).filter((v) => !Number.isNaN(v)).sort((p, q) => p - q);
      if (ring[ring.length >> 1] < 0.26) big.push(l);
    }
    const widths = WIDTHS.slice(0, 4); // the widest bands are walls and glow, not streaks
    const lamps = (strict.length ? [...strict, ...big] : []).map((l) => ({ x: l.x / k, y: l.y / k, r: l.r / k }));
    if (!lamps.length && !known.length) return []; // no lamp in the dark, no streaks
    this.L = this.cold;
    for (let a = 0; a < 180; a += 4) {
      const th = a * DEG, dx = Math.cos(th), dy = Math.sin(th);
      for (let y = 1; y < h; y += 3) for (let x = 1; x < w; x += 3) for (const sb of widths) {
        const [e, s0] = this.excess(x, y, dx, dy, sb);
        if (!(e > 0.006 && e > s0 * 0.3)) continue;
        const s = this.score(x, y, th, sb);
        if (s > 0.25) all.push({ x, y, th, sb, s });
      }
    }
    all.sort((p, q) => q.s - p.s);
    const tried: Found[] = [];
    const covered = (list: Found[], b: Band) => list.some((f) => {
      const qx = b.x - f.x0, qy = b.y - f.y0, u = qx * Math.cos(f.th) + qy * Math.sin(f.th), v = Math.abs(-qx * Math.sin(f.th) + qy * Math.cos(f.th));
      return u > -8 && u < f.len + 8 && v < f.sb + b.sb * 0.5;
    });
    const test = (b: Band, from: '' | 'edge' | 'lamp' | 'kin' | 'next' | 'beam' = '', l?: { x: number; y: number; r: number }, cool = false) => {
      const plain = l ? this.aim(b, l) : this.refine(b), turned = l ? plain : this.border(plain);
      // A short piece is safer than one that runs on into the scene; the longer one is tried when the short one proves nothing
      for (const stop of from === 'lamp' || !from ? [0.3] : [0.3, 0.2]) for (const v of turned === plain ? [plain] : [turned, plain]) {
        let f = this.extend(v, 0.1, stop);
        if (l) { // a beam starts at its lamp, not behind it
          const dx = Math.cos(f.th), dy = Math.sin(f.th), t = (l.x - f.x0) * dx + (l.y - f.y0) * dy + l.r;
          f = { ...f, x0: f.x0 + dx * t, y0: f.y0 + dy * t, len: f.len - t };
        }
        const r = this.refuse(f, img, k, lamps, people, from, cool);
        if (from === 'edge' || !r) tried.push(f);
        if (!r) return void out.push(f);
      }
    };
    out.push(...known.map((o) => this.found(o)));
    // Streaks that come in from outside the frame are the surest ones
    if (!known.length) for (const b of all) {
      if (out.length >= 12 || tried.length > 60) break;
      if (!covered(tried, b)) test(b, 'edge');
    }
    // Then around every lamp: a wide beam next to its lamp is easier to see from the lamp
    if (!known.length) for (const l of [...lamps].sort((p, q) => q.r - p.r).slice(0, 14)) {
      const ring: Band[] = [];
      for (let a = 0; a < 360; a += 4) for (const sb of widths) {
        const th = a * DEG, R = l.r * 1.3 + 26, x = l.x + Math.cos(th) * R, y = l.y + Math.sin(th) * R, s = this.score(x, y, th, sb);
        if (s > 0.25) ring.push({ x, y, th, sb, s });
      }
      ring.sort((p, q) => q.s * (1 - q.sb * 0.02) - p.s * (1 - p.sb * 0.02));
      const done: number[] = [];
      for (const b of ring) {
        if (done.length >= 5) break;
        if (done.some((d) => Math.cos(d - b.th) > 0.86) || covered(out, b)) continue;
        done.push(b.th);
        test(b, 'lamp', l);
      }
    }
    tried.splice(0, tried.length, ...out);
    let looked = 0;
    if (!known.length) for (const b of all) {
      if (out.length >= 14 || looked > 60) break;
      if (covered(tried, b)) continue;
      looked++;
      test(b);
      tried.push({ ...b, x0: b.x - Math.cos(b.th) * 12, y0: b.y - Math.sin(b.th) * 12, len: 24 });
    }
    this.L = this.light;
    // One smear on the lens draws all its streaks in about the same direction; spotlights and lit walls point everywhere
    let real = 0, single = 0;
    if (!known.length) for (const f of out) {
      const dx = Math.cos(f.th), dy = Math.sin(f.th), ends = [[f.x0, f.y0, -1], [f.x0 + dx * f.len, f.y0 + dy * f.len, 1]];
      if (ends.some(([x, y]) => x < 4 || y < 4 || x > w - 4 || y > h - 4)) { real++; continue; }
      // A tiny light does not draw a broad band: that is a wet road or a lit lawn next to it
      f.tiny = !lamps.some((q) => { const t = (q.x - f.x0) * dx + (q.y - f.y0) * dy; return q.r > 1.8 && Math.abs((q.y - f.y0) * dx - (q.x - f.x0) * dy) < f.sb * 0.6 + q.r && t > -40 && t < f.len + 40; });
      if (f.tiny) continue;
      // A lens smears a lamp to both sides, a spotlight or a wall lamp shines to one
      const [, l, back] = ends.flatMap(([x, y, sg]) => lamps.map((q) => [Math.hypot(q.x - x, q.y - y) - q.r, q, sg] as const)).sort((p, q) => p[0] - q[0])[0];
      let other = 0;
      for (const plane of [this.cold, this.light]) {
        this.L = plane;
        for (let d = -8; d <= 8; d += 2) for (const sb of widths) {
          const th = f.th + d * DEG, R = (l.r * 1.3 + 24) * back;
          other = Math.max(other, this.score(l.x + Math.cos(th) * R, l.y + Math.sin(th) * R, th, sb));
        }
      }
      if (other > 0.15) real++; else single++;
    }
    this.L = this.light;
    // Lens light is smooth, and it comes from a lamp or is strong; when nothing found is, these are lit columns, walls or folds
    const soft = real > 1 ? 0.25 : 0.2;
    const same = known.length ? out.slice() : single >= Math.max(1, real) || !out.some((f) => !f.tiny && f.rough! < soft && (f.bulb || f.s > 1.5)) ? [] : main(out.filter((f) => !f.tiny));
    out.splice(0, out.length, ...same);
    if (!out.length) return [];
    const lead = (this.lead = out.reduce((p, q) => (q.len > p.len ? q : p)).th);
    // Now that the direction is known, streaks that come in from the left and right are safe too
    this.L = this.cold;
    let side = 0;
    for (const b of all) {
      if (side >= 12 || out.length >= 18) break;
      if (b.s < 1.5 || Math.abs(Math.cos(b.th - lead)) < 0.985 || covered(out, b)) continue;
      side++;
      test(b, 'edge');
    }
    // One lens smears every light the same way: next to a sure streak weaker and warmer ones count too
    this.L = this.light;
    for (const f of out.slice()) {
      const near: Band[] = [], nx = -Math.sin(f.th), ny = Math.cos(f.th), mid = Math.min(f.len / 2, 40);
      for (const t of [mid, f.len - mid]) for (let o = -48; o <= 48; o += 2) for (let d = -8; d <= 8; d += 2) for (const sb of widths) {
        const b = { x: f.x0 + Math.cos(f.th) * t + nx * o, y: f.y0 + Math.sin(f.th) * t + ny * o, th: f.th + d * DEG, sb, s: 0 };
        b.s = this.score(b.x, b.y, b.th, sb);
        if (b.s > 0.35) near.push(b);
      }
      near.sort((p, q) => q.s - p.s);
      let n = 0;
      for (const b of near) {
        if (n >= 6 || out.length >= 16) break;
        if (out.some((q) => q !== f && covered([q], b)) || Math.abs((b.x - f.x0) * nx + (b.y - f.y0) * ny) < f.sb * 0.7) continue;
        n++;
        test(b, 'kin');
      }
    }
    // ... and every other lamp has its own, however weak, always to both sides
    for (const l of lamps) {
      const pair = [0, Math.PI].map((turn) => {
        let best: Band | null = null;
        for (let d = -8; d <= 8; d += 2) for (const sb of widths) {
          const th = lead + turn + d * DEG, R = l.r * 1.3 + 24, b = { x: l.x + Math.cos(th) * R, y: l.y + Math.sin(th) * R, th, sb, s: 0 };
          b.s = this.score(b.x, b.y, th, sb);
          if (b.s > (best?.s ?? 0.12)) best = b;
        }
        return best;
      });
      // The other side of a lamp at the border of the photo cannot be seen: there one side is enough, if it is a clear one
      const cut = [0, Math.PI].map((turn) => { const R = l.r * 1.3 + 24, x = l.x + Math.cos(lead + turn) * R, y = l.y + Math.sin(lead + turn) * R; return x < 6 || y < 6 || x > w - 6 || y > h - 6; });
      const one = pair[0] && cut[1] ? pair[0] : pair[1] && cut[0] ? pair[1] : null;
      for (const b of pair[0] && pair[1] ? (pair as Band[]) : one && one.s > 0.2 && Math.abs(Math.sin(one.th - lead)) < 0.1 ? [one] : []) if (out.length < 24 && !covered(out, b)) test(b, 'beam', l);
    }
    // The same streak goes on over whatever interrupted it: a car roof, a window. Beside sure streaks short pieces count too,
    // and there may be several of them
    const more = known.length > 0, turns = [-4, -2, 0, 2, 4], tries: Band[] = [];
    for (const f of out.slice()) for (const back of [false, true]) for (let again = more ? 3 : 1; again > 0; again--) {
      const border = Math.min(f.x0, f.y0, w - f.x0, h - f.y0) < 6;
      let best: Band | null = null;
      for (let t = more ? 4 : 14; t <= 90; t += more ? 4 : 6) for (let o = -6; o <= 6; o += 2) for (const d of turns) for (const sb of widths) {
        const u = back ? -t : f.len + t, b = { x: f.x0 + Math.cos(f.th) * u - Math.sin(f.th) * o, y: f.y0 + Math.sin(f.th) * u + Math.cos(f.th) * o, th: f.th + d * DEG, sb, s: 0 };
        b.s = this.score(b.x, b.y, b.th, sb, more ? 2 : 4);
        if (b.s > (border || more ? 0.2 : 0.35) && b.s > (best?.s ?? 0) && !covered(out, b) && !tries.some((q) => Math.hypot(q.x - b.x, q.y - b.y) < 10)) best = b;
      }
      if (!best || out.length >= 18) break;
      if (more) tries.push(best);
      const had = out.length;
      test(best, 'next', undefined, !border);
      const g = out[had];
      if (!g || border || more) continue;
      // A beam that grows wider away from its lamp comes in two pieces: erased as one, or the joint shows as a spot
      out.pop();
      const ends = [[f.x0, f.y0], [f.x0 + Math.cos(f.th) * f.len, f.y0 + Math.sin(f.th) * f.len], [g.x0, g.y0], [g.x0 + Math.cos(g.th) * g.len, g.y0 + Math.sin(g.th) * g.len]];
      let far = 0, p = ends[0], q = ends[1];
      for (const a of ends) for (const c of ends) if (Math.hypot(a[0] - c[0], a[1] - c[1]) > far) { far = Math.hypot(a[0] - c[0], a[1] - c[1]); p = a; q = c; }
      Object.assign(f, { x0: p[0], y0: p[1], th: Math.atan2(q[1] - p[1], q[0] - p[0]), len: far, sb: Math.max(f.sb, g.sb) });
      break;
    }
    this.L = this.light;
    return out.slice(known.length).map((f) => ({ ...this.line(this.edges(this.tail(f))), auto: true }));
  }
  /** The search only knows a few widths and sees the cold core: measure where the light really ends on each side. */
  private edges(f: Found): Found {
    const dx = Math.cos(f.th), dy = Math.sin(f.th), max = Math.ceil(f.sb * 1.9), row: number[] = [];
    for (let o = -max; o <= max; o++) {
      const l: number[] = [];
      for (let t = 0; t <= f.len; t++) { const v = this.at(f.x0 + dx * t - dy * o, f.y0 + dy * t + dx * o); if (!Number.isNaN(v)) l.push(v); }
      row.push(l.length < f.len * 0.4 ? NaN : l.sort((p, q) => p - q)[l.length >> 1]);
    }
    const top = Math.max(...row.slice(max - Math.ceil(f.sb / 2), max + Math.ceil(f.sb / 2) + 1).filter((v) => !Number.isNaN(v)));
    const side = (sg: number) => {
      // Goes on outwards while the light still falls clearly; a side that grows again belongs to the scene
      let o = Math.round(f.sb);
      while (o < max && row[max + (o + 1) * sg] < row[max + o * sg] - (top - row[max + o * sg]) * 0.05) o++;
      return o;
    };
    if (f.sb > 8 || !Number.isFinite(top)) return f; // wide beams fade out so softly that the eraser finds their edge better
    const p = side(-1), q = side(1), mid = (q - p) / 2;
    return { ...f, x0: f.x0 - dy * mid, y0: f.y0 + dx * mid, sb: Math.max(f.sb, (p + q) / 2) };
  }
  /** A sign or a roof edge can cut a streak in two: when the same light goes on right behind it, the line goes on too. */
  private tail(f: Found): Found {
    const dx = Math.cos(f.th), dy = Math.sin(f.th);
    let from = 0, to = f.len;
    for (const plane of [this.cold, this.light]) {
      this.L = plane;
      const inside = Array.from({ length: Math.ceil(f.len) }, (_, t) => this.excess(f.x0 + dx * t, f.y0 + dy * t, dx, dy, f.sb)[0]).filter((e) => !Number.isNaN(e)).sort((p, q) => p - q);
      const ref = inside[inside.length >> 1] ?? 0;
      const go = (start: number, sg: number) => {
        let end = start, run = 0;
        for (let t = 1; t <= 45; t++) {
          const [e, s] = this.excess(f.x0 + dx * (start + t * sg), f.y0 + dy * (start + t * sg), dx, dy, f.sb);
          if (Number.isNaN(e)) break;
          run = e > Math.max(0.004, s * 0.12, ref * 0.12) && e < ref * 1.3 ? run + 1 : 0;
          if (run >= 7) end = start + t * sg;
        }
        return end;
      };
      from = Math.min(from, go(0, -1));
      to = Math.max(to, go(f.len, 1));
    }
    this.L = this.light;
    return { ...f, x0: f.x0 + dx * from, y0: f.y0 + dy * from, len: to - from };
  }

  /** Why a cold band is not a streak; '' when it is one. */
  private refuse(f: Found, img: Lin, k: number, lamps: { x: number; y: number; r: number }[], people: Uint8Array | null, from: '' | 'edge' | 'lamp' | 'kin' | 'next' | 'beam', cool = false): string {
    const { w } = this, kin = from === 'kin' || from === 'next' || from === 'beam', dx = Math.cos(f.th), dy = Math.sin(f.th);
    if (f.len < (this.beside ? 12 : Math.max(20, f.sb * (from ? 1.3 : 2)))) return 'short';
    const med = (l: number[]) => l.sort((p, q) => p - q)[l.length >> 1] ?? 0;
    const E: number[] = [], C: number[][] = [[], [], []], T: number[] = [], S: number[] = [];
    let man = 0, n = 0, white = 0;
    for (let t = 0; t <= f.len; t++) {
      const x = f.x0 + dx * t, y = f.y0 + dy * t;
      const at = (o: number, c: number) => {
        const X = ((x - dy * o) * k) | 0, Y = ((y + dx * o) * k) | 0;
        return X < 0 || Y < 0 || X >= img.w || Y >= img.h ? NaN : Math.min(1, img.d[(Y * img.w + X) * 3 + c]);
      };
      const e = [0, 1, 2].map((c) => {
        const a = at(f.sb, c), b = at(-f.sb, c), m = (at(0, c) + at(f.sb * 0.3, c) + at(-f.sb * 0.3, c)) / 3;
        const side = Number.isNaN(a) ? b : Number.isNaN(b) ? a : (a + b) / 2;
        if (c === 1) S.push(side);
        return m - side;
      });
      if (e.some(Number.isNaN)) continue;
      n++;
      if ([-0.3, 0, 0.3].some((o) => [0, 1, 2].every((c) => at(f.sb * o, c) > 0.9))) white++;
      if (people && people[((y * k) | 0) * img.w + ((x * k) | 0)] > 64) man++;
      T.push(t);
      E.push(kin ? (e[0] + e[1] + e[2]) / 3 : e[2]);
      e.forEach((v, c) => C[c].push(v));
    }
    if (n < (this.beside ? 9 : 15)) return 'edge';
    if (man > n * 0.25) return 'person';
    if (white > n * 0.5) return 'white'; // the trail of a headlight on a long exposure; a smear is never that bright all along
    const [r, g, b] = C.map(med), top = Math.max(r, b);
    // Headlights in fog and the wide glow of a big lamp: the light around the beam belongs to the scene too, a cut through it shows
    if (med(S.filter((v) => !Number.isNaN(v))) > 0.36) return 'lit';
    if (b > 0.05 && Math.max(r, g) < b * 0.1) return 'neon'; // a coloured projector: a lens smears all colours of a lamp
    if (top < (from === 'next' || from === 'beam' ? 0.008 : 0.02)) return 'faint';
    if (r < 0) return 'paint'; // light only adds: less red than around means a coloured thing
    const rough = med(E.slice(3).map((v, i) => Math.abs(v - E[i]))) / top;
    f.rough = rough;
    if (rough > (kin ? 0.8 : 0.45)) return 'rough ' + rough.toFixed(2);
    const steep = steepness(img, f.x0 * k, f.y0 * k, dx, dy, f.len * k, Math.round(f.sb * k));
    if (steep > 6.5) return 'steep ' + steep.toFixed(1);
    if (from === 'next') return cool && r > b * 0.9 ? 'warm' : '';
    const part = (p: number, q: number) => med(E.filter((_, i) => T[i] >= f.len * p && T[i] <= f.len * q));
    const A = part(0, 0.3), B = part(0.7, 1);
    if (from === 'beam') return A > B * 1.15 && !(f.len > this.w * 0.9) ? '' : 'no fade';
    // The bright end is where the light comes from
    const src = (x: number, y: number, inward: number) =>
      y < 6 || (Math.min(x, w - x) < 6 && (Math.abs(dy) > 0.5 || this.lead !== null)) ? 'edge' : lamps.some((l) => {
        const t = (l.x - x) * dx * inward + (l.y - y) * dy * inward, s = Math.abs(-(l.x - x) * dy + (l.y - y) * dx);
        return s < f.sb * 0.6 + l.r && t > -40 && t < f.len * 0.5;
      }) ? 'lamp' : '';
    const s0 = from === 'lamp' ? 'lamp' : src(f.x0, f.y0, 1), s1 = from === 'lamp' ? '' : src(f.x0 + dx * f.len, f.y0 + dy * f.len, -1);
    if (!kin && r > b * (s0 === 'lamp' || s1 === 'lamp' ? 0.88 : 0.82)) return 'warm ' + (r / b).toFixed(2);
    f.bulb = s0 === 'lamp' || s1 === 'lamp';
    if (kin && (s0 || s1)) return '';
    if (from === 'edge' && s0 !== 'edge' && s1 !== 'edge') return 'nosrc edge';
    // Light from a lamp fades clearly on its way; a car body or a wet road between two lamps does not
    const drop = (x: string) => (x === 'edge' ? 1.15 : 1.2), rim = s0 === 'edge' || s1 === 'edge';
    if (!rim && top < 0.06) return 'faint lamp';
    if (!(s0 && A > B * drop(s0)) && !(s1 && B > A * drop(s1)) && !(s0 && s1 && rim)) return `nosrc ${s0}${A.toFixed(2)} ${s1}${B.toFixed(2)}`;
    return '';
  }
}
