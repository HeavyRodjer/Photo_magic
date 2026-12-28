import type { Lin } from './analysis';
import { rest } from './pace';
import type { EraseOp } from './params';
import { speckLight } from './mirror';
import { patchFill } from './patch';
import { withoutRay } from './rays';
import { settle } from './settle';
import { smearLight, without } from './smear';

// Ray Eraser. Works at analysis resolution and produces two small maps used by the full-resolution shader:
//   fill = light that should be there, alpha = coverage;  low = smoothed original light, alpha = texture amplitude.
// The shader writes  fill + clamp(source - low, +-amplitude): real grain and texture stay, the streak goes.

/** AI answer kept as a layer: linear light at analysis size + coverage. */
export interface AiLayer {
  w: number;
  h: number;
  /** RGBA, sRGB-encoded; alpha = mask */
  data: Uint8ClampedArray;
}

export interface EraseMaps {
  fill: Float32Array;
  low: Float32Array;
}

interface Patch { x0: number; y0: number; w: number; h: number; cur: Float32Array; fill: Float32Array; low: Float32Array }

const lum = (d: Float32Array, i: number) => 0.2126 * d[i] + 0.7152 * d[i + 1] + 0.0722 * d[i + 2];
const smooth = (a: number, b: number, x: number) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

/** Distance to a polyline (px) for every pixel of a crop. */
export function strokeDistance(pts: [number, number][], x0: number, y0: number, w: number, h: number): Float32Array {
  const o = new Float32Array(w * h).fill(1e9);
  const segs = pts.length === 1 ? [[pts[0], pts[0]]] : pts.slice(1).map((p, i) => [pts[i], p]);
  for (const [[ax, ay], [bx, by]] of segs) {
    const vx = bx - ax, vy = by - ay, L = vx * vx + vy * vy || 1;
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x++) {
        const px = x + x0 + 0.5 - ax, py = y + y0 + 0.5 - ay;
        const t = Math.min(1, Math.max(0, (px * vx + py * vy) / L));
        const dx = px - vx * t, dy = py - vy * t;
        const v = Math.sqrt(dx * dx + dy * dy);
        if (v < o[y * w + x]) o[y * w + x] = v;
      }
  }
  return o;
}

export const toPoints = (pts: number[], w: number, h: number): [number, number][] =>
  Array.from({ length: pts.length / 2 }, (_, i) => [pts[i * 2] * w, pts[i * 2 + 1] * h]);

function boxBlur(d: Float32Array, w: number, h: number, ch: number, r: number, passes = 2): Float32Array {
  let a = d.slice(), b = new Float32Array(d.length);
  r = Math.max(1, Math.round(r));
  for (let p = 0; p < passes; p++) {
    for (const horiz of [true, false]) {
      const n = horiz ? w : h, m = horiz ? h : w, step = (horiz ? 1 : w) * ch, line = (horiz ? w : 1) * ch;
      for (let j = 0; j < m; j++)
        for (let c = 0; c < ch; c++) {
          const o = j * line + c;
          let s = 0;
          for (let k = -r; k <= r; k++) s += a[o + Math.min(n - 1, Math.max(0, k)) * step];
          for (let i = 0; i < n; i++) {
            b[o + i * step] = s / (2 * r + 1);
            s += a[o + Math.min(n - 1, i + r + 1) * step] - a[o + Math.max(0, i - r) * step];
          }
        }
      [a, b] = [b, a];
    }
  }
  return a;
}

/** Smooth fill of the hole from its rim (multi-grid-like: coarse guess, then relaxation). */
function membrane(d: Float32Array, w: number, h: number, hole: Uint8Array): Float32Array {
  const o = d.slice();
  // Normalised convolution with growing radius gives a good start everywhere.
  const known = new Float32Array(w * h * 4);
  for (let i = 0; i < w * h; i++) if (!hole[i]) known.set([d[i * 3], d[i * 3 + 1], d[i * 3 + 2], 1], i * 4);
  let todo = hole.reduce((a, b) => a + b, 0);
  const done = new Uint8Array(w * h);
  for (let r = 3; todo > 0 && r < Math.max(w, h) * 2; r *= 2) {
    const b = boxBlur(known, w, h, 4, Math.min(r, Math.max(w, h)), 2);
    for (let i = 0; i < w * h; i++)
      if (hole[i] && !done[i] && b[i * 4 + 3] > 0.02) {
        for (let c = 0; c < 3; c++) o[i * 3 + c] = b[i * 4 + c] / b[i * 4 + 3];
        done[i] = 1;
        todo--;
      }
  }
  const idx: number[] = [];
  for (let i = 0; i < w * h; i++) if (hole[i]) idx.push(i);
  for (let it = 0; it < 90; it++)
    for (const i of it % 2 ? idx : idx.slice().reverse()) {
      const x = i % w, y = (i / w) | 0;
      const l = x ? i - 1 : i, r = x < w - 1 ? i + 1 : i, u = y ? i - w : i, v = y < h - 1 ? i + w : i;
      for (let c = 0; c < 3; c++) o[i * 3 + c] = 0.25 * (o[l * 3 + c] + o[r * 3 + c] + o[u * 3 + c] + o[v * 3 + c]);
    }
  return o;
}

export class Eraser {
  private cur: Lin;
  private fill: Float32Array;
  private low: Float32Array;
  private done: EraseOp[] = [];
  private usedMask = false;
  /** Colour and strength of the measured automatic streaks */
  private tints = new Map<Extract<EraseOp, { kind: 'line' }>, number[]>();
  private evened = new Set<EraseOp>(); // streaks of the sun measured against the sky at both sides
  /** The picture before the automatic streaks were taken away (null: the photo itself). Strokes the user made earlier are part of it. */
  /** `own`: for every pixel how much of it the user's strokes replaced, and how much of the photo's detail they let through. */
  private starts: { n: number; d: Float32Array; own: Float32Array }[] = [];
  /** What each stroke replaced, for an instant undo; the oldest are dropped when they take too much memory. */
  private before: (Patch | null)[] = [];

  /** `forbidden`: people; their pixels are never used as a source for the fill. */
  constructor(private src: Lin, private forbidden: () => Uint8Array | null, private ai: (id: string) => AiLayer | undefined) {
    this.cur = { ...src, d: src.d.slice() };
    this.fill = new Float32Array(src.w * src.h * 4);
    this.low = new Float32Array(src.w * src.h * 4);
  }

  /** Image after the strokes, for flare analysis. */
  get image() {
    return this.cur;
  }
  get empty() {
    return this.done.length === 0;
  }

  private reset() {
    this.rev++;
    this.cur.d.set(this.src.d);
    this.fill.fill(0);
    this.low.fill(0);
    this.done = [];
    this.before = [];
    this.starts = [];
    this.usedMask = false;
  }
  /** The people mask is new: true when some stroke depended on the old one and has to be redone. */
  maskChanged() {
    if (this.saved?.usedMask) this.saved = null;
    if (!this.usedMask) return false;
    this.reset();
    return true;
  }
  /** Everything up to and with the last closing step: it takes a second, and an undo of a later stroke must not wait for it again. */
  private saved: { ops: EraseOp[]; usedMask: boolean; starts: Eraser['starts']; cur: Float32Array; fill: Float32Array; low: Float32Array } | null = null;
  /** Changes with every stroke that comes or goes */
  private rev = 0;
  private restore(ops: EraseOp[]) {
    const s = this.saved;
    if (!s || this.done.length >= s.ops.length || s.ops.some((o, i) => o !== ops[i])) return;
    this.cur.d.set(s.cur);
    this.fill.set(s.fill);
    this.low.set(s.low);
    this.done = s.ops.slice();
    this.rev++;
    this.before = s.ops.map(() => null);
    this.starts = s.starts.slice();
    this.usedMask = s.usedMask;
  }
  private apply(op: EraseOp) {
    for (const _ of this.steps(op));
  }
  private *steps(op: EraseOp): Generator<void, void> {
    if (op.kind === 'haze') {
      const { rev } = this, put = yield* this.haze(op.quick);
      if (this.rev !== rev) return; // undone meanwhile
      const { w, h, d } = this.cur;
      this.before.push(op.quick ? { x0: 0, y0: 0, w, h, cur: d.slice(), fill: this.fill.slice(), low: this.low.slice() } : null); // the quick one goes away right after the look at it
      put();
      this.rev++;
      this.done.push(op);
      if (!op.quick) this.saved = { ops: this.done.slice(), usedMask: this.usedMask, starts: this.starts.slice(), cur: this.cur.d.slice(), fill: this.fill.slice(), low: this.low.slice() };
      return;
    }
    this.before.push(null);
    const last = this.done.at(-1);
    if (op.kind === 'line' && op.auto && last && !(last.kind === 'line' && last.auto)) this.starts.push({ n: this.done.length, d: this.cur.d.slice(), own: Float32Array.from({ length: this.low.length / 2 }, (_, i) => (i & 1 ? this.low : this.fill)[(i >> 1) * 4 + 3]) });
    if (op.kind === 'line') this.line(op);
    else if (op.kind === 'ray') this.ray(op);
    else if (op.kind === 'brush') this.brush(op);
    else if (op.kind === 'spot') this.spot(op);
    else if (op.kind === 'smear') this.smear(op);
    else this.aiLayer(op.id, op.auto);
    this.done.push(op);
    this.rev++;
    let sum = 0;
    for (let i = this.before.length - 1; i >= 0; i--) {
      sum += this.before[i]?.cur.length ?? 0;
      if (sum > 6e6) this.before[i] = null; // ~90 MB with the two maps
    }
  }
  private rewind(ops: EraseOp[]) {
    let same = 0;
    while (same < this.done.length && this.done[same] === ops[same]) same++;
    while (this.done.length > same) {
      const p = this.before.pop();
      if (!p) { this.reset(); break; }
      this.done.pop();
      this.rev++;
      while (this.starts.length && this.starts[this.starts.length - 1].n >= this.done.length) this.starts.pop();
      const W = this.cur.w;
      for (let y = 0; y < p.h; y++) {
        const o = (p.y0 + y) * W + p.x0;
        this.cur.d.set(p.cur.subarray(y * p.w * 3, (y + 1) * p.w * 3), o * 3);
        this.fill.set(p.fill.subarray(y * p.w * 4, (y + 1) * p.w * 4), o * 4);
        this.low.set(p.low.subarray(y * p.w * 4, (y + 1) * p.w * 4), o * 4);
      }
    }
    this.restore(ops);
  }

  /** Applies only what is new; an undo puts the replaced area back (or replays the list when that is not kept). */
  update(ops: EraseOp[]): EraseMaps {
    this.rewind(ops);
    for (const op of ops.slice(this.done.length)) this.apply(op);
    return { fill: this.fill, low: this.low };
  }
  /** Same, but lets the screen breathe between strokes: for reopening a photo with many of them. */
  async prepare(ops: EraseOp[]) {
    for (;;) {
      this.rewind(ops); // another stroke may have come in between
      if (this.done.length >= ops.length) return;
      for (const _ of this.steps(ops[this.done.length])) await rest();
      if (this.done.length < ops.length) await rest();
    }
  }

  private crop(x0: number, y0: number, w: number, h: number): Float32Array {
    const o = new Float32Array(w * h * 3);
    for (let y = 0; y < h; y++) o.set(this.cur.d.subarray(((y + y0) * this.cur.w + x0) * 3, ((y + y0) * this.cur.w + x0 + w) * 3), y * w * 3);
    return o;
  }

  private write(x0: number, y0: number, w: number, h: number, m: Float32Array, fill: Float32Array, low: Float32Array, tau: (i: number) => number, least = 0) {
    const part = (a: Float32Array, ch: number) => {
      const o = new Float32Array(w * h * ch);
      for (let y = 0; y < h; y++) o.set(a.subarray(((y + y0) * this.cur.w + x0) * ch, ((y + y0) * this.cur.w + x0 + w) * ch), y * w * ch);
      return o;
    };
    this.before[this.before.length - 1] = { x0, y0, w, h, cur: part(this.cur.d, 3), fill: part(this.fill, 4), low: part(this.low, 4) };
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x++) {
        const i = y * w + x, a = m[i];
        if (a <= 0.002) continue;
        const j = (y + y0) * this.cur.w + x + x0, t = tau(i);
        const A = this.fill[j * 4 + 3], nA = 1 - (1 - A) * (1 - a), kOld = (A * (1 - a)) / nA, kNew = a / nA;
        for (let c = 0; c < 3; c++) {
          const s = this.cur.d[j * 3 + c], f = fill[i * 3 + c], l = low[i * 3 + c];
          this.fill[j * 4 + c] = this.fill[j * 4 + c] * kOld + f * kNew;
          this.low[j * 4 + c] = A > 0.01 ? this.low[j * 4 + c] : l;
          this.cur.d[j * 3 + c] = s * (1 - a) + Math.max(least, f + Math.min(t, Math.max(-t, s - l))) * a;
        }
        this.fill[j * 4 + 3] = nA;
        this.low[j * 4 + 3] = this.low[j * 4 + 3] * kOld + t * kNew;
      }
  }

  /** Typical high-frequency amplitude (grain) around the stroke = how much of it may survive inside. */
  private texture(d: Float32Array, low: Float32Array, pick: (i: number) => boolean) {
    const v: number[] = [], n = d.length / 3, step = Math.max(1, Math.floor(n / 6000));
    for (let i = 0; i < n; i += step) if (pick(i)) v.push(Math.abs(lum(d, i * 3) - lum(low, i * 3)));
    v.sort((p, q) => p - q);
    return (v[Math.floor(v.length * 0.6)] ?? 0.0008) * 5 + 0.0015;
  }

  /** Line tool. A streak is light added on top of the scene: it changes slowly along its length and in any way across it. So
   *  its cross profile is measured from differences between neighbouring lanes (median along the line: the scene has no edge
   *  that follows the streak for long) and taken away; the scene below comes back, and only clipped parts are filled in. */
  private line(op: Extract<EraseOp, { kind: 'line' }>) {
    const { w: W, h: H } = this.cur;
    const hw = Math.max(2, (op.w * Math.max(W, H)) / 2);
    let ax = op.a[0] * W, ay = op.a[1] * H, bx = op.b[0] * W, by = op.b[1] * H;
    const L = Math.hypot(bx - ax, by - ay);
    if (L < 2) return this.brush({ kind: 'brush', pts: [...op.a], r: op.w / 2 });
    const half = Math.ceil(hw * 1.5 + Math.max(0, hw - 20) * 0.25 + 3), end = op.auto ? Math.max(hw, Math.min(L * 0.35, Math.max(W, H) * 0.1)) : hw; // measured further than drawn: the edges of a streak are rarely hit exactly
    const [thinA, thinB] = op.fan ?? [1, 1], fan = (t: number) => Math.min(2.2, Math.max(0.35, thinA + ((thinB - thinA) * t) / L)); // a streak of the sun gets wider on its way
    const pad = Math.ceil(half * 1.2 * Math.max(1, thinB) + 8 + end - hw);
    const x0 = Math.max(0, Math.floor(Math.min(ax, bx) - pad)), y0 = Math.max(0, Math.floor(Math.min(ay, by) - pad));
    const w = Math.min(W, Math.ceil(Math.max(ax, bx) + pad)) - x0, h = Math.min(H, Math.ceil(Math.max(ay, by) + pad)) - y0;
    if (w < 3 || h < 3) return;
    const d = this.crop(x0, y0, w, h);
    const N = Math.ceil(L + end * 2) + 1, M = half * 2 + 1;
    const win = Math.max(22, hw * 1.4, L * 0.07), taps = 31;

    // Straightened copy of the streak: rows along it, lanes across; NaN outside the photo and where light is clipped
    const R = new Float32Array(N * M * 3);
    const straighten = (lanes: number[], rows: number[]) => {
      const dx = (bx - ax) / L, dy = (by - ay) / L;
      for (const k of rows)
        for (const j of lanes) {
          const t = k - end, s = (j - half) * fan(t), x = ax + dx * t - dy * s - x0 - 0.5, y = ay + dy * t + dx * s - y0 - 0.5, o = (k * M + j) * 3;
          if (x < -0.5 || y < -0.5 || x > w - 0.5 || y > h - 0.5) { R[o] = R[o + 1] = R[o + 2] = NaN; continue; }
          const xi = Math.min(w - 1.001, Math.max(0, x)), yi = Math.min(h - 1.001, Math.max(0, y)), X = xi | 0, Y = yi | 0, fx = xi - X, fy = yi - Y;
          for (let c = 0, i = (Y * w + X) * 3; c < 3; c++, i++) {
            const e = (d[i] * (1 - fx) + d[i + 3] * fx) * (1 - fy) + (d[i + w * 3] * (1 - fx) + d[i + w * 3 + 3] * fx) * fy;
            R[o + c] = e < 0.93 ? e : NaN;
          }
        }
    };
    const v = new Float32Array(Math.max(taps, 64)), lanes = Array.from({ length: M }, (_, j) => j), rows = Array.from({ length: N }, (_, k) => k);
    /** Median along the line of the step from lane j to lane j + st */
    const slope = (k: number, j: number, st: number, c: number, reachK: number) => {
      let n = 0;
      for (let q = 0; q < taps; q++) {
        const r = Math.round(k + ((q * 2) / (taps - 1) - 1) * reachK);
        if (r < 0 || r >= N) continue;
        const e = R[(r * M + j + st) * 3 + c] - R[(r * M + j) * 3 + c];
        if (!Number.isNaN(e)) v[n++] = e;
      }
      return n < 5 ? 0 : v.subarray(0, n).sort()[n >> 1];
    };

    const seen = (k: number, j: number) => { const t = k - end, s = (j - half) * fan(t), dx = (bx - ax) / L, dy = (by - ay) / L, x = ax + dx * t - dy * s, y = ay + dy * t + dx * s; return x >= 0 && y >= 0 && x < W && y < H; };

    // The hand is a few pixels off: the true direction is the one where the lanes are sharpest
    const reach = Math.min(6, 1 + hw * 0.2), nx = -(by - ay) / L, ny = (bx - ax) / L;
    let P = [0, 0], top = -1;
    const base = [ax, ay, bx, by], move = (p: number[]) => { ax = base[0] + nx * p[0]; ay = base[1] + ny * p[0]; bx = base[2] + nx * p[1]; by = base[3] + ny * p[1]; };
    const probeRows = Array.from({ length: 5 }, (_, i) => Math.round(end + (L * (i + 0.5)) / 5));
    const need = [...new Set(probeRows.flatMap((k) => Array.from({ length: taps }, (_, q) => Math.round(k + ((q * 2) / (taps - 1) - 1) * win))))].filter((k) => k >= 0 && k < N);
    for (const st of [reach, reach / 2.5, reach / 6]) {
      const from = P;
      for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) {
        const p = [from[0] + i * st, from[1] + j * st];
        if (top >= 0 && !i && !j) continue;
        move(p);
        straighten(lanes, need);
        let e = 0;
        for (const k of probeRows) for (let q = 0; q < M - 2; q += 2) e += slope(k, q, 2, 1, win) ** 2 + slope(k, q, 2, 2, win) ** 2;
        e *= 1 - 0.02 * (Math.abs(p[0]) + Math.abs(p[1])) / reach;
        if (e > top) { top = e; P = p; }
      }
    }
    move(P);
    straighten(lanes, rows);
    const dx = (bx - ax) / L, dy = (by - ay) / L;

    // Over a big lamp or a wall lit white nothing can be measured. A line drawn by hand is wanted there all the same; one that
    // was found automatically lets go, and as a whole when much of it lies there.
    let grip: Float32Array | null = null;
    if (op.auto) {
      const full = new Float32Array(N);
      for (let k = 0; k < N; k++) {
        let s = 0, n = 0;
        for (let j = Math.ceil(half - hw); j <= half + hw; j++) {
          if (!seen(k, j)) continue;
          const o = (k * M + j) * 3, e = Math.min(R[o], R[o + 1], R[o + 2]);
          // Neon blue with only its blue clipped is the worst: the other two channels say nothing about it
          s += !Number.isNaN(e) ? smooth(op.lit ? 0.7 : 0.3, op.lit ? 0.93 : 0.65, e) : R[o] < 0.3 || R[o + 1] < 0.3 || R[o + 2] < 0.3 ? 2 : 1;
          n++;
        }
        full[k] = n ? s / n : 0;
      }
      const f = boxBlur(full, N, 1, 1, Math.max(3, Math.round(hw * 0.6)), 2), whole = 1 - smooth(0.3, 0.42, full.slice().sort()[Math.floor(N * 0.7)]);
      grip = f.map((v) => whole * (1 - smooth(0.3, 0.6, v)));
      if (!whole) return;
    }

    // Profile = the steps between lanes added up, at places `gap` apart. The second, shorter pass follows what the first one
    // averaged away: a streak that bends, widens or fades.
    const T = new Float32Array(N * M * 3), wide = Math.max(1, Math.round(hw / 7));
    let jl = 1, jr = M - 2;
    for (let pass = 0; pass < 2; pass++) {
      const reachK = pass ? Math.max(9, win * 0.35) : win, gap = Math.max(3, Math.round(reachK / 3)), K = Math.ceil((N - 1) / gap) + 2;
      const S = new Float32Array(K * M * 3);
      for (let q = 0; q < K; q++)
        for (let c = 0; c < 3; c++) {
          const k = Math.min(N - 1, q * gap), at = (j: number) => (q * M + j) * 3 + c;
          // Wide steps keep the sum from drifting on a wide streak; the narrow ones draw the detail between them
          for (let from = 0; from < M - 1; from += wide) {
            const to = Math.min(M - 1, from + wide);
            let sum = 0;
            for (let j = from + 1; j <= to; j++) S[at(j)] = sum += slope(k, j - 1, 1, c, reachK);
            const fix = ((pass ? 0 : slope(k, from, to - from, c, reachK)) - sum) / (to - from), start = S[at(from)]; // the second pass only redraws detail
            for (let j = from + 1; j <= to; j++) S[at(j)] += start + fix * (j - from);
          }
        }
      if (!pass) {
        // The streak ends where its light is lowest on either side; the rest of the slope belongs to the scene
        const side = (from: number, to: number) => {
          let best = from, least = Infinity;
          for (let j = from; j <= to; j++) {
            // The middle of all places: a bright window beside one of them does not decide for the whole line
            const all = Array.from({ length: K }, (_, q) => lum(S, (q * M + j) * 3) - lum(S, (q * M + half) * 3)).sort((p, q) => p - q);
            const v = all[K >> 1] + (all[K >> 2] + all[(K * 3) >> 2]) * 0.25 + Math.abs(Math.abs(j - half) - hw * 1.1) * 0.0006;
            if (v < least) { least = v; best = j; }
          }
          return best;
        };
        jl = side(1, Math.floor(half - hw * 0.85));
        jr = side(Math.ceil(half + hw * 0.85), M - 2);
      }
      for (let q = 0; q < K; q++)
        for (let c = 0; c < 3; c++) {
          const at = (j: number) => (q * M + j) * 3 + c, k = Math.min(N - 1, q * gap);
          let l = (S[at(jl - 1)] + S[at(jl)] + S[at(jl + 1)]) / 3, r = (S[at(jr - 1)] + S[at(jr)] + S[at(jr + 1)]) / 3;
          // A side outside the photo says nothing: the other one sets the level
          const seenL = seen(k, jl), seenR = seen(k, jr);
          if (!seenL && seenR) l = r;
          if (!seenR && seenL) r = l;
          for (let j = 0; j < M; j++) S[at(j)] = j <= jl || j >= jr ? 0 : S[at(j)] - l - ((r - l) * (j - jl)) / (jr - jl);
        }
      const light = (k: number, j: number, c: number) => {
        const f = k / gap, q = f | 0, o = (q * M + j) * 3 + c;
        return S[o] * (q + 1 - f) + S[o + M * 3] * (f - q);
      };
      // The profile is an average over a stretch; its strength is matched row by row
      let gain: Float32Array = new Float32Array(N).fill(1);
      if (!pass) {
        const rr = Math.max(2, Math.round(hw * 0.25)), jump = Math.max(1, Math.round(hw / 5)), pairs: [number, number][] = [];
        for (let k = 0; k < N; k++) {
          pairs.length = 0;
          let sum = 0;
          for (let r = -2; r <= 2; r++) {
            const kk = k + Math.round((r * rr) / 2);
            if (kk < 0 || kk >= N) continue;
            for (let j = jl; j + jump <= jr; j += Math.max(1, jump >> 1)) for (let c = 0; c < 3; c++) {
              const g = light(kk, j + jump, c) - light(kk, j, c), a = Math.abs(g), e = R[(kk * M + j + jump) * 3 + c] - R[(kk * M + j) * 3 + c];
              if (Number.isNaN(e) || a < 1e-4) continue;
              pairs.push([e / g, a]);
              sum += a;
            }
          }
          if (pairs.length < 6) continue;
          pairs.push([1, sum * 0.25]);
          pairs.sort((a, b) => a[0] - b[0]);
          let acc = 0;
          for (const [g, a] of pairs) if ((acc += a) >= sum * 0.625) { gain[k] = Math.min(1.4, Math.max(0, g)); break; }
        }
        gain = boxBlur(gain, N, 1, 1, rr, 2);
      }
      for (let k = 0, o = 0; k < N; k++) for (let j = 0; j < M; j++) for (let c = 0; c < 3; c++, o++) {
        const was = T[o];
        const add = light(k, j, c) * gain[k];
        T[o] = Math.max(0, pass ? was + Math.min(was * 0.5, Math.max(-was * 0.5, add)) : add);
        R[o] -= T[o] - was;
      }
    }

    if (op.auto) return this.takeLight(op, T, d, { ax, ay, dx, dy, L, end, N, M, jl, jr, half, x0, y0, w, h, hw, win, grip, fan });

    // A streak dies away at its far end: there the measured light is mostly the scene, so it is eased out
    const part = (from: number) => { let v = 0; for (let k = from; k < from + N / 5 && k < N; k++) for (let j = jl; j <= jr; j++) v += lum(T, (k * M + j) * 3); return v; };
    const first = part(0), last = part(Math.floor(N * 0.8)), inside = (x: number, y: number) => x > hw && y > hw && x < W - hw && y < H - hw;
    const easeA = first < last * 0.7 && inside(ax, ay), easeB = last < first * 0.7 && inside(bx, by), run = Math.max(end, L * 0.12);
    // Background from both sides, for the clipped parts only
    const bg = new Float32Array(N * 6);
    for (let k = 0; k < N; k++) for (let c = 0; c < 3; c++) for (const [o, j, sg] of [[0, jl, -1], [3, jr, 1]]) {
      let s = 0, n = 0;
      for (let i = 0; i < 4; i++) { const p = R[(k * M + Math.min(M - 1, Math.max(0, j + sg * i))) * 3 + c]; if (p >= 0) { s += p; n++; } }
      bg[k * 6 + o + c] = n ? s / n : NaN;
    }
    // Outside the photo (or clipped) on one side: the other side, or the place before, stands in
    for (let i = 0; i < bg.length; i++) if (Number.isNaN(bg[i])) { const o = bg[i % 6 < 3 ? i + 3 : i - 3]; bg[i] = o >= 0 ? o : i >= 6 ? bg[i - 6] : NaN; }
    for (let i = bg.length - 1; i >= 0; i--) if (Number.isNaN(bg[i])) bg[i] = i + 6 < bg.length ? bg[i + 6] : 0;
    const calm = boxBlur(bg, N, 1, 6, Math.max(2, hw * 0.5), 2);
    // An even background (sky, fog) beside the streak: its colour can be trusted. Beside windows and signs it can not
    const uneven = Float32Array.from({ length: N }, (_, k) => Math.max(...[k * 6, k * 6 + 3].map((o) => Math.min(1, Math.abs(lum(bg, o) - lum(calm, o)) / (lum(calm, o) + 0.004))))), plain = boxBlur(uneven, N, 1, 1, Math.max(3, Math.round(hw * 0.7)), 2).map((v) => 1 - smooth(0.06, 0.2, v));
    // Next to a bright sign the wide average would carry its colour over to the wall beside it
    const close = boxBlur(bg, N, 1, 6, 2, 1);
    for (let i = 0; i < N * 2; i++) {
      const v = smooth(2.5, 5, lum(calm, i * 3) / (lum(close, i * 3) + 0.002)); // only there: elsewhere it would draw stripes across the streak
      for (let c = i * 3; c < i * 3 + 3; c++) calm[c] = calm[c] * (1 - v) + Math.min(calm[c], close[c]) * v;
    }

    const low = boxBlur(d, w, h, 3, 1, 1), fill = d.slice(), m = new Float32Array(w * h), made = new Float32Array(w * h), hold = new Float32Array(w * h), loose = new Float32Array(w * h), sides = new Float32Array(w * h * 6), F = new Float32Array(w * h * 3), quiet = new Float32Array(w * h), sl = jl - half, sr = jr - half;
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x++) {
        const px = x + x0 + 0.5 - ax, py = y + y0 + 0.5 - ay, t = px * dx + py * dy, s = -px * dy + py * dx;
        if (s <= sl || s >= sr || t < -end || t > L + end) continue;
        const i = y * w + x, fade = (over: number, ease: boolean) => (ease ? 1 - smooth(-run, end * 0.7, over) : 1 - smooth(end * 0.2, end, over)), a = fade(-t, easeA) * fade(t - L, easeB);
        m[i] = 1;
        quiet[i] = plain[Math.min(N - 1, Math.max(0, Math.round(t + end)))];
        hold[i] = 1 - 0.3 * a; // towards the end of the streak even less may go
        const k = Math.min(N - 1.001, Math.max(0, t + end)), k0 = k | 0, fk = k - k0, j = Math.min(M - 1.001, s + half), j0 = j | 0, fj = j - j0, o = (k0 * M + j0) * 3;
        const u = (j - jl) / (jr - jl);
        for (let c = 0; c < 6; c++) sides[i * 6 + c] = calm[k0 * 6 + c];
        let most = 0, own = 0;
        const S = [0, 0, 0], white = smooth(0.5, 0.9, Math.min(d[i * 3], d[i * 3 + 1], d[i * 3 + 2]));
        for (let c = 0; c < 3; c++) {
          const f = (T[o + c] * (1 - fj) + T[o + 3 + c] * fj) * (1 - fk) + (T[o + M * 3 + c] * (1 - fj) + T[o + M * 3 + 3 + c] * fj) * fk;
          most = Math.max(most, f);
          own = Math.max(own, d[i * 3 + c] - f);
          S[c] = f;
          low[i * 3 + c] = calm[k0 * 6 + c] * (1 - u) + calm[k0 * 6 + 3 + c] * u; // for now: the background from the sides
        }
        for (let c = 0; c < 3; c++) {
          const f = S[c], I = d[i * 3 + c];
          // A clipped channel does not show how much was added to it: a lamp or a sign stays as it is
          F[i * 3 + c] = f * a * (1 - Math.max(smooth(0.75, 0.98, I) * smooth(0.15, 0.5, I - f), white * smooth(0.15, 0.5, own)));
        }
        made[i] = a * (1 - smooth(0.15, 0.4, own)) * smooth(0.5, 0.8, most) * smooth(0.88, 0.97, Math.max(d[i * 3], d[i * 3 + 1], d[i * 3 + 2]));
        for (let c = 0; c < 3; c++) fill[i * 3 + c] = d[i * 3 + c] - F[i * 3 + c];
      }
    // Where the streak was far brighter than the scene, what is left is mostly its noise: strong detail stays, the rest is evened out
    const even = boxBlur(fill, w, h, 3, 2, 2), far = boxBlur(fill, w, h, 3, 5, 2), hue = boxBlur(fill, w, h, 3, Math.max(5, Math.round(hw * 0.6)), 2), soft = boxBlur(d, w, h, 3, 1, 1), fine = boxBlur(fill, w, h, 3, 1, 1);
    const tau = this.texture(d, soft, (i) => m[i] <= 0);
    for (let i = 0; i < m.length; i++) {
      if (!m[i]) continue;
      const o = i * 3, f = lum(F, o), x = i % w, y = (i / w) | 0;
      let step = 0;
      for (const [X, Y] of [[-2, 0], [2, 0], [0, -2], [0, 2], [-1, -1], [1, 1], [-1, 1], [1, -1]])
        step = Math.max(step, Math.abs(f - lum(F, (Math.min(h - 1, Math.max(0, y + Y)) * w + Math.min(w - 1, Math.max(0, x + X))) * 3)));
      const noise = 0.07 * f + 1.6 * step, near = lum(even, o), wider = lum(far, o), back = lum(low, o);
      const over = Math.max(f, 0.35 * Math.max(F[o], F[o + 1], F[o + 2])) / (Math.max(0, near) + 0.004), own = 1 - smooth(0.15, 1, over), much = smooth(1, 6, over);
      const diff = lum(fill, o) - near, real = Math.max(Math.abs(lum(fine, o) - near), Math.abs(diff) * 0.6), keep = noise > 1e-5 ? real ** 2 / (real ** 2 + (noise * 0.6) ** 2) : 1; // a lone pixel is noise
      const flat = 1 - (near - wider) ** 2 / ((near - wider) ** 2 + (noise * 0.4) ** 2 + 1e-12);
      // What is left is never clearly darker than the darker side
      const left = lum(sides, i * 6), right = lum(sides, i * 6 + 3), ground = Math.min(left, right), lit = lum(soft, o);
      const lift = Math.max(0, hold[i] * Math.min(lit, ground) - wider);
      const Y = Math.min(lit, Math.max(0, near + (wider - near) * much * flat, 0.45 * Math.min(lit, back)) + lift);
      // Colour under a strong streak is a small difference of large numbers: it is taken from the sides instead
      // Detail finer than this copy comes from the full-size photo: under a strong streak that is mostly the streak's own stripes
      const strong = smooth(0.03, 0.4, (f + 2 * step) / (Y + 0.004));
      loose[i] = (tau + 0.5) * (1 - strong) ** 3 + Math.min(tau, 0.08 * Y) * strong;
      m[i] = smooth(0.002, 0.03, (f + step) / (Y + 0.002));
      const borrow = 0.9 * smooth(0.4, 3, over);
      // ... nor more colourful than the sides and the photo itself: a small error in one channel would show as a stain
      const e = [0, 0, 0], slack = 0.07 + 0.6 * own, trust = 1 - smooth(0.3, 2, over), self = own * keep, me = lum(fill, o);
      for (let c = 0; c < 3; c++) {
        const l = sides[i * 6 + c] / (left + 1e-5), q = sides[i * 6 + 3 + c] / (right + 1e-5), p = d[o + c] / (lum(d, o) + 1e-5);
        let lo = Math.min(l, q), hi = Math.max(l, q);
        lo += Math.min(0, p - lo) * trust;
        hi += Math.max(0, p - hi) * trust;
        const vague = smooth(0.3, 2, over) * quiet[i], mine = (near > 1e-4 ? Math.max(0, even[o + c]) / near : 1) * (1 - vague) + (Math.max(0, hue[o + c]) / Math.max(1e-4, lum(hue, o))) * vague,  tint = mine * (1 - borrow) + (low[o + c] / Math.max(1e-4, back)) * borrow;
        e[c] = Math.min(hi + slack, Math.max(lo - slack * 0.6, tint * (1 - self) + (me > 1e-4 ? Math.max(0, fill[o + c]) / me : tint) * self));
      }
      // Faint grain of a bright streak would stand out as specks on the dark scene below
      const calmer = 1 - 0.7 * smooth(0.3, 1.5, over) * (1 - smooth(0.2, 0.6, Math.abs(diff) / (near + 1e-4)));
      const v = Math.max(Y + diff * keep * calmer, hold[i] * Math.min(ground, lum(d, o)), 0.25 * Math.min(lum(d, o), back)) / (lum(e as never, 0) || 1);
      for (let c = 0; c < 3; c++) {
        const I = d[o + c], B = Math.min(I, low[o + c]);
        fill[o + c] = (f > 0 ? Math.min(Math.max(I, hold[i] * Math.min(sides[i * 6 + c], sides[i * 6 + 3 + c])), v * e[c]) : I) * (1 - made[i]) + B * made[i];
        low[o + c] = I * (1 - made[i]) + soft[o + c] * made[i];
      }
    }
    this.write(x0, y0, w, h, m, fill, low, (i) => (made[i] > 0.5 ? tau : loose[i]));
  }

  /** Automatic streaks: only their light is taken away here, exactly as it was measured. What is left (noise, the veil around them)
   *  is dealt with once for all of them by `settle`: cleaning after every single streak piled up stains. */
  private takeLight(op: Extract<EraseOp, { kind: 'line' }>, T: Float32Array, d: Float32Array, g: { ax: number; ay: number; dx: number; dy: number; L: number; end: number; N: number; M: number; jl: number; jr: number; half: number; x0: number; y0: number; w: number; h: number; hw: number; win: number; grip: Float32Array | null; fan: (t: number) => number }) {
    const { ax, ay, dx, dy, L, end, N, M, jl, jr, half, x0, y0, w, h, hw, fan } = g;
    // The light at any place cannot be more than the darkest things under it let through
    const at = (k: number, j: number, c: number) => {
      const t = k - end, s = (j - half) * fan(t), x = (ax + dx * t - dy * s - x0) | 0, y = (ay + dy * t + dx * s - y0) | 0;
      return x < 0 || y < 0 || x >= w || y >= h ? NaN : d[(y * w + x) * 3 + c];
    };
    const reach = op.lit ? Math.max(9, hw * 0.5) : Math.max(18, g.win), v = new Float32Array(48), gap = 8, K = Math.ceil((N - 1) / gap) + 2, cap = new Float32Array(K * M * 3);
    for (let q = 0; q < K; q++) for (let j = 0; j < M; j++) for (let c = 0; c < 3; c++) {
      let n = 0;
      for (let i = 0; i < 40; i++) {
        const k = Math.round(q * gap + (i / 19.5 - 1) * reach);
        if (k < 1 || k >= N - 1) continue;
        const e = (at(k - 1, j, c) + at(k, j, c) + at(k + 1, j, c)) / 3;
        if (!Number.isNaN(e)) v[n++] = e;
      }
      cap[(q * M + j) * 3 + c] = n < 6 ? NaN : v.subarray(0, n).sort()[Math.floor(n * (op.lit ? 0.4 : 0.2))];
    }
    // Scene light that even the darkest places keep: as beside the streak
    for (let q = 0; q < K; q++) for (let c = 0; c < 3; c++) {
      const sides = [jl, jr].map((j) => cap[(q * M + j) * 3 + c]).filter((e) => !Number.isNaN(e)), dark = sides.length ? Math.min(...sides) : 0;
      for (let j = 0; j < M; j++) { const o = (q * M + j) * 3 + c; cap[o] = Number.isNaN(cap[o]) ? 9 : Math.max(0, cap[o] - (op.lit ? 1 : 0.4) * Math.min(dark, cap[o])); }
    }
    for (let k = 0; k < N; k++) { const f = k / gap, q = f | 0, u = f - q; for (let o = 0; o < M * 3; o++) T[k * M * 3 + o] = Math.min(T[k * M * 3 + o], cap[q * M * 3 + o] * (1 - u) + cap[(q + 1) * M * 3 + o] * u); }
    const first = Math.ceil(end), last = Math.floor(end + L);
    // A thin rest of a streak has the colour of that streak; a lit door post or a wire beside it has its own
    const sum = [0, 0, 0], mx = (op.a[0] + op.b[0]) / 2, my = (op.a[1] + op.b[1]) / 2, { w: W, h: H } = this.cur;
    for (let k = first; k < last; k++) for (let o = 0; o < M * 3; o++) sum[o % 3] += T[k * M * 3 + o];
    const size = Math.hypot(...sum) || 1;
    if (op.thin) {
      const kin = [...this.tints].filter(([p]) => {
        const ux = (p.b[0] - p.a[0]) * W, uy = (p.b[1] - p.a[1]) * H, l = Math.hypot(ux, uy) || 1;
        return this.done.includes(p) && Math.abs(((mx - p.a[0]) * W * uy - (my - p.a[1]) * H * ux) / l) < (p.w + op.w) * Math.max(W, H) * 0.75;
      }).sort((p, q) => q[1][3] - p[1][3])[0]?.[1];
      if (kin && kin[3] > size && (kin[0] * sum[0] + kin[1] * sum[1] + kin[2] * sum[2]) / size < 0.9) return;
    }
    this.tints.set(op, [...sum.map((v) => v / size), size]);
    // The colour of a lane changes slowly along the way; where the measured one jumps, a coloured thing got into it
    const slow = boxBlur(T, M, N, 3, Math.max(1, Math.round(hw * 0.08)), 1), span = Math.max(24, Math.round(L * 0.12)), hue = new Float32Array(N * M * 3);
    for (let j = 0; j < M * 3; j++) {
      const at = (k: number) => slow[Math.min(N - 1, Math.max(0, k)) * M * 3 + j];
      let sum = 0;
      for (let k = -span; k <= span; k++) sum += at(k);
      for (let k = 0; k < N; k++) { hue[k * M * 3 + j] = sum; sum += at(k + span + 1) - at(k - span); }
    }
    for (let o = 0; o < T.length; o += 3) {
      const r = hue[o], q = hue[o + 1], b = hue[o + 2], uu = r * r + q * q + b * b;
      if (uu < 1e-8) continue;
      const a = Math.max(0, (T[o] * r + T[o + 1] * q + T[o + 2] * b) / uu);
      for (let c = 0; c < 3; c++) T[o + c] = 0.4 * T[o + c] + 0.6 * a * hue[o + c];
    }
    // Beyond its ends the streak goes on only while its cross profile stays the same
    const gate = new Float32Array(N).fill(1);
    for (const [from, sg] of [[first, -1], [last, 1]]) {
      const ref = new Float32Array(M * 3), near = Math.max(4, Math.round(hw));
      for (let i = 0; i < near; i++) for (let o = 0; o < M * 3; o++) ref[o] += T[Math.min(N - 1, Math.max(0, from - sg * i)) * M * 3 + o] / near;
      let rr = 1e-9, go = 1;
      for (const e of ref) rr += e * e;
      for (let k = from + sg; k >= 0 && k < N; k += sg) {
        let a = 0, b = 1e-9;
        for (let o = 0; o < M * 3; o++) { const e = T[k * M * 3 + o]; a += e * ref[o]; b += e * e; }
        go = Math.min(go, smooth(0.6, 0.85, a / Math.sqrt(rr * b)) * (1 - smooth(1.2, 2, a / rr)));
        gate[k] = go * smooth(0, Math.min(end, hw), sg < 0 ? k : N - 1 - k);
      }
    }
    const ease = boxBlur(gate, N, 1, 1, Math.max(2, Math.round(hw * 0.2)), 2);
    const low = boxBlur(d, w, h, 3, 1, 1), fill = low.slice(), m = new Float32Array(w * h), glow = [0, 0, 0], mid = (Math.min(h - 1, Math.max(0, (ay - y0) | 0)) * w + Math.min(w - 1, Math.max(0, (ax - x0) | 0))) * 3, core = Math.min(d[mid], d[mid + 1], d[mid + 2]);
    // A lamp glows by itself: nothing gets darker than it is at the same distance to its other sides. Only what falls evenly from
    // the lamp outwards is glow, a bright thing further away is not
    const R = Math.ceil(hw * 5 + Math.max(W, H) * 0.12) + 2, halo = new Float32Array(op.lit ? R * 3 : 0);
    let size0 = 0, calm = 0; // where the lamp itself ends; how far the glow around it can be trusted in place of the white
    if (op.lit) {
      const wide = boxBlur(d, w, h, 3, 2, 2);
      for (let r = 0; r < R; r++) for (let c = 0; c < 3; c++) {
        let n = 0;
        for (const b of [0.7, 1.05, 1.57, -0.7, -1.05, -1.57]) {
          const cx = Math.cos(b) * r, sx = Math.sin(b) * r, X = Math.round(ax + dx * cx - dy * sx - x0), Y = Math.round(ay + dy * cx + dx * sx - y0);
          if (X >= 0 && Y >= 0 && X < w && Y < h) v[n++] = wide[(Y * w + X) * 3 + c];
        }
        const e = n > 2 ? v.subarray(0, n).sort()[n >> 2] : r ? halo[r * 3 - 3 + c] * 0.98 : 0; // beyond the edge of the photo it fades out, without a step
        halo[r * 3 + c] = r ? Math.min(halo[r * 3 - 3 + c], e) : e;
      }
      while (size0 < R - 1 && Math.min(halo[size0 * 3], halo[size0 * 3 + 1], halo[size0 * 3 + 2]) > core * 0.8) size0++;
      const ring = Math.min(R - 1, size0 * 2) * 3;
      calm = op.fan && op.fan[0] !== op.fan[1] ? 0 : size0 > Math.max(W, H) * 0.02 ? 1 : smooth(0.32, 0.5, Math.min(halo[ring], halo[ring + 1], halo[ring + 2]) / core);
      halo.set(boxBlur(halo, R, 1, 3, Math.max(2, Math.round(hw * 0.2)), 2));
    }
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const px = x + x0 + 0.5 - ax, py = y + y0 + 0.5 - ay, t = px * dx + py * dy, s = -px * dy + py * dx, lane = s / fan(t);
      if (lane <= jl - half || lane >= jr - half || t < -end || t > L + end) continue;
      const i = y * w + x, k = Math.min(N - 1.001, Math.max(0, t + end)), k0 = k | 0, fk = k - k0, j = Math.min(M - 1.001, lane + half), j0 = j | 0, fj = j - j0, o = (k0 * M + j0) * 3;
      if (op.lit) {
        const r = Math.hypot(t, s), hold = 1 - smooth(Math.max(hw, size0) * 2, Math.max(hw * 5, size0 * 3), r), q = Math.min(R - 2, r | 0), u = Math.min(1, r - q);
        for (let c = 0; c < 3; c++) glow[c] = hold ? hold * (halo[q * 3 + c] * (1 - u) + halo[q * 3 + 3 + c] * u) : 0;
      }
      const aside = op.lit ? 1 - smooth(0.7, 1.1, Math.atan2(Math.abs(s), t)) * (1 - smooth(hw * 0.8, hw * 1.6, Math.hypot(t, s))) : 1; // right beside the lamp there is no streak yet
      const disc = op.lit && Math.hypot(t, s) < hw * 1.2 ? 1 - smooth(core * 0.93, core * 0.98, Math.min(d[i * 3], d[i * 3 + 1], d[i * 3 + 2])) : 1; // the lamp itself stays
      const a = disc * aside * ease[k0] * (g.grip ? g.grip[k0] : 1), white = smooth(0.5, 0.9, Math.min(d[i * 3], d[i * 3 + 1], d[i * 3 + 2])), S = [0, 0, 0];
      const far = Math.hypot(t, s), out = far / Math.max(2, size0);
      const stub = calm && t > 0 && out < 1.75 ? calm * smooth(0.98, 1.12, out) * (1 - smooth(1.45, 1.75, out)) * (1 - smooth(hw * 0.7, hw * 1.2, Math.abs(s))) * (1 - smooth(0.45, 0.85, Math.atan2(Math.abs(s), t))) * smooth(0.45, 0.8, Math.min(d[i * 3], d[i * 3 + 1], d[i * 3 + 2])) : 0;
      let own = 0;
      for (let c = 0; c < 3; c++) {
        S[c] = (T[o + c] * (1 - fj) + T[o + 3 + c] * fj) * (1 - fk) + (T[o + M * 3 + c] * (1 - fj) + T[o + M * 3 + 3 + c] * fj) * fk;
        own = Math.max(own, d[i * 3 + c] - S[c]);
      }
      m[i] = 1;
      for (let c = 0; c < 3; c++) {
        const I = d[i * 3 + c], f = S[c] * a * (1 - (op.lit ? smooth(0.9, 0.99, Math.min(d[i * 3], d[i * 3 + 1], d[i * 3 + 2])) : Math.max(smooth(0.75, 0.98, I) * smooth(0.15, 0.5, I - S[c]), white * smooth(0.15, 0.5, own))));
        fill[i * 3 + c] = low[i * 3 + c] - (op.lit ? Math.min(f, Math.max(0, low[i * 3 + c] - glow[c])) : f);
        // White places of the streak right at the lamp: nothing is left to measure there, only the glow around tells what belongs
        if (stub) fill[i * 3 + c] -= stub * Math.max(0, fill[i * 3 + c] - glow[c]);
      }
    }
    if (op.fan) {
      if (this.evenOut({ ax, ay, dx, dy, L, x0, y0, w, h, hw, fan }, low, fill, m)) this.evened.add(op);
      else if (op.plain) {
        const flat = { ...op, ...op.plain, fan: undefined, plain: undefined };
        this.line(flat);
        this.tints.set(op, this.tints.get(flat) ?? this.tints.get(op)!);
        return;
      }
    }
    this.write(x0, y0, w, h, m, fill, low, () => 1, -1);
  }

  /** A streak of the sun over an even sky: whatever is brighter than both sides at the same distance from the sun is the streak, up to its last
   *  faint edge and down to the white place itself. Where the sky is not even the usual measure in `fill` stays. */
  private evenOut(g: { ax: number; ay: number; dx: number; dy: number; L: number; x0: number; y0: number; w: number; h: number; hw: number; fan: (t: number) => number }, low: Float32Array, fill: Float32Array, m: Float32Array, scale = 0, whole = 1): boolean {
    const { ax, ay, dx, dy, x0, y0, w, h, hw, fan } = g, U = 48, M = 2 * U + 1, edge = 2.8, far = 4.6; // lanes: `far` half widths to both sides, the streak ends at `edge`
    const R = Math.ceil(Math.hypot(w, h)), wide = (r: number) => Math.max(4, Math.min(hw, 0.02 * Math.max(this.cur.w, this.cur.h)) * 1.25 * fan(r) * (scale || 1)), P = new Float32Array(R * M * 3).fill(NaN), turn = (r: number, j: number) => Math.max(-1.3, Math.min(1.3, (((j - U) / U) * far * wide(r)) / Math.max(1, r)));
    for (let r = 1; r < R; r++) for (let j = 0; j < M; j++) {
      const a = turn(r, j), cx = Math.cos(a) * r, sx = Math.sin(a) * r, x = (ax + dx * cx - dy * sx - x0) | 0, y = (ay + dy * cx + dx * sx - y0) | 0;
      if (x < 0 || y < 0 || x >= w || y >= h) continue;
      for (let c = 0; c < 3; c++) P[(r * M + j) * 3 + c] = low[(y * w + x) * 3 + c];
    }
    const v = new Float32Array(400), mid = (n: number, q = 0.5) => v.subarray(0, n).sort()[Math.floor(n * q)];
    // Light of a lane over a short way, and how even it is there
    const Q = new Float32Array(P.length), gap = 3, bad = new Float32Array(R * 2), lanes = (from: number, to: number) => Array.from({ length: M }, (_, j) => j).filter((j) => Math.abs((j - U) / U) * far >= from && Math.abs((j - U) / U) * far <= to);
    const beside = lanes(edge, far);
    for (let r = 1; r < R; r += gap) {
      const reach = Math.round(Math.min(24, 3 + r * 0.05));
      for (let j = 0; j < M; j++) for (let c = 0; c < 3; c++) {
        let n = 0;
        for (let k = -reach; k <= reach; k++) { const e = P[((r + k) * M + j) * 3 + c]; if (r + k > 0 && r + k < R && !Number.isNaN(e)) v[n++] = e; }
        Q[(r * M + j) * 3 + c] = n > reach ? mid(n) : NaN;
      }
      for (const sg of [0, 1]) {
        let n = 0;
        for (const j of beside) if (j > U === !!sg) for (let k = -reach; k <= reach; k += 2) { const y = (d: number) => (r + k + d > 0 && r + k + d < R ? P[((r + k + d) * M + j) * 3 + 1] : NaN), e = y(0), q = (y(-5) + y(5)) / 2; if (!Number.isNaN(e + q) && n < 400) v[n++] = Math.abs(e - q) / (q + 0.02); }
        bad[r * 2 + sg] = n > 12 ? mid(n, 0.65) : 1;
      }
    }
    const E = new Float32Array(P.length), B = new Float32Array(P.length), sure = new Float32Array(R), rowsN = Math.ceil((R - 1) / gap), trust = new Float32Array(rowsN * 3), lines = new Array<number[] | undefined>(rowsN * 3);
    for (let r = 1; r < R; r += gap) {
      // The sky at both sides, as a line across; where only one side is sky, that one
      const fits = (use: number[], flat: boolean) => {
        const line: number[] = [];
        let off = 0;
        for (let c = 0; c < 3; c++) {
          let n = 0, sx = 0, sy = 0, sxx = 0, sxy = 0, o = 0;
          for (const j of use) { const e = Q[(r * M + j) * 3 + c], x = (j - U) / U; if (Number.isNaN(e)) continue; n++; sx += x; sy += e; sxx += x * x; sxy += x * e; }
          if (n < use.length * 0.6) return null;
          const k = flat ? 0 : (n * sxy - sx * sy) / (n * sxx - sx * sx), b = (sy - k * sx) / n;
          for (const j of use) { const e = Q[(r * M + j) * 3 + c]; if (!Number.isNaN(e)) o += Math.abs(e - b - (k * (j - U)) / U) / n; }
          off = Math.max(off, o / (b + 0.02));
          line.push(b, k);
        }
        return { line, ok: (1 - smooth(0.06, 0.14, off)) * (1 - smooth(0.07, 0.18, Math.max(...[0, 1].filter((g) => use.some((j) => j > U === !!g)).map((g) => bad[r * 2 + g])))) };
      };
      [fits(beside, false), fits(beside.filter((j) => j < U), true), fits(beside.filter((j) => j > U), true)].forEach((fit, way) => {
        if (!fit) return;
        let ok = fit.ok;
        if (way) {
          // The other side is brighter: that is the sun itself or a cloud, not a streak
          const other = beside.filter((j) => j > U === (way === 1)).map((j) => Q[(r * M + j) * 3 + 1]).filter((e) => !Number.isNaN(e)).sort((a, b) => a - b);
          if (other.length) ok *= 1 - smooth(0.08, 0.25, other[Math.floor(other.length * 0.7)] / (fit.line[0] + 0.02) - 1);
        }
        trust[((r - 1) / gap) * 3 + way] = ok;
        lines[((r - 1) / gap) * 3 + way] = fit.line;
      });
    }
    // At the edge of the photo the sides end before the streak does: there they go on as they were
    for (let i = 1; i < rowsN; i++) for (let way = 0; way < 3; way++) if (!lines[i * 3 + way] && lines[i * 3 - 3 + way] && !Number.isNaN(Q[((1 + i * gap) * M + U) * 3])) { lines[i * 3 + way] = lines[i * 3 - 3 + way]; trust[i * 3 + way] = trust[i * 3 - 3 + way] * 0.98; }
    // One way of measuring for a good stretch: from place to place it must not jump
    const kept = new Float32Array(rowsN * 3);
    for (let way = 0; way < 3; way++) {
      const one = boxBlur(Float32Array.from({ length: rowsN }, (_, i) => trust[i * 3 + way]), rowsN, 1, 1, 5, 2);
      for (let i = 0; i < rowsN; i++) kept[i * 3 + way] = lines[i * 3 + way] ? Math.min(one[i], trust[i * 3 + way] * 2) ** 3 * (way ? 0.3 : 1) : 0;
    }
    for (let i = 0; i < rowsN; i++) {
      const r = 1 + i * gap, sum = kept[i * 3] + kept[i * 3 + 1] + kept[i * 3 + 2];
      if (sum < 1e-4) continue;
      for (let way = 0; way < 3; way++) {
        const share = kept[i * 3 + way] / sum, line = lines[i * 3 + way];
        if (!share || !line) continue;
        sure[r] += share * trust[i * 3 + way];
        for (let c = 0; c < 3; c++) {
          const row = Array.from({ length: M }, (_, j) => {
            const u = (Math.abs(j - U) / U) * far, base = line[c * 2] + (line[c * 2 + 1] * (j - U)) / U, e = Q[(r * M + j) * 3 + c] - base;
            B[(r * M + j) * 3 + c] += base * share;
            return Number.isNaN(e) ? 0 : Math.max(0, e) * (1 - smooth(edge * 0.8, edge * 1.1, u));
          });
          // On the side that is no sky the streak ends where it stops falling
          if (way) for (let j = 1; j <= U; j++) { const o = way === 1 ? U + j : U - j, p = way === 1 ? o - 1 : o + 1; row[o] = Math.min(row[o], row[p]); }
          row.forEach((e, j) => (E[(r * M + j) * 3 + c] += e * share));
        }
      }
    }
    for (let r = 1; r < R; r += gap) sure[r] *= 1 - smooth(1, 1.15, r / g.L);
    // Only as much as the streak has over a long stretch: a cloud on its way is not part of it
    let seen = 0, good = 0;
    const long = E.slice();
    for (let i = 0; i < rowsN; i++) {
      const r = 1 + i * gap, reach = Math.round(Math.min(0.08 * Math.max(this.cur.w, this.cur.h), r * 0.4) / gap);
      if (Number.isNaN(Q[(r * M + U) * 3]) || r > g.L) continue;
      if (Q[(r * M + U) * 3 + 1] < 0.95 || B[(r * M + U) * 3 + 1] < 0.9) { seen++; good += sure[r]; }
      for (let j = 0; j < M; j++) for (let c = 0; c < 3; c++) {
        let n = 0;
        for (let k = -reach; k <= reach; k++) { const q = 1 + (i + k) * gap; if (i + k >= 0 && i + k < rowsN && sure[q] > 0.4 && n < 400) v[n++] = E[(q * M + j) * 3 + c]; }
        if (n > 4) long[(r * M + j) * 3 + c] = Math.min(long[(r * M + j) * 3 + c], 1.35 * mid(n));
      }
    }
    E.set(long);
    const share = smooth(0.6, 0.67, good / Math.max(1, seen)) * whole;
    if (!share) return false; // too many clouds or things along the way: the usual measure stays
    // Over a roof, a tree or a cloud the streak goes on between the places where it was measured
    const known = Float32Array.from(sure);
    for (let i = 0, a = -1; i < rowsN; i++) {
      const r = 1 + i * gap;
      if (sure[r] > 0.8) { a = i; continue; }
      let b = i + 1;
      while (b < rowsN && known[1 + b * gap] <= 0.8) b++;
      const f = a < 0 || b >= rowsN ? 0 : (i - a) / (b - a), fall = a < 0 || b < rowsN ? 1 : ((1 + a * gap) / r) ** 1.5;
      for (let o = 0; o < M * 3; o++) {
        const p = a < 0 ? 0 : long[(1 + a * gap) * M * 3 + o], n = b < rowsN ? long[(1 + b * gap) * M * 3 + o] : p;
        E[r * M * 3 + o] = E[r * M * 3 + o] * known[r] + (p * (1 - f) + n * f) * fall * (1 - known[r]);
      }
    }
    for (let r = 1; r < R; r += gap) sure[r] = share * (1 - smooth(1, 1.15, r / g.L));
    for (let r = 1; r < R; r++) { const a = 1 + Math.floor((r - 1) / gap) * gap, b = Math.min(a + gap, 1 + Math.floor((R - 2) / gap) * gap), f = (r - a) / gap; if (r !== a) { sure[r] = sure[a] * (1 - f) + sure[b] * f; for (let o = 0; o < M * 3; o++) { E[r * M * 3 + o] = E[a * M * 3 + o] * (1 - f) + E[b * M * 3 + o] * f; B[r * M * 3 + o] = B[a * M * 3 + o] * (1 - f) + B[b * M * 3 + o] * f; } } }
    if (!scale) {
      // How wide it really is: the sky is then measured as near as it can be
      const all = new Float32Array(U + 1);
      for (let r = 1; r < R; r++) if (sure[r] > 0.5 * share) for (let j = 0; j < M; j++) all[Math.abs(j - U)] += E[(r * M + j) * 3 + 1] / (B[(r * M + j) * 3 + 1] + 0.02);
      const top = Math.max(...all);
      let k = all.indexOf(top);
      while (k < U && all[k] > top * 0.05) k++;
      return this.evenOut(g, low, fill, m, Math.min(1, Math.max(0.3, ((k / U) * far * 1.4) / edge)), share);
    }
    for (let r = 1; r < R; r++) { const a = 1 + Math.min(rowsN - 1, Math.floor((r - 1) / gap)) * gap; if (r !== a) known[r] = known[a]; }
    const calm = boxBlur(sure, R, 1, 1, 6, 2), sky0 = boxBlur(known, R, 1, 1, 4, 2), soft = boxBlur(E, M, R, 3, 1, 1);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const px = x + x0 + 0.5 - ax, py = y + y0 + 0.5 - ay, t = px * dx + py * dy, s = -px * dy + py * dx, r = Math.hypot(t, s), a = Math.atan2(s, t);
      if (r < 2 || r >= R - 2 || Math.abs(a) > 1.3) continue;
      const u = ((a * r) / wide(r) / far) * U + U;
      if (u < 0 || u >= M - 1) continue;
      const i = (y * w + x) * 3, r0 = r | 0, fr = r - r0, j0 = u | 0, fj = u - j0, o = (r0 * M + j0) * 3, q = calm[r0];
      if (!q) continue;
      const gone = smooth(0.6, 0.85, Math.min(low[i], low[i + 1], low[i + 2])) * smooth(0.02, 0.1, soft[o]) * (1 - smooth(edge * 0.8, edge * 1.1, (Math.abs(u - U) / U) * far)) * sky0[r0];
      const e = [0, 1, 2].map((c) => (soft[o + c] * (1 - fj) + soft[o + 3 + c] * fj) * (1 - fr) + (soft[o + M * 3 + c] * (1 - fj) + soft[o + M * 3 + 3 + c] * fj) * fr);
      const now = e.map((l, c) => {
        const clear = Math.max(low[i + c] * 0.2, low[i + c] - l) * sky0[r0] + Math.min(low[i + c], fill[i + c]) * (1 - sky0[r0]); // over a thing it stays as the usual measure has it
        // A white place of the streak holds no light of its own to measure: there it is the sky of both sides
        return clear * (1 - gone) + B[o + c] * gone;
      });
      // Where a good part of it is still there the usual measure may have found more, but nothing gets darker than the sky at both sides
      const sky = lum(B, o), rest = smooth(0.06, 0.2, (0.2126 * now[0] + 0.7152 * now[1] + 0.0722 * now[2] - sky) / (sky + 0.02)) * smooth(0, 0.3, sky0[r0]);
      for (let c = 0; c < 3; c++) {
        const less = Math.max(Math.min(now[c], fill[i + c]), Math.min(now[c], B[o + c] * 0.97));
        fill[i + c] += (now[c] + (less - now[c]) * rest - fill[i + c]) * q;
      }
      m[i / 3] = 1;
    }
    return true;
  }

  /** A streak of the sun: what is taken away changes smoothly, so the full-size photo keeps its own detail */
  private ray(op: Extract<EraseOp, { kind: 'ray' }>) {
    const { w: W, h: H, d } = this.cur, out = withoutRay(this.cur, op).d;
    let x0 = W, y0 = H, x1 = -1, y1 = -1;
    for (let i = 0; i < W * H; i++) if (Math.abs(out[i * 3] - d[i * 3]) + Math.abs(out[i * 3 + 1] - d[i * 3 + 1]) + Math.abs(out[i * 3 + 2] - d[i * 3 + 2]) > 1e-4) { const x = i % W, y = (i / W) | 0; x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
    if (x1 < 0) return;
    const w = x1 - x0 + 1, h = y1 - y0 + 1, fill = new Float32Array(w * h * 3), m = new Float32Array(w * h).fill(1);
    for (let y = 0; y < h; y++) fill.set(out.subarray(((y + y0) * W + x0) * 3, ((y + y0) * W + x0 + w) * 3), y * w * 3);
    // Where the user erased something, as little of the photo may come back as before
    const loose = m.map((_, i) => { const o = ((((i / w) | 0) + y0) * W + (i % w) + x0) * 4, A = this.fill[o + 3]; return 1 - A + this.low[o + 3] * A; });
    this.write(x0, y0, w, h, m, fill, this.crop(x0, y0, w, h), (i) => loose[i], -1);
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) for (let c = 0; c < 3; c++) this.low[(y * W + x) * 4 + c] = this.src.d[(y * W + x) * 3 + c];
    // The maps are read between their pixels: just outside the box they need the photo as well, or its border shows as a thin line
    for (let y = Math.max(0, y0 - 2); y < Math.min(H, y1 + 3); y++)
      for (let x = Math.max(0, x0 - 2); x < Math.min(W, x1 + 3); x++) {
        const j = y * W + x;
        if (this.fill[j * 4 + 3] < 0.01) for (let c = 0; c < 3; c++) this.fill[j * 4 + c] = this.low[j * 4 + c] = d[j * 3 + c];
      }
  }

  /** Brush: recoverable flare is subtracted (detail under it survives); clipped pixels are synthesised from patches. */
  private brush(op: Extract<EraseOp, { kind: 'brush' }>) {
    const { w: W, h: H } = this.cur;
    const r = Math.max(2, op.r * Math.max(W, H));
    const pts = toPoints(op.pts, W, H);
    const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
    const pad = Math.ceil(r + Math.max(16, r * 1.4));
    const x0 = Math.max(0, Math.floor(Math.min(...xs) - pad)), y0 = Math.max(0, Math.floor(Math.min(...ys) - pad));
    const w = Math.min(W, Math.ceil(Math.max(...xs) + pad)) - x0, h = Math.min(H, Math.ceil(Math.max(...ys) + pad)) - y0;
    if (w < 8 || h < 8) return;
    const d = this.crop(x0, y0, w, h);
    const dist = strokeDistance(pts, x0, y0, w, h);
    const m = new Float32Array(w * h), hole = new Uint8Array(w * h);
    for (let i = 0; i < m.length; i++) {
      m[i] = 1 - smooth(0.7, 1, dist[i] / r);
      hole[i] = dist[i] < r ? 1 : 0;
    }
    const smoothSrc = boxBlur(d, w, h, 3, 2, 2);
    for (let i = 0; i < hole.length; i++) if (hole[i]) smoothSrc.set(d.subarray(i * 3, i * 3 + 3), i * 3);
    const mem = membrane(smoothSrc, w, h, hole);
    const low = boxBlur(d, w, h, 3, 1, 1);
    const sat = new Float32Array(w * h);
    let clipped = 0;
    for (let i = 0; i < sat.length; i++) if (hole[i]) {
      const v = Math.max(d[i * 3], d[i * 3 + 1], d[i * 3 + 2]);
      sat[i] = smooth(0.72, 0.93, v);
      if (sat[i] > 0.5) clipped++;
    }
    // Light of the spot = spatial median of (pixel - expected background): keeps the shape of the spot, ignores small
    // objects under it. What is left after subtracting it is the real scene.
    const fill = mem.slice(), keep = new Float32Array(w * h);
    const reach = Math.max(3, r * 0.34), taps: [number, number][] = [];
    for (let j = -3; j <= 3; j++) for (let i = -3; i <= 3; i++) if (i * i + j * j <= 10) taps.push([Math.round((i / 3) * reach), Math.round((j / 3) * reach)]);
    const v = new Float32Array(taps.length), F = new Float32Array(w * h * 3), rim = Math.max(3, Math.round(r * 0.09));
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x++) {
        const i = y * w + x;
        if (!hole[i]) continue;
        for (let c = 0; c < 3; c++) {
          let n = 0;
          for (const [ox, oy] of taps) {
            const q = Math.min(h - 1, Math.max(0, y + oy)) * w + Math.min(w - 1, Math.max(0, x + ox));
            if (hole[q]) v[n++] = low[q * 3 + c] - mem[q * 3 + c];
          }
          F[i * 3 + c] = Math.max(0, v.subarray(0, n).sort()[n >> 1]);
        }
      }
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x++) {
        const i = y * w + x;
        if (!hole[i]) continue;
        let res = 0, amp = 1e-5;
        const R = [0, 0, 0];
        for (let c = 0; c < 3; c++) {
          R[c] = low[i * 3 + c] - F[i * 3 + c] - mem[i * 3 + c];
          res += Math.max(0, R[c]);
          amp += F[i * 3 + c] + mem[i * 3 + c] * 0.6;
        }
        // The rim of the spot is a mixed zone where the light layer jumps: nothing there can be trusted as scene detail
        let lo = Infinity, hi = 0;
        for (const [ox, oy] of [[0, 0], [rim, 0], [-rim, 0], [0, rim], [0, -rim], [rim, rim], [-rim, rim], [rim, -rim], [-rim, -rim]]) {
          const q = Math.min(h - 1, Math.max(0, y + oy)) * w + Math.min(w - 1, Math.max(0, x + ox));
          const f = hole[q] ? lum(F, q * 3) : 0;
          lo = Math.min(lo, f);
          hi = Math.max(hi, f);
        }
        const steady = 1 - smooth(0.15, 0.4, (hi - lo) / (hi + lum(mem, i * 3) * 0.4 + 1e-5));
        keep[i] = smooth(0.35, 0.8, res / amp) * (1 - sat[i]) * steady;
        for (let c = 0; c < 3; c++) fill[i * 3 + c] = Math.min(low[i * 3 + c], Math.max(0, mem[i * 3 + c] + R[c] * keep[i]));
      }
    const satW = clipped > 4 ? boxBlur(sat, w, h, 1, Math.max(1, r * 0.12), 2).map((v) => Math.min(1, v * 1.8)) : null;
    if (satW) {
      const k = Math.min(1, 210 / Math.max(w, h));
      const sw = Math.max(8, Math.round(w * k)), sh = Math.max(8, Math.round(h * k));
      const c = new Float32Array(sw * sh * 3), init = new Float32Array(sw * sh * 3), hm = new Uint8Array(sw * sh);
      const forb = this.forbidden();
      this.usedMask = true;
      for (let y = 0; y < sh; y++)
        for (let x = 0; x < sw; x++) {
          const i = Math.min(h - 1, ((y + 0.5) / k) | 0) * w + Math.min(w - 1, ((x + 0.5) / k) | 0), o = y * sw + x;
          for (let q = 0; q < 3; q++) {
            c[o * 3 + q] = Math.sqrt(d[i * 3 + q]);
            init[o * 3 + q] = Math.sqrt(mem[i * 3 + q]);
          }
          const g = (((i / w) | 0) + y0) * W + (i % w) + x0;
          hm[o] = hole[i] || (forb && forb[g] > 64) ? 1 : 0;
        }
      const res = patchFill({ w: sw, h: sh, d: c }, hm, init);
      for (let y = 0; y < h; y++)
        for (let x = 0; x < w; x++) {
          const i = y * w + x;
          if (!hole[i]) continue;
          const o = Math.min(sh - 1, (y * k) | 0) * sw + Math.min(sw - 1, (x * k) | 0);
          for (let q = 0; q < 3; q++) fill[i * 3 + q] = fill[i * 3 + q] * (1 - satW[i]) + res[o * 3 + q] ** 2 * satW[i];
        }
    }
    const tau = this.texture(d, low, (i) => !hole[i] && dist[i] < r * 2);
    this.write(x0, y0, w, h, m, fill, low, (i) => tau * (1 - 0.9 * (satW?.[i] ?? 0)) + keep[i] * 0.2);
  }

  /** Closes the automatic cleaning: thin rests, the veil around the streaks and the noise they left, for all of them at once. */
  private *haze(quick = false): Generator<void, () => void> {
    const { w, h } = this.cur, start = this.starts.at(-1), was = start?.d ?? this.src.d;
    const r = yield* settle({ w, h, d: was }, this.cur.d, this.done.slice(start?.n ?? 0).filter((o) => o.kind === 'line').map((o) => (this.evened.has(o) ? o : { ...o, fan: undefined })), quick);
    return () => {
      for (let i = 0; i < w * h; i++) {
        const own = start?.own[i * 2] ?? 0, a = r.cover[i], A = own > 0.01 ? 1 : a; // where the user erased something nothing of the photo may come back
        for (let c = 0; c < 3; c++) {
          this.cur.d[i * 3 + c] = was[i * 3 + c] * (1 - a) + r.d[i * 3 + c] * a;
          this.fill[i * 4 + c] = A > a ? this.cur.d[i * 3 + c] : r.d[i * 3 + c];
          this.low[i * 4 + c] = this.src.d[i * 3 + c];
        }
        this.fill[i * 4 + 3] = A;
        this.low[i * 4 + 3] = own > 0.01 ? r.loose[i] * (1 - own) + Math.min(r.loose[i], start!.own[i * 2 + 1]) * own : r.loose[i];
      }
    };
  }

  /** The mint copy of a lamp: its light has one colour, so at every place just as much of it goes as makes the colour like that around it. */
  /** The light the viewfinder took away as well */
  private smear(op: Extract<EraseOp, { kind: 'smear' }>) {
    const { w, h } = this.cur, f = smearLight(this.cur, op.th, op.far, op.star);
    if (!f) return;
    const { d } = this.cur, clean = without(d, f);
    this.before[this.before.length - 1] = { x0: 0, y0: 0, w, h, cur: d.slice(), fill: this.fill.slice(), low: this.low.slice() };
    for (let i = 0; i < w * h; i++) if (f[i * 3] + f[i * 3 + 1] + f[i * 3 + 2] > 1e-5) {
      // Fine detail of the photo stays as it is, but where an earlier stroke held it back it stays held back
      const a = this.fill[i * 4 + 3];
      this.low[i * 4 + 3] = 1 - a + a * this.low[i * 4 + 3];
      this.fill[i * 4 + 3] = 1;
      for (let c = 0; c < 3; c++) {
        this.low[i * 4 + c] = this.src.d[i * 3 + c];
        this.fill[i * 4 + c] = d[i * 3 + c] = clean[i * 3 + c];
      }
    }
  }
  private spot(op: Extract<EraseOp, { kind: 'spot' }>) {
    const { w: W, h: H } = this.cur, r = op.r * Math.max(W, H), cx = op.at[0] * W, cy = op.at[1] * H, R = Math.ceil(op.plain ? r * 2.4 + 5 : r * 1.6);
    const x0 = Math.max(0, Math.floor(cx - R)), y0 = Math.max(0, Math.floor(cy - R)), w = Math.min(W, Math.ceil(cx + R)) - x0, h = Math.min(H, Math.ceil(cy + R)) - y0;
    if (w < 6 || h < 6) return;
    if (op.plain) {
      const d = this.crop(x0, y0, w, h), light = speckLight({ w, h, d }, [{ x: cx - x0, y: cy - y0, r, up: 0, green: false }]), fill = d.map((v, i) => v - light[i]), lit = (i: number) => light[i * 3] + light[i * 3 + 1] + light[i * 3 + 2] > 0;
      const loose = Float32Array.from({ length: w * h }, (_, i) => { const o = ((((i / w) | 0) + y0) * W + (i % w) + x0) * 4, A = this.fill[o + 3]; return 1 - A + this.low[o + 3] * A; });
      // The whole box is written, so that no edge of the map lies beside the speck: the maps are read between their pixels
      this.write(x0, y0, w, h, new Float32Array(w * h).fill(1), fill, d, (i) => (lit(i) ? Math.min(loose[i], 0.0006 + 0.05 * lum(fill, i * 3)) : loose[i]));
      return;
    }
    const d = this.crop(x0, y0, w, h), ring: number[][] = [[]], core = [0, 0, 0], back = [0, 0, 0];
    let n = 0, m0 = 0;
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const o = (y * w + x) * 3, q = Math.hypot(x + x0 + 0.5 - cx, y + y0 + 0.5 - cy) / r;
      if (q > 1.05) { ring[0].push((d[o + 1] + 0.001) / (d[o] + 0.001)); for (let c = 0; c < 3; c++) back[c] += d[o + c]; m0++; }
      if (q < 0.35) { for (let c = 0; c < 3; c++) core[c] += d[o + c]; n++; }
    }
    if (!n || m0 < 8) return;
    const [g] = ring.map((l) => l.sort((p, q) => p - q)[l.length >> 1]), u = core.map((v, c) => Math.max(0, v / n - (back[c] / m0) * 0.5)), top = Math.max(u[1], 1e-6);
    for (let c = 0; c < 3; c++) u[c] /= top;
    const low = boxBlur(d, w, h, 3, 1, 1), n1 = w * h, a = new Float32Array(n1), fill = d.slice(), m = new Float32Array(n1), hit = new Float32Array(n1);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const i = y * w + x, o = i * 3, edge = 1 - smooth(0.85, 1.3, Math.hypot(x + x0 + 0.5 - cx, y + y0 + 0.5 - cy) / r);
      a[i] = edge * Math.max(0, (low[o + 1] - 1.05 * g * low[o]) / Math.max(0.2, 1 - g * u[0]));
      m[i] = edge > 0 ? 1 : 0;
      hit[i] = edge * smooth(0.12, 0.3, a[i] / (low[o + 1] + 1e-4));
      for (let c = 0; c < 3; c++) fill[o + c] = Math.max(d[o + c] * 0.3, d[o + c] - a[i] * u[c]);
    }
    // In the middle hardly anything of the scene is left under the light: the level and colour come from around, the fine relief stays
    const lost = boxBlur(hit, w, h, 1, 1, 2).map((v) => Math.min(1, v * 1.8)), under = new Float32Array(n1 * 3), have = new Float32Array(n1);
    for (let s = Math.max(1, r * 0.12); s < r * 1.6; s *= 1.7) { // the nearest clean pixels first (dark ones count more: light must not leak in), farther ones only where there are none
      const N = new Float32Array(n1), V = new Float32Array(n1 * 3);
      for (let i = 0; i < n1; i++) { N[i] = (1 - lost[i]) ** 4 / (lum(fill, i * 3) + 0.03); for (let c = 0; c < 3; c++) V[i * 3 + c] = fill[i * 3 + c] * N[i]; }
      const bn = boxBlur(N, w, h, 1, s, 3), bv = boxBlur(V, w, h, 3, s, 3);
      for (let i = 0; i < n1; i++) { const k = (1 - have[i]) * smooth(0.4, 6, bn[i]); if (k > 0) { have[i] += k; for (let c = 0; c < 3; c++) under[i * 3 + c] += (bv[i * 3 + c] / bn[i]) * k; } }
    }
    const wide = boxBlur(d, w, h, 3, Math.max(2, r * 0.18), 2), amp = new Float32Array(n1).fill(1);
    for (let i = 0; i < n1; i++) if (lost[i] > 0 && have[i] > 0.05) {
      const o = i * 3, relief = Math.sqrt(Math.min(1.7, Math.max(0.5, (lum(low, o) + 1e-3) / (lum(wide, o) + 1e-3))));
      amp[i] = 1 - lost[i] + lost[i] * lum(under, o) * 0.15;
      for (let c = 0; c < 3; c++) fill[o + c] += ((under[o + c] / have[i]) * relief - fill[o + c]) * lost[i];
    }
    this.write(x0, y0, w, h, m, fill, d, (i) => amp[i]);
  }

  private aiLayer(id: string, auto = false) {
    const l = this.ai(id);
    const { w, h } = this.cur;
    if (!l || l.w !== w || l.h !== h) return;
    const d = this.crop(0, 0, w, h), low = boxBlur(d, w, h, 3, 1, 1);
    const fill = new Float32Array(w * h * 3), m = new Float32Array(w * h);
    const toLin = (v: number) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
    for (let i = 0; i < m.length; i++) {
      m[i] = l.data[i * 4 + 3] / 255;
      if (m[i]) for (let c = 0; c < 3; c++) fill[i * 3 + c] = toLin(l.data[i * 4 + c] / 255);
    }
    this.write(0, 0, w, h, m, fill, low, (i) => (auto ? 0.0006 + 0.05 * lum(fill, i * 3) : 0.004)); // more would let the stripes of the streak through
  }
}
