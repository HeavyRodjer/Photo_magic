import { analyseFlare, linFromRgba, type FlareMap, type Lin } from './analysis';
import { rest } from './pace';
import { Eraser, strokeDistance, toPoints, type AiLayer } from './erase';
import { withExif } from './exif';
import { detectPeople } from './faceLock';
import { JpegStream } from './jpegStream';
import { GRADE_KEYS, withoutSmear, type Edits, type EraseOp, type Grade, type MaskOp } from './params';
import { enhance } from './enhance';
import { findGhosts } from './ghosts';
import { PhotoEngine } from './photoEngine';
import { findRays, foggy } from './rays';
import { findLit } from './lit';
import { mirrored } from './mirror';
import { lampsIn, lampsOf, smearIn, starry } from './smear';
import { findStreaks, findThreads, findWeak, StreakFinder } from './streaks';

export const PROXY = 2048;
const ANALYSIS = 1280;
const makeCanvas = (w: number, h: number) => Object.assign(document.createElement('canvas'), { width: Math.max(1, Math.round(w)), height: Math.max(1, Math.round(h)) });

export async function decode(blob: Blob): Promise<ImageBitmap> {
  return createImageBitmap(blob, { imageOrientation: 'from-image', premultiplyAlpha: 'none' });
}

/** The real type of a file: phones and messengers often give HEIC (or anything) an empty or generic one. */
export async function sniff(file: Blob): Promise<Blob> {
  const h = String.fromCharCode(...new Uint8Array(await file.slice(0, 12).arrayBuffer()));
  const type = h.startsWith('\xff\xd8') ? 'image/jpeg' : h.startsWith('\x89PNG') ? 'image/png' : h.startsWith('RIFF') && h.endsWith('WEBP') ? 'image/webp' : /^ftyp(hei|hev|mif|msf)/.test(h.slice(4)) ? 'image/heic' : file.type;
  return type === file.type ? file : new Blob([file], { type });
}

/** Browsers other than Safari cannot read HEIC: convert once on import (decoder is loaded only when needed). */
export async function readable(file: Blob): Promise<Blob> {
  try {
    (await decode(file)).close();
    return file;
  } catch (e) {
    const head = String.fromCharCode(...new Uint8Array(await file.slice(4, 12).arrayBuffer()));
    if (!/^ftyp(hei|hev|mif|msf)/.test(head)) throw e;
    const { heicTo } = await import('heic-to/csp');
    return heicTo({ blob: file, type: 'image/jpeg', quality: 0.98 });
  }
}

export type ExportFormat = 'image/jpeg' | 'image/png' | 'image/webp';
export interface ExportResult {
  blob: Blob;
  type: ExportFormat;
  w: number;
  h: number;
  /** The original camera data is in the file */
  exifKept: boolean;
  /** People could not be looked for, so only hand-painted protection was used */
  unlocked: boolean;
}

/** Tools that Face Lock holds back. */
const restores = (e: Edits) => e.flare.on || e.erase.length > 0 || e.grade.denoise > 0;

/** True when a canvas of this size really stores pixels (iOS silently returns an empty one above its limit). */
export function canvasFits(w: number, h: number): boolean {
  const c = makeCanvas(w, h);
  try {
    const x = c.getContext('2d');
    if (!x) return false;
    x.fillRect(w - 1, h - 1, 1, 1);
    return x.getImageData(w - 1, h - 1, 1, 1).data[3] === 255;
  } catch {
    return false;
  } finally {
    c.width = c.height = 0;
  }
}

/** The analysis copy: every pixel is the plain average of the pixels under it. Browsers scale in their own ways, and the search for
 *  streaks has to see the same photo in all of them. Read in strips: a whole 48 MP photo would not fit into a phone's memory. */
function shrink(bmp: ImageBitmap, max: number): HTMLCanvasElement {
  const { width: W, height: H } = bmp, k = Math.min(1, max / Math.max(W, H)), c = makeCanvas(W * k, H * k), { width: w, height: h } = c, x = c.getContext('2d', { willReadFrequently: true })!;
  const rows = 256, strip = makeCanvas(W, Math.min(rows, H)), s = strip.getContext('2d', { willReadFrequently: true })!, sum = new Float32Array(w * h * 3), part = new Float32Array(w * h);
  const col = Array.from({ length: W }, (_, i) => { const a = (i * w) / W, b = ((i + 1) * w) / W, q = Math.min(w - 1, a | 0); return [q, Math.min(1, (q + 1 - a) / (b - a))]; });
  const cols = Int32Array.from(col, (v) => v[0]), share = Float32Array.from(col, (v) => v[1]);
  for (let top = 0; top < H; top += rows) {
    const n = Math.min(rows, H - top);
    s.fillStyle = '#fff'; // transparent PNG: paper, not black
    s.fillRect(0, 0, W, n);
    s.drawImage(bmp, 0, top, W, n, 0, 0, W, n);
    const { data } = s.getImageData(0, 0, W, n);
    for (let j = 0, i = 0; j < n; j++) {
      const a = ((top + j) * h) / H, b = ((top + j + 1) * h) / H, q = Math.min(h - 1, a | 0), up = Math.min(1, (q + 1 - a) / (b - a));
      for (let u = 0; u < W; u++, i += 4) for (const [row, p] of up < 1 && q < h - 1 ? [[q, up], [q + 1, 1 - up]] : [[q, 1]]) {
        const l = share[u], o = row * w + cols[u];
        for (let m = 0; m < (l < 1 && cols[u] < w - 1 ? 2 : 1); m++) {
          const v = p * (m ? 1 - l : cols[u] < w - 1 ? l : 1), g = o + m;
          sum[g * 3] += data[i] * v; sum[g * 3 + 1] += data[i + 1] * v; sum[g * 3 + 2] += data[i + 2] * v; part[g] += v;
        }
      }
    }
  }
  strip.width = strip.height = 0;
  const out = x.createImageData(w, h);
  for (let i = 0; i < w * h; i++) { for (let q = 0; q < 3; q++) out.data[i * 4 + q] = sum[i * 3 + q] / part[i]; out.data[i * 4 + 3] = 255; }
  x.putImageData(out, 0, 0);
  return c;
}

/** One opened photo: pixels, CPU analysis, people mask, and the GPU engine that shows it. */
export class PhotoSession {
  readonly w: number;
  readonly h: number;
  readonly proxy: HTMLCanvasElement;
  readonly small: HTMLCanvasElement;
  private lin: Lin;
  private eraser: Eraser;
  private flare: FlareMap | null = null;
  private flareKey = '';
  private eraseRev = 0;
  private lastErase: Edits['erase'] = [];
  private auto: Uint8Array | null = null;
  private people: Uint8Array;
  private maskOps: MaskOp[] | null = null;
  private maskRev = 0;
  private engine: PhotoEngine | null = null;
  private pushed = { erase: -1, flare: '', mask: -1 };
  readonly ai = new Map<string, AiLayer>();
  /** The people models did not come in time once: the next press does not wait for them all over again */
  private stuck = false;
  private scan: Promise<{ faces: number; people: number }> | null = null;
  private gone = new AbortController();

  private constructor(private bmp: ImageBitmap) {
    this.w = bmp.width;
    this.h = bmp.height;
    const scaled = (max: number) => {
      const k = Math.min(1, max / Math.max(this.w, this.h));
      const c = makeCanvas(this.w * k, this.h * k);
      const x = c.getContext('2d', { willReadFrequently: false })!;
      x.imageSmoothingQuality = 'high';
      x.fillStyle = '#fff'; // transparent PNG: paper, not black
      x.fillRect(0, 0, c.width, c.height);
      x.drawImage(bmp, 0, 0, c.width, c.height);
      return c;
    };
    this.proxy = scaled(PROXY);
    this.small = shrink(bmp, ANALYSIS);
    const { width, height } = this.small;
    this.lin = linFromRgba(this.small.getContext('2d')!.getImageData(0, 0, width, height).data, width, height);
    this.people = new Uint8Array(width * height);
    this.eraser = new Eraser(this.lin, () => this.people, (id) => this.ai.get(id));
  }

  /** Redoes saved strokes in small steps, so reopening a heavily edited photo does not freeze the phone. */
  prepare(e: Edits) {
    return this.eraser.prepare((this.lastErase = e.erase));
  }

  static async open(blob: Blob, ai?: Record<string, AiLayer>) {
    const s = new PhotoSession(await decode(blob));
    for (const [k, v] of Object.entries(ai ?? {})) s.ai.set(k, v);
    return s;
  }

  /** Creates the GPU view (again after a context loss) and returns its canvas. */
  attach(): HTMLCanvasElement {
    this.engine?.dispose();
    this.engine = new PhotoEngine();
    this.engine.setSource(this.proxy, this.proxy.width, this.proxy.height);
    this.engine.setAnalysis(this.small, this.small.width, this.small.height);
    this.pushed = { erase: -1, flare: '', mask: -1 };
    return this.engine.canvas;
  }

  detach() {
    this.engine?.dispose();
    this.engine = null;
  }

  /** Everyone who needs the mask shares one scan; a failed one may be repeated. */
  findPeople(): Promise<{ faces: number; people: number }> {
    return (this.scan ??= detectPeople(this.small).then(
      (r) => {
        this.auto = r.mask;
        this.maskOps = null;
        return { faces: r.faces, people: r.people };
      },
      (e: unknown) => {
        this.scan = null;
        throw e;
      },
    ));
  }

  private updateMask(ops: MaskOp[]) {
    if (this.maskOps === ops) return;
    const { width: w, height: h } = this.small;
    const m = this.people;
    if (this.auto) m.set(this.auto);
    else m.fill(0);
    for (const op of ops) {
      const r = op.r * Math.max(w, h), pts = toPoints(op.pts, w, h);
      const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
      const x0 = Math.max(0, Math.floor(Math.min(...xs) - r)), y0 = Math.max(0, Math.floor(Math.min(...ys) - r));
      const cw = Math.min(w, Math.ceil(Math.max(...xs) + r)) - x0, ch = Math.min(h, Math.ceil(Math.max(...ys) + r)) - y0;
      if (cw <= 0 || ch <= 0) continue;
      const d = strokeDistance(pts, x0, y0, cw, ch);
      for (let y = 0; y < ch; y++)
        for (let x = 0; x < cw; x++) {
          const k = Math.min(1, Math.max(0, (1 - d[y * cw + x] / r) / 0.3)), i = (y + y0) * w + x + x0;
          m[i] = op.mode === 'add' ? Math.max(m[i], k * 255) : Math.min(m[i], (1 - k) * 255);
        }
    }
    this.maskOps = ops;
    this.maskRev++;
    if (this.eraser.maskChanged()) this.lastErase = []; // redo the strokes that borrowed texture around people
  }

  /** Brings the CPU maps up to date with the edits and uploads what changed. */
  private sync(e: Edits, engine: PhotoEngine, pushed: { erase: number; flare: string; mask: number }) {
    const { width: w, height: h } = this.small;
    this.updateMask(e.mask);
    if (e.erase !== this.lastErase) {
      this.eraser.update(e.erase);
      this.lastErase = e.erase;
      this.eraseRev++;
    }
    if (pushed.erase !== this.eraseRev) {
      engine.setErase(this.eraser.empty ? null : this.eraser.update(e.erase), w, h);
      pushed.erase = this.eraseRev;
    }
    if (pushed.mask !== this.maskRev) {
      engine.setMask(this.people, w, h);
      pushed.mask = this.maskRev;
    }
    if (e.flare.on) {
      const key = `${e.flare.threshold}|${e.flare.angle}|${this.eraseRev}`;
      if (key !== this.flareKey) {
        this.flare = analyseFlare(this.eraser.image, e.flare);
        this.flareKey = key;
        // A smeared lens draws broad streaks, and those are erased already: a few leftover "rays" there are wires and beams
        if (e.erase.some((o) => 'auto' in o && o.kind !== 'smear' && o.kind !== 'spot') && this.flare.rays.length < 6) this.flare.rays = [];
      }
      if (pushed.flare !== key) {
        engine.setFlare(this.flare, this.eraser.image);
        pushed.flare = key;
      }
    }
  }

  get flareInfo() {
    return this.flare && { lights: this.flare.lights.length, rays: this.flare.rays.length };
  }

  render(e: Edits, showMask = false) {
    if (!this.engine) return;
    this.sync(e, this.engine, this.pushed);
    this.engine.render(e, { full: [this.w, this.h], showMask });
  }

  /** 0..255 map of the detected rays and glow, for the AI mask. */
  flareMask(e: Edits): Uint8Array {
    const { width: w, height: h } = this.small;
    const map = analyseFlare(this.eraser.image, e.flare);
    const c = makeCanvas(w, h), x = c.getContext('2d')!;
    x.fillStyle = '#000';
    x.fillRect(0, 0, w, h);
    x.strokeStyle = '#fff';
    x.lineCap = 'round';
    for (const r of map.rays) {
      x.lineWidth = r.sb * 1.5;
      x.beginPath();
      x.moveTo(r.x + r.dx * r.r * 1.6, r.y + r.dy * r.r * 1.6);
      x.lineTo(r.x + r.dx * r.len, r.y + r.dy * r.len);
      x.stroke();
    }
    const d = x.getImageData(0, 0, w, h).data;
    return Uint8Array.from({ length: w * h }, (_, i) => d[i * 4]);
  }
  /** The streak under a finger as a ready eraser stroke (what is already erased is not found again). */
  streakAt(x: number, y: number) {
    const D = Math.max(this.w, this.h), gone = this.lastErase.flatMap((o) => ((o.kind === 'line' || o.kind === 'ray') && o.auto ? [{ ...o, kind: 'line' as const, w: o.kind === 'ray' ? o.w * 3 : o.w }] : []));
    // Under a streak that is gone only its faint rest can be found, and taking light away there once more leaves a stain
    const under = gone.some((o) => {
      const ax = (o.a[0] * this.w) / D, ay = (o.a[1] * this.h) / D, vx = (o.b[0] * this.w) / D - ax, vy = (o.b[1] * this.h) / D - ay, px = (x * this.w) / D - ax, py = (y * this.h) / D - ay;
      const t = Math.min(1, Math.max(0, (px * vx + py * vy) / (vx * vx + vy * vy || 1e-9)));
      return Math.hypot(px - vx * t, py - vy * t) < o.w / 2;
    });
    if (under) return null;
    const op = new StreakFinder(this.eraser.image).near(x, y);
    return op && gone.some((o) => this.alike(o, op)) ? null : op;
  }
  /** The same streak: one direction, one axis, and the second lies mostly along the first */
  private alike(p: Extract<EraseOp, { kind: 'line' }>, q: Extract<EraseOp, { kind: 'line' }>) {
    const D = Math.max(this.w, this.h), at = ([x, y]: [number, number]) => [(x * this.w) / D, (y * this.h) / D], [a, b, c, d] = [p.a, p.b, q.a, q.b].map(at);
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1e-6, ux = (b[0] - a[0]) / len, uy = (b[1] - a[1]) / len, far = Math.hypot(d[0] - c[0], d[1] - c[1]) || 1e-6;
    const mx = (c[0] + d[0]) / 2 - a[0], my = (c[1] + d[1]) / 2 - a[1], t = mx * ux + my * uy;
    return Math.abs((d[0] - c[0]) * ux + (d[1] - c[1]) * uy) > far * 0.95 && Math.abs(my * ux - mx * uy) < p.w / 2 && t > 0 && t < len;
  }
  /** Models that hang on a bad connection must not hold the button, or the queue of thumbnails, forever */
  private peopleSoon() {
    return new Promise<boolean>((r) => {
      const late = setTimeout(() => { this.stuck = true; r(false); }, this.stuck ? 10_000 : 45_000);
      void this.findPeople().catch(() => null).then(() => { clearTimeout(late); this.stuck = false; r(true); });
    });
  }
  /** Broad smear streaks of the whole photo as eraser strokes. People are found first, so that clothes are never taken for light. */
  async streaks(was: Edits) {
    const e = { ...was, erase: withoutSmear(was.erase) }, found = await this.search(e), { far } = e.flare;
    if (this.gone.signal.aborted) return found;
    // Last, what the viewfinder saw and the search did not. A photo from elsewhere is looked at in the same way when the search has found nothing
    const smear = e.flare.smear ?? (found.length || e.flare.held ? [] : smearIn(this.lin, this.people));
    const { w, h } = this.lin, D = Math.max(w, h), have = found.flatMap((o) => (o.kind === 'spot' ? [o] : [])), star = e.flare.star ?? starry(this.eraser.image, this.people), more: EraseOp[] = smear.length || star ? [{ kind: 'smear', th: smear, far, star, auto: true }] : [];
    // Copies of the lamps between the lenses need no streaks
    for (const s of mirrored(this.lin, lampsOf(this.lin))) if (this.people[(s.y | 0) * w + (s.x | 0)] < 9 && !have.some((o) => Math.hypot(o.at[0] * w - s.x, o.at[1] * h - s.y) < o.r * D + s.r)) more.push({ kind: 'spot', at: [s.x / w, s.y / h], r: s.r / D, auto: true, plain: true });
    if (!more.length) return found;
    await this.eraser.prepare((this.lastErase = [...e.erase, ...found, ...more]));
    this.eraseRev++;
    return [...found, ...more];
  }
  private async search(e: Edits) {
    await this.peopleSoon();
    this.updateMask(e.mask);
    const all = [...e.erase], finish: EraseOp = { kind: 'haze', auto: true }, tidy: EraseOp = { kind: 'haze', auto: true, quick: true };
    // Every search sees the photo as it will look: the streaks found so far are gone, with their noise
    const look = async () => { await this.eraser.prepare(all.length > e.erase.length ? [...all, tidy] : all); return this.eraser.image; };
    // Streaks prove each other: without the one the user has already tapped the rest would look like chance
    const drawn = e.erase.filter((o) => o.kind === 'line');
    // The second look finds what the brightest streaks were hiding, and where they go on
    for (let round = 0; round < 2; round++) {
      let more = await findStreaks(!round && drawn.length ? this.lin : await look(), this.people, all.slice(e.erase.length).filter((o) => o.kind === 'line'), this.gone.signal);
      if (!round) more = more.filter((o) => !drawn.some((p) => this.alike(p, o) || this.alike(o, p)));
      if (!more.length) break;
      // It has to agree with the direction of the first one
      const turn = (o: EraseOp) => (o.kind === 'line' ? Math.atan2((o.b[1] - o.a[1]) * this.h, (o.b[0] - o.a[0]) * this.w) : 0), old = all.slice(e.erase.length);
      all.push(...(round ? more.filter((o) => old.some((p) => Math.abs(Math.cos(turn(o) - turn(p))) > 0.85)) : more));
      await rest();
    }
    if (this.gone.signal.aborted || (all.length - e.erase.length > 2 && (await foggy(this.lin)))) return [];
    // Nothing in the dark: rays of the sun by day, a lamp on a bright ceiling, a day sky, a sun outside the photo
    const free = all.length === e.erase.length, rays = free && !drawn.length ? await findRays(await look(), this.people, this.gone.signal, false) : [];
    const lit = free && !rays.length ? findLit(await look(), this.people).filter((o) => !drawn.some((p) => this.alike(p, o) || this.alike(o, p))) : [];
    if (free && !drawn.length && !rays.length && !lit.length) rays.push(...(await findRays(await look(), this.people, this.gone.signal, true)));
    if (this.gone.signal.aborted) return [];
    if (rays.length) {
      all.push(...rays);
      await this.eraser.prepare(all);
      this.lastErase = all;
      this.eraseRev++;
      return rays;
    }
    if (lit.length) {
      all.push(...lit);
      all.push(...findLit(await look(), this.people, lit), finish); // what the brightest ones were hiding
    }
    else if (all.length > e.erase.length) for (const find of [findWeak, findThreads]) {
      all.push(...find(await look(), this.people, all.slice(e.erase.length).filter((o) => o.kind === 'line')));
      await rest();
    }
    if (!lit.length && all.length > e.erase.length) all.push(finish, ...findGhosts(await look(), this.people));
    await this.eraser.prepare(all);
    this.lastErase = all;
    this.eraseRev++;
    return all.slice(e.erase.length);
  }
  enhanced() {
    return enhance(this.eraser.image, lampsIn(this.lin)); // streaks are not light of the scene
  }
  /** Light and colour for the cleaning: a look or light the user has chosen stays, and a shot of the camera looks as it did in the viewfinder */
  finish(e: Edits, camera: boolean): Partial<Grade> | undefined {
    if (e.flare.wide || e.flare.tuned) return; // only searched again: its light is set already
    if (camera) return e.grade.sharp ? undefined : { sharp: this.enhanced().sharp }; // brighter shadows or more contrast would make the glow around lamps grow
    if (!e.look.id && GRADE_KEYS.every((k) => !e.grade[k])) return this.enhanced();
  }
  get peopleMask() {
    return this.people;
  }

  /** Renders the whole photo at its original resolution, tile by tile. */
  async export(e: Edits, o: { type: ExportFormat; quality: number; exif?: string; takenAt: number; onProgress?: (p: number) => void; maxSide?: number; signal?: AbortSignal; forceStream?: boolean }): Promise<ExportResult> {
    // A file must never leave before the people in it are found, however fast the export button was pressed
    const unlocked = e.lock && restores(e) && !(await this.findPeople().then(() => true, () => false));
    const k = Math.min(1, (o.maxSide ?? Infinity) / Math.max(this.w, this.h));
    const W = Math.round(this.w * k), H = Math.round(this.h * k);
    const big = !!o.forceStream || !canvasFits(W, H);
    const type: ExportFormat = big ? 'image/jpeg' : o.type;
    o.signal?.throwIfAborted();
    const eng = new PhotoEngine(), glc = eng.canvas;
    try {
      const PAD = 24;
      const max = Math.min(2048, eng.g.maxTexture);
      const tw = max - PAD * 2, th = big ? 512 : max - PAD * 2;
      eng.setAnalysis(this.small, this.small.width, this.small.height);
      const pushed = { erase: -1, flare: '', mask: -1 };
      const out = big ? null : makeCanvas(W, H), ctx = out?.getContext('2d');
      const jpg = big ? new JpegStream(W, H, o.quality * 100) : null;
      const total = Math.ceil(W / tw) * Math.ceil(H / th);
      let n = 0;
      for (let y = 0; y < H; y += th) {
        const ih = Math.min(th, H - y);
        const strip = jpg ? new Uint8Array(W * ih * 4) : null;
        for (let x = 0; x < W; x += tw) {
          const iw = Math.min(tw, W - x);
          const x0 = Math.max(0, x - PAD), y0 = Math.max(0, y - PAD), x1 = Math.min(W, x + iw + PAD), y1 = Math.min(H, y + ih + PAD);
          const cw = x1 - x0, ch = y1 - y0;
          const part = makeCanvas(cw, ch), px = part.getContext('2d')!;
          px.imageSmoothingEnabled = k < 1;
          px.imageSmoothingQuality = 'high';
          px.fillStyle = '#fff';
          px.fillRect(0, 0, cw, ch);
          px.drawImage(this.bmp, x0 / k, y0 / k, cw / k, ch / k, 0, 0, cw, ch);
          eng.setSource(part, cw, ch, [x0 / W, y0 / H, cw / W, ch / H]);
          part.width = part.height = 0;
          this.sync(e, eng, pushed);
          eng.render(e, { full: [W, H], flip: !strip });
          const { gl } = eng.g;
          if (gl.isContextLost()) throw new Error('GPU_LOST');
          if (ctx) ctx.drawImage(glc, x - x0, y - y0, iw, ih, x, y, iw, ih);
          else {
            // Unflipped render: framebuffer row 0 is the top row of the photo.
            const buf = new Uint8Array(iw * ih * 4);
            gl.readPixels(x - x0, y - y0, iw, ih, gl.RGBA, gl.UNSIGNED_BYTE, buf);
            for (let r = 0; r < ih; r++) strip!.set(buf.subarray(r * iw * 4, (r + 1) * iw * 4), (r * W + x) * 4);
          }
          o.onProgress?.(++n / total);
          await rest();
          o.signal?.throwIfAborted();
        }
        if (strip) jpg!.add(strip, ih);
      }
      let blob: Blob;
      if (jpg) blob = jpg.finish();
      else {
        blob = await new Promise<Blob>((ok, no) => out!.toBlob((b) => (b ? ok(b) : no(new Error('ENCODE'))), type, o.quality));
        out!.width = out!.height = 0;
      }
      let exifKept = false;
      if (blob.type === 'image/jpeg') ({ blob, kept: exifKept } = withExif(blob, o.exif, W, H, o.takenAt));
      return { blob, type: blob.type as ExportFormat, w: W, h: H, exifKept, unlocked };
    } finally {
      eng.dispose();
    }
  }

  async thumbnail(e: Edits): Promise<Blob> {
    if (e.lock && restores(e) && !(await this.peopleSoon())) e = { ...e, lock: false };
    return (await this.export(e, { type: 'image/jpeg', quality: 0.82, takenAt: Date.now(), maxSide: 512 })).blob;
  }

  /** Ends the search for streaks; what it returns then is not complete */
  stop() {
    this.gone.abort();
  }
  dispose() {
    this.stop();
    this.detach();
    this.bmp.close();
    this.proxy.width = this.proxy.height = this.small.width = this.small.height = 0;
  }
}
