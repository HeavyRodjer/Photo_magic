import { linFromRgba } from './analysis';
import { Gl, type Tex } from './gl';
import { LUT_N, lookById, lookUniforms, lutFor } from './look';
import { gradeGain } from './params';
import * as S from './shaders';
import { LensLight, SMALL, type Far } from './smear';

/** The same for a phone that is too slow for it */
const TINY = 384;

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
  private px = new Uint8Array(0);
  private ema: Histogram | null = null;
  private lens = new LensLight();
  private tiny: Tex | null = null;
  private smear: Tex | null = null;
  private streaky = false;
  private cost = 0;
  private size = SMALL;
  private flat: boolean | null = null;
  private skip = 0;

  constructor() {
    this.g = Gl.take({ preserveDrawingBuffer: false });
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
  get seen(): { th: number[]; far: Far[]; exposure: number; whites: number } {
    return { th: this.lens.drifts.filter((d) => d.sure > 0.5).map((d) => d.th), far: this.lens.far, ...held(this.lens.lamps) };
  }

  /** Looks for streaks in the frame; while there are none, a slow phone does it in every second, third... frame */
  private look(vw: number, vh: number, crop: LiveOptions['crop'], time: number) {
    if (this.flat !== vw > vh) {
      if (this.flat !== null) this.lens.turn();
      this.flat = vw > vh;
    }
    if (this.skip-- > 0) return;
    const { g } = this, t0 = performance.now();
    const copy = (c: LiveOptions['crop']) => {
      const cw = c[2] * vw, ch = c[3] * vh, k = Math.min(1, this.size / Math.max(cw, ch)), w = Math.max(1, Math.round(cw * k)), h = Math.max(1, Math.round(ch * k)), px = new Uint8ClampedArray(w * h * 4);
      this.tiny = g.ensure(this.tiny, w, h, false);
      g.pass(g.program('shrink', S.SHRINK), this.tiny, { uVid: this.vid!, uCrop: c, uPx: [1 / w, 1 / h] });
      g.gl.readPixels(0, 0, w, h, g.gl.RGBA, g.gl.UNSIGNED_BYTE, px);
      return { px, w, h };
    };
    const { px, w, h } = copy(crop);
    // Zoomed in, the lamps that show the direction may be outside: it is learned from the whole frame
    const f = this.lens.update(linFromRgba(px, w, h), time, crop[2] * crop[3] < 0.99 ? () => { const all = copy([0, 0, 1, 1]); return linFromRgba(all.px, all.w, all.h); } : undefined, crop);
    this.streaky = !!f;
    if (f) {
      for (let i = 0; i < w * h; i++) for (let q = 0; q < 3; q++) px[i * 4 + q] = Math.sqrt(f[i * 3 + q]) * 255; // the root keeps faint light exact enough
      this.smear = g.image(new ImageData(px, w, h), w, h, this.smear ?? undefined);
    }
    this.cost += (performance.now() - t0 - this.cost) * 0.1;
    if (this.cost > 22 && this.size > TINY) {
      this.size = TINY;
      this.cost = 0;
    }
    this.skip = f ? 0 : Math.min(5, Math.floor(this.cost / 14)); // light of an older frame would lie beside its streak
  }

  draw(video: HTMLVideoElement, o: LiveOptions, time: number, wantHistogram: boolean): Histogram | null {
    const { g } = this;
    const vw = video.videoWidth, vh = video.videoHeight;
    if (!vw || !vh || this.lost) return null;
    this.vid = g.image(video, vw, vh, this.vid ?? undefined);
    if (o.clean) this.look(vw, vh, o.crop, time);
    const look = lookById(o.look), hold = held(o.clean ? this.lens.lamps : 0), gain = gradeGain({ ...o, exposure: Math.max(-100, o.exposure + hold.exposure) });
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
      uClean: o.clean && this.streaky, uSmear: this.smear ?? this.vid, uWhites: hold.whites / 100, uHeld: 2 ** ((hold.exposure / 100) * 3),
      ...lookUniforms(look, o.amount, aspect, this.lut(o.look)),
    };
    const prog = g.program('live', S.LIVE);
    g.pass(prog, null, { ...uniforms, uFlip: 1, uZebra: o.zebra, uPeak: o.peaking });
    if (!wantHistogram) return null;

    const hw = 96, hh = 72;
    this.small = g.ensure(this.small, hw, hh, false);
    g.pass(prog, this.small, { ...uniforms, uFlip: 0, uGrain: 0, uZebra: 0, uPeak: false });
    if (this.px.length !== hw * hh * 4) this.px = new Uint8Array(hw * hh * 4);
    g.gl.readPixels(0, 0, hw, hh, g.gl.RGBA, g.gl.UNSIGNED_BYTE, this.px);
    const h = histogram(this.px);
    if (this.ema) for (let i = 0; i < h.length; i++) h[i] = this.ema[i] * 0.45 + h[i] * 0.55; // calm, not jumpy
    return (this.ema = h);
  }

  dispose() {
    this.luts.forEach((t) => this.g.gl.deleteTexture(t));
    this.g.dispose();
  }
}

/** Lamps in the frame: the picture is held darker while white stays white, so the glow around them gets smaller */
const held = (lamps: number) => ({ exposure: -Math.round(17 * lamps), whites: Math.round(85 * lamps) });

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
