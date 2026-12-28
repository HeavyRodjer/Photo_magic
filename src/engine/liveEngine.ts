import { Gl, type Reading, type Tex } from './gl';
import { LUT_N, lookById, lookUniforms, lutFor } from './look';
import { gradeGain } from './params';
import * as S from './shaders';
import { work, type LensJob, type LensResult } from './lens.worker';
import { GLARES, LensLight, SMALL, TILE_H, TILE_W, type Far } from './smear';

export interface LiveOptions {
  /** Crop of the video frame: x, y, w, h (0..1): aspect ratio + digital zoom */
  crop: [number, number, number, number];
  mirror: boolean;
  /** Software exposure / white balance, -100..100 */
  exposure: number;
  temp: number;
  tint: number;
  look: string | null;
  amount: number;
  /** 0 = off, else 0.85 / 0.95 / 1 */
  zebra: number;
  peaking: boolean;
  /** Streaks of a smeared lens go right here, and lamps are held back */
  clean: boolean;
}

/** 4 x 64 bins: R, G, B, luma, normalised to 0..1 */
export type Histogram = Float32Array;

/** Viewfinder renderer: the video frame goes through the same look code as the editor, in one pass. */
export class LiveEngine {
  private g: Gl;
  private vid: Tex | null = null;
  private glowA: Tex | null = null;
  private glowB: Tex | null = null;
  private small: Tex | null = null;
  private luts = new Map<string, WebGLTexture>();
  private ema: Histogram | null = null;
  private counting: Reading | null = null;
  /** The search runs in a worker; without one here */
  private worker: Worker | null = null;
  private own: LensLight | null = null;
  private lens: LensResult | null = null;
  private asked: { time: number; part: Reading | null; all: Reading | null; px: Uint8ClampedArray<ArrayBuffer> | null; whole: Uint8ClampedArray<ArrayBuffer> | null } | null = null;
  private due = 0;
  private lamps = 0;
  private last = 0;
  private streaky = false;
  /** Copies of lamps in the frame that was searched: x, y, half width, half height */
  private copies: number[] = [];
  private flat: boolean | null = null;
  private turned = false;
  /** What the search has found: the light of the lamps, and that from over the border */
  private tiles: Tex | null = null;
  private rest: Tex | null = null;
  /** This frame: small, where its lamps are, and the light to take away */
  private view: Tex | null = null;
  private spots: Tex | null = null;
  private light: Tex | null = null;
  private tiny: Tex | null = null;
  private full: Tex | null = null;
  /** Copies of 128 px: this frame, the one the streaks were found in, the one that is being searched; and their crops */
  private now: Tex | null = null;
  private ref: Tex | null = null;
  private next: Tex | null = null;
  private at: LiveOptions['crop'] = [0, 0, 1, 1];
  private nextAt: LiveOptions['crop'] = [0, 0, 1, 1];
  private move = [0, 0, 1, 1];
  private cost: Tex | null = null;
  private best: Tex | null = null;

  constructor() {
    this.g = Gl.take({ preserveDrawingBuffer: false });
    const alone = () => {
      this.worker?.terminate();
      this.worker = this.asked = null;
      this.own = new LensLight();
    };
    try {
      this.worker = new Worker(new URL('./lens.worker.ts', import.meta.url), { type: 'module' });
      this.worker.onmessage = (e: MessageEvent<LensResult>) => !this.lost && this.found(e.data);
      this.worker.onerror = alone;
    } catch {
      alone();
    }
  }
  get canvas() {
    return this.g.canvas;
  }
  get lost() {
    return this.g.gl.isContextLost();
  }

  private lut(id: string | null) {
    const d = lookById(id), k = d?.id ?? '-';
    let t = this.luts.get(k);
    if (!t) this.luts.set(k, (t = d ? this.g.lut3d(lutFor(d), LUT_N) : this.g.lut3d(new Float32Array(32), 2)));
    return t;
  }

  /** What the shot needs to look like the viewfinder */
  get seen(): { th: number[]; far: Far[]; star: number; hold: number } {
    return { th: this.lens?.th ?? [], far: this.lens?.far ?? [], star: this.lens?.star ?? 0, hold: held(this.lamps) };
  }

  /** The visible part of the frame made small */
  private shrink(dst: Tex | null, crop: LiveOptions['crop'], vw: number, vh: number) {
    const { g } = this, cw = crop[2] * vw, ch = crop[3] * vh, k = Math.min(1, SMALL / Math.max(cw, ch)), t = g.ensure(dst, Math.max(1, Math.round(cw * k)), Math.max(1, Math.round(ch * k)), false);
    g.pass(g.program('shrink', S.SHRINK), t, { uVid: this.vid!, uCrop: crop, uPx: [1 / t.w, 1 / t.h] });
    return t;
  }
  private found(r: LensResult) {
    if (r.time !== this.asked?.time) return; // too late, it was asked again
    if (this.busy) this.due = Math.max(this.due, this.last + (this.last - this.asked.time) / 2); // a slow phone rests in between: the found light goes with the picture anyway
    this.asked = null;
    this.lens = r;
    this.streaky = !!(r.px || r.tiles) && !this.turned; // from before the turn
    this.copies = this.turned ? [] : r.copies;
    if (r.px) this.rest = this.g.image(new ImageData(r.px, r.w, r.h), r.w, r.h, this.rest ?? undefined);
    if (r.tiles) this.tiles = this.g.image(new ImageData(r.tiles, TILE_W + 1, TILE_H * GLARES), TILE_W + 1, TILE_H * GLARES, this.tiles ?? undefined);
    if (!this.busy) return;
    [this.ref, this.next] = [this.next, this.ref];
    this.at = this.nextAt;
  }
  /** Something has to go where the picture goes */
  private get busy() {
    return this.streaky || this.copies.length > 0;
  }
  private ask(job: LensJob) {
    if (this.own) return this.found(work(this.own, job));
    this.worker!.postMessage(job, [job.px.buffer, ...(job.whole ? [job.whole.px.buffer] : [])]);
  }

  /** Looks for streaks beside the page, and finds out how far the picture has moved since the frame that was searched */
  private look(vw: number, vh: number, crop: LiveOptions['crop'], time: number) {
    const { g, asked } = this;
    if (this.flat !== vw > vh) {
      if (this.flat !== null) {
        this.turned = true;
        this.streaky = false;
        this.copies = [];
      }
      this.flat = vw > vh;
    }
    if (asked?.part) {
      asked.px ??= g.pixels(asked.part);
      if (asked.all) asked.whole ??= g.pixels(asked.all);
      if (asked.px && (!asked.all || asked.whole)) {
        const { part: { w, h }, all, px, whole } = asked;
        asked.part = null;
        this.ask({ px, w, h, whole: all ? { px: whole!, w: all.w, h: all.h } : null, crop: this.nextAt, time: asked.time, turned: this.turned });
        this.turned = false;
      }
    }
    const search = time >= this.due && (!this.asked || (!this.asked.part && time > this.asked.time + 3000)); // no answer in 3 s: ask again
    if (search || this.busy) {
      const cw = crop[2] * vw, ch = crop[3] * vh, k = 128 / Math.max(cw, ch), w = Math.round(cw * k), h = Math.round(ch * k);
      this.now = g.ensure(this.now, w, h, false);
      g.pass(g.program('shrink', S.SHRINK), this.now, { uVid: this.vid!, uCrop: crop, uPx: [1 / w, 1 / h] });
      if (search) {
        this.tiny = this.shrink(this.tiny, crop, vw, vh);
        this.next = g.ensure(this.next, w, h, false);
        g.pass(g.program('copy', S.COPY), this.next, { uTex: this.now });
        this.nextAt = crop;
        this.asked = { time, part: g.read(this.tiny), all: null, px: null, whole: null };
        // Zoomed in, the lamps that show the direction may be outside: it is learned from the whole frame
        if (crop[2] * crop[3] < 0.99) this.asked.all = g.read((this.full = this.shrink(this.full, [0, 0, 1, 1], vw, vh)));
        this.due = time + (this.own ? 500 : this.busy ? 60 : 160); // without a worker the picture waits for it; while nothing is proven, `LensLight` searches every 160 ms
      }
    }
    if (!this.busy && (this.best || !this.now)) return; // once at the start as well: compiling at the first streak would hold the picture
    const { at } = this, ref = this.ref ?? this.now!;
    this.move = [(crop[0] - at[0]) / at[2], (crop[1] - at[1]) / at[3], crop[2] / at[2], crop[3] / at[3]];
    this.cost = g.ensure(this.cost, S.SHIFTS, S.SHIFTS);
    this.best = g.ensure(this.best, 1, 1);
    g.pass(g.program('shift', S.SHIFT), this.cost, { uNow: this.now!, uRef: ref, uPx: [1 / ref.w, 1 / ref.h], uMove: this.move });
    g.pass(g.program('best', S.BEST), this.best, { uCost: this.cost });
    this.view = this.shrink(this.view, crop, vw, vh);
    this.spots = g.ensure(this.spots, GLARES, 1);
    this.light = g.ensure(this.light, this.view.w, this.view.h, false);
    const all = (l: number[] = []) => l.concat(new Array<number>(GLARES * 4 - l.length).fill(0)), glares = this.lens?.glares ?? [], u = { uView: this.view, uShift: this.best, uMove: this.move, uPx: [1 / this.view.w, 1 / this.view.h], uTiny: [1 / ref.w, 1 / ref.h], uGlare: all(glares), uBright: all(this.lens?.bright) };
    g.pass(g.program('spots', S.SPOTS), this.spots, u);
    g.pass(g.program('light', S.LIGHT), this.light, { ...u, uSpots: this.spots, uTiles: this.tiles ?? this.view, uRest: this.rest ?? this.view, uLamps: glares.length / 4, uBorder: !!this.lens?.px, uScale: Math.max(crop[2] * vw, crop[3] * vh) / Math.max(at[2] * vw, at[3] * vh) });
  }

  draw(video: HTMLVideoElement, o: LiveOptions, time: number, wantHistogram: boolean): Histogram | null {
    const { g } = this;
    const vw = video.videoWidth, vh = video.videoHeight;
    if (!vw || !vh || this.lost) return null;
    this.vid = g.image(video, vw, vh, this.vid ?? undefined);
    if (o.clean) this.look(vw, vh, o.crop, time);
    this.lamps += ((o.clean ? (this.lens?.lamps ?? 0) : 0) - this.lamps) * (1 - Math.exp((this.last - time) / 250)); // between two searches it changes evenly
    this.last = time;
    const look = lookById(o.look), hold = held(this.lamps), gain = gradeGain(o);
    const gw = 160, gh = Math.max(1, Math.round((160 * vh) / vw));
    this.glowA = g.ensure(this.glowA, gw, gh);
    this.glowB = g.ensure(this.glowB, gw, gh);
    if (look && look.glow > 0 && o.amount > 0) {
      const bl = g.program('blur', S.BLUR);
      g.pass(g.program('liveGlow', S.LIVE_GLOW), this.glowB, { uVid: this.vid, uGain: gain });
      g.pass(bl, this.glowA, { uTex: this.glowB, uDir: [0.7 / gw, 0] });
      g.pass(bl, this.glowB, { uTex: this.glowA, uDir: [0, 0.7 / gh] });
    }
    const aspect = (o.crop[2] * vw) / (o.crop[3] * vh);
    const uniforms = {
      uVid: this.vid, uGlowT: this.glowB, uCrop: o.crop, uPx: [1 / vw, 1 / vh] as const, uGain: gain, uMirror: o.mirror,
      uTime: time / 1000, uOut: [this.canvas.width, this.canvas.height] as const,
      uClean: o.clean && this.streaky, uLight: this.light ?? this.vid, uShift: this.best ?? this.vid, uMove: this.move, uTiny: this.ref ? [1 / this.ref.w, 1 / this.ref.h] as const : [0, 0] as const, uHold: hold / 100, uCopies: o.clean ? this.copies.length / 4 : 0, uCopy: this.copies.concat(new Array<number>(32 - this.copies.length).fill(0)),
      ...lookUniforms(look, o.amount, aspect, this.lut(o.look)),
    };
    const prog = g.program('live', S.LIVE);
    g.pass(prog, null, { ...uniforms, uFlip: 1, uZebra: o.zebra, uPeak: o.peaking });
    if (this.counting) {
      const px = g.pixels(this.counting);
      if (!px) return null;
      this.counting = null;
      const h = histogram(px);
      if (this.ema) for (let i = 0; i < h.length; i++) h[i] = this.ema[i] * 0.45 + h[i] * 0.55; // calm, not jumpy
      return (this.ema = h);
    }
    if (!wantHistogram) return null;

    const hw = 96, hh = 72;
    this.small = g.ensure(this.small, hw, hh, false);
    g.pass(prog, this.small, { ...uniforms, uFlip: 0, uGrain: 0, uZebra: 0, uPeak: false });
    this.counting = g.read(this.small);
    return null;
  }

  dispose() {
    this.worker?.terminate();
    for (const r of [this.counting, this.asked?.part, this.asked?.all]) this.g.drop(r ?? null);
    this.luts.forEach((t) => this.g.gl.deleteTexture(t));
    this.g.dispose();
  }
}

/** Lamps in the frame: bright tones below white are held back, so the glow around them gets smaller; shadows and white stay */
const held = (lamps: number) => Math.round(60 * lamps);

export function histogram(rgba: Uint8Array | Uint8ClampedArray): Histogram {
  const h = new Float32Array(256);
  for (let i = 0; i < rgba.length; i += 4) {
    const r = rgba[i], g = rgba[i + 1], b = rgba[i + 2];
    h[r >> 2]++;
    h[64 + (g >> 2)]++;
    h[128 + (b >> 2)]++;
    h[192 + ((0.2126 * r + 0.7152 * g + 0.0722 * b) >> 2)]++;
  }
  // Scale to the tallest inner bin: clipped ends must not flatten the rest of the curve
  let m = 1;
  for (let i = 0; i < 256; i++) if (i % 64 > 0 && i % 64 < 63) m = Math.max(m, h[i]);
  for (let i = 0; i < 256; i++) h[i] = Math.min(1, Math.sqrt(h[i] / m));
  return h;
}
