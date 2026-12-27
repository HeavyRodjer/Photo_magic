import { HALO_BINS, type FlareMap, type Lin } from './analysis';
import type { EraseMaps } from './erase';
import { Gl, type Tex } from './gl';
import { LUT_N, lookById, lookUniforms, lutFor } from './look';
import { gradeGain, type Edits } from './params';
import * as S from './shaders';

export type Tile = [x: number, y: number, w: number, h: number];

/**
 * The photo graph. The same instance type renders the on-screen proxy and every export tile:
 *
 *   source(8 bit) -> BASE (erase, de-flare, Face Lock; linear RGBA16F) -> DENOISE -> FINAL (tone, optics, look) -> canvas
 *                      ^ flare maps, erase maps, mask                       ^ guide + glow maps
 *
 * All maps are global and computed from the same analysis image, so preview and export match and tiles have no seams.
 */
export class PhotoEngine {
  readonly g: Gl;
  private src: Tex | null = null;
  private aSrc: Tex | null = null;
  private tile: Tile = [0, 0, 1, 1];
  private fill: Tex | null = null;
  private low: Tex | null = null;
  private ray: Tex | null = null;
  private halo: Tex | null = null;
  private dark: Tex | null = null;
  private mask: Tex;
  private black: Tex;
  private base: Tex | null = null;
  private den: Tex | null = null;
  private guide: Tex | null = null;
  private glow: Tex | null = null;
  private luts = new Map<string, WebGLTexture>();
  private rev = 0; // bumps when any input map changes
  private srcRev = 0;
  private baseKey = '';
  private denKey = '';
  private guideKey = '';

  constructor() {
    this.g = Gl.take();
    this.black = this.g.r8(new Uint8Array([0]), 1, 1);
    this.mask = this.g.r8(new Uint8Array([0]), 1, 1);
  }

  setSource(img: TexImageSource, w: number, h: number, tile: Tile = [0, 0, 1, 1]) {
    this.src = this.g.image(img, w, h, this.src ?? undefined);
    this.tile = tile;
    this.srcRev++;
  }

  setAnalysis(img: TexImageSource, w: number, h: number) {
    this.aSrc = this.g.image(img, w, h, this.aSrc ?? undefined);
    this.rev++;
  }

  setErase(maps: EraseMaps | null, w: number, h: number) {
    this.g.free(this.fill, this.low);
    this.fill = this.low = null;
    if (maps) {
      this.fill = this.g.float(maps.fill, w, h);
      this.low = this.g.float(maps.low, w, h);
    }
    this.rev++;
  }

  setMask(data: Uint8Array, w: number, h: number) {
    this.g.free(this.mask);
    this.mask = this.g.r8(data, w, h);
    this.rev++;
  }

  /** Renders the flare layers (ray light + glow light) for the detected shapes. */
  setFlare(map: FlareMap | null, img: Lin) {
    const { g } = this;
    const { gl } = g;
    g.free(this.ray, this.halo, this.dark);
    this.ray = this.halo = this.dark = null;
    this.rev++;
    if (!map || !g.hdr) return;
    const { w, h } = img;
    const rgba = new Float32Array(w * h * 4);
    for (let i = 0, j = 0; i < rgba.length; i += 4, j += 3) {
      rgba[i] = img.d[j];
      rgba[i + 1] = img.d[j + 1];
      rgba[i + 2] = img.d[j + 2];
      rgba[i + 3] = 1;
    }
    const lin = g.float(rgba, w, h);

    const shapes = (prog: ReturnType<Gl['program']>, dst: Tex, attribs: number[][], uniforms: Parameters<Gl['use']>[1]) => {
      gl.bindFramebuffer(gl.FRAMEBUFFER, dst.fbo!);
      gl.viewport(0, 0, dst.w, dst.h);
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
      const count = attribs[0].length / 4;
      if (!count) return;
      const vao = gl.createVertexArray();
      gl.bindVertexArray(vao);
      const bufs = attribs.map((a, i) => {
        const b = gl.createBuffer();
        gl.bindBuffer(gl.ARRAY_BUFFER, b);
        gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(a), gl.STATIC_DRAW);
        gl.enableVertexAttribArray(i);
        gl.vertexAttribPointer(i, 4, gl.FLOAT, false, 0, 0);
        gl.vertexAttribDivisor(i, 1);
        return b;
      });
      g.use(prog, uniforms);
      gl.enable(gl.BLEND);
      gl.blendEquation(gl.MAX); // overlapping corridors must not subtract the same light twice
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, count);
      gl.blendEquation(gl.FUNC_ADD);
      gl.disable(gl.BLEND);
      gl.bindVertexArray(null);
      gl.deleteVertexArray(vao);
      bufs.forEach((b) => gl.deleteBuffer(b));
    };

    this.ray = g.target(w, h);
    shapes(g.program('ray', S.RAY_FRAG, S.RAY_VERT), this.ray, [
      map.rays.flatMap((r) => [r.x, r.y, r.dx, r.dy]),
      map.rays.flatMap((r) => [r.r, r.len, r.sb, 0]),
      map.rays.flatMap((r) => [...r.color, 1]),
    ], { uSrc: lin, uSize: [w, h] });

    this.halo = g.target(w / 4, h / 4);
    const n = Math.max(1, map.halos.length);
    const prof = new Float32Array(HALO_BINS * n * 4);
    map.halos.forEach((q, row) => {
      for (let b = 0; b < HALO_BINS; b++) prof.set([q.profile[b * 3], q.profile[b * 3 + 1], q.profile[b * 3 + 2], q.ambient], (row * HALO_BINS + b) * 4);
    });
    const profTex = g.float(prof, HALO_BINS, n);
    shapes(g.program('halo', S.HALO_FRAG, S.HALO_VERT), this.halo, [map.halos.flatMap((q, i) => [q.x, q.y, q.radius, (i + 0.5) / n])], {
      uProf: profTex, uBins: HALO_BINS, uSize: [w, h],
    });
    // The floor is taken after the rays are gone, so the same light is never subtracted twice.
    const rest = g.target(w, h);
    g.pass(g.program('sub', S.SUB), rest, { uTex: lin, uRay: this.ray });
    this.dark = this.darkFloor(rest, w / 4, h / 4, 2, 0.5);
    g.free(lin, profTex, rest);
  }

  /** Local minimum, smoothed: glow can never be subtracted deeper than this. */
  private darkFloor(src: Tex, w: number, h: number, r = 5, soft = 1): Tex {
    const { g } = this;
    const copy = g.program('copy', S.COPY), er = g.program('erode', S.ERODE), bl = g.program('blur', S.BLUR);
    const half = g.target(src.w / 2, src.h / 2), a = g.target(w, h), b = g.target(w, h);
    g.pass(copy, half, { uTex: src });
    g.pass(copy, a, { uTex: half });
    g.pass(er, b, { uTex: a, uDir: [1 / a.w, 0], uR: r });
    g.pass(er, a, { uTex: b, uDir: [0, 1 / a.h], uR: r });
    g.pass(bl, b, { uTex: a, uDir: [soft / a.w, 0] });
    g.pass(bl, a, { uTex: b, uDir: [0, soft / a.h] });
    g.free(half, b);
    return a;
  }

  private baseUniforms(e: Edits) {
    const k = e.flare.on ? 1 : 0;
    return {
      uFill: this.fill ?? this.black, uLow: this.low ?? this.black, uHasErase: !!this.fill,
      uRay: this.ray ?? this.black, uHalo: this.halo ?? this.black, uDark: this.dark ?? this.black, uMask: this.mask,
      uRayK: this.ray ? (k * e.flare.ray) / 100 : 0, uHaloK: this.halo ? (k * e.flare.halo) / 100 : 0, uLock: e.lock,
    };
  }

  private updateGuide(e: Edits, key: string) {
    if (key === this.guideKey || !this.aSrc) return;
    this.guideKey = key;
    const { g } = this;
    const { w, h } = this.aSrc;
    const full = g.target(w, h);
    g.pass(g.program('base', S.BASE), full, { uSrc: this.aSrc, uTile: [0, 0, 1, 1], ...this.baseUniforms(e) });
    const k = 320 / Math.max(w, h), gw = w * Math.min(1, k), gh = h * Math.min(1, k);
    const copy = g.program('copy', S.COPY), bl = g.program('blur', S.BLUR);
    const mid = g.target(w / 2, h / 2), small = g.target(gw, gh), tmp = g.target(gw, gh), tmp2 = g.target(gw, gh);
    g.pass(copy, mid, { uTex: full });
    g.pass(copy, small, { uTex: mid });
    const dark = this.darkFloor(small, gw, gh);
    g.pass(g.program('guideA', S.GUIDE_A), tmp, { uTex: small, uDark: dark, uMask: this.mask });
    const px = 1 / small.w, py = 1 / small.h;
    g.pass(bl, tmp2, { uTex: tmp, uDir: [px * 1.6, 0] });
    g.pass(bl, tmp, { uTex: tmp2, uDir: [0, py * 1.6] });
    g.pass(g.program('guideB', S.GUIDE_B), tmp2, { uTex: tmp });
    this.guide = g.ensure(this.guide, gw, gh);
    g.pass(bl, tmp, { uTex: tmp2, uDir: [px, 0] });
    g.pass(bl, this.guide, { uTex: tmp, uDir: [0, py] });
    this.glow = g.ensure(this.glow, gw, gh);
    g.pass(g.program('glowA', S.GLOW_A), tmp, { uTex: small });
    g.pass(bl, tmp2, { uTex: tmp, uDir: [px * 0.8, 0] });
    g.pass(bl, this.glow, { uTex: tmp2, uDir: [0, py * 0.8] });
    g.free(full, mid, small, tmp, tmp2, dark);
  }

  private lut(id: string | null) {
    const def = lookById(id), key = def?.id ?? '-';
    let t = this.luts.get(key);
    if (!t) {
      t = def ? this.g.lut3d(lutFor(def), LUT_N) : this.g.lut3d(new Float32Array(32), 2);
      this.luts.set(key, t);
    }
    return t;
  }

  /** `full`: size of the whole image in source pixels; `flip`: true when the result is shown / copied from the canvas. */
  render(e: Edits, o: { full: [number, number]; showMask?: boolean; flip?: boolean }) {
    const { g, src } = this;
    if (!src || g.gl.isContextLost()) return;
    const key = JSON.stringify([this.rev, e.flare.on, e.flare.ray, e.flare.halo, e.lock]);
    this.updateGuide(e, key);
    const tile = this.tile;
    const bKey = `${key}|${this.srcRev}`;
    if (bKey !== this.baseKey) {
      this.baseKey = bKey;
      this.base = g.ensure(this.base, src.w, src.h);
      g.pass(g.program('base', S.BASE), this.base, { uSrc: src, uTile: tile, ...this.baseUniforms(e) });
    }
    let img = this.base!;
    // One source pixel in texture units; on a downscaled proxy the filter radius shrinks accordingly.
    const k = Math.max(0.6, (src.w / (o.full[0] * tile[2])) * 1.25);
    if (e.grade.denoise > 0) {
      const dKey = `${bKey}|${e.grade.denoise}`;
      if (dKey !== this.denKey) {
        this.denKey = dKey;
        this.den = g.ensure(this.den, src.w, src.h);
        g.pass(g.program('denoise', S.DENOISE), this.den, { uTex: img, uMask: this.mask, uTile: tile, uPx: [k / src.w, k / src.h], uK: e.grade.denoise / 100, uLock: e.lock });
      }
      img = this.den!;
    } else if (this.den) {
      g.free(this.den);
      this.den = null;
      this.denKey = '';
    }
    const q = e.grade, long = Math.max(...o.full);
    const look = lookById(e.look.id);
    if (this.canvas.width !== src.w) this.canvas.width = src.w;
    if (this.canvas.height !== src.h) this.canvas.height = src.h;
    g.pass(g.program('final', S.FINAL), null, {
      uFlip: o.flip !== false, uTex: img, uGuide: this.guide!, uGlowT: this.glow!, uMask: this.mask, uTile: tile,
      uPx: [k / src.w, k / src.h], uImg: [(o.full[0] / long) * 1900, (o.full[1] / long) * 1900],
      uGain: gradeGain(q), uTone: [q.highlights / 100, q.shadows / 100, q.whites / 100, q.blacks / 100],
      uContrast: q.contrast / 100, uDehaze: q.dehaze / 100, uClarity: q.clarity / 100, uSharp: q.sharp / 100,
      uVib: q.vibrance / 100, uSat: q.saturation / 100, uHold: (q.hold ?? 0) / 100, uLock: e.lock, uShow: !!o.showMask,
      uSoft: Math.min(0.8, Math.max(0, q.exposure / 100) * 1.4),
      ...lookUniforms(look, e.look.amount, o.full[0] / o.full[1], this.lut(e.look.id)),
    });
  }

  get canvas() {
    return this.g.canvas;
  }

  dispose() {
    this.luts.forEach((t) => this.g.gl.deleteTexture(t));
    this.luts.clear();
    this.g.dispose();
  }
}
