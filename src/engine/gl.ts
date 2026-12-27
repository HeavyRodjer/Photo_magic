// Thin WebGL2 layer: programs with cached uniforms, textures, render targets and full disposal.

export interface Tex {
  tex: WebGLTexture;
  w: number;
  h: number;
  fbo?: WebGLFramebuffer;
}

/** Pixels on their way from the GPU */
export interface Reading { buf: WebGLBuffer; sync: WebGLSync | null; w: number; h: number; tries: number }

type UniformValue = number | boolean | readonly number[] | Tex | { lut: WebGLTexture };

export interface Program {
  p: WebGLProgram;
  loc: Map<string, WebGLUniformLocation | null>;
}

export const VERT = `#version 300 es
out vec2 v; uniform float uFlip; // 1 when drawing to the canvas: textures keep row 0 = top
void main(){ v = vec2((gl_VertexID<<1)&2, gl_VertexID&2); gl_Position = vec4((v*2.-1.)*vec2(1.,1.-2.*uFlip),0.,1.); }`;

/**
 * Finished contexts wait here for the next photo. Safari counts every context ever created towards its limit of 16 and
 * then kills the oldest one, so a new context per photo ends with a crashed tab after a dozen photos.
 */
const idle: { g: Gl; key: string }[] = [];

export class Gl {
  readonly canvas: HTMLCanvasElement;
  readonly gl: WebGL2RenderingContext;
  /** RGBA16F render targets when the GPU can do it; RGBA8 otherwise. */
  readonly hdr: boolean;
  readonly maxTexture: number;
  private textures = new Set<Tex>();
  private programs = new Map<string, Program>();
  private vao: WebGLVertexArrayObject | null;

  /** A ready context with its own canvas; `dispose()` gives both back. */
  static take(opts: WebGLContextAttributes = {}): Gl {
    const key = JSON.stringify(opts), i = idle.findIndex((x) => x.key === key && !x.g.gl.isContextLost());
    return i < 0 ? new Gl(key, opts) : idle.splice(i, 1)[0].g;
  }

  private constructor(private key: string, opts: WebGLContextAttributes) {
    const canvas = (this.canvas = document.createElement('canvas'));
    const gl = canvas.getContext('webgl2', { alpha: false, antialias: false, depth: false, stencil: false, preserveDrawingBuffer: true, powerPreference: 'high-performance', ...opts });
    if (!gl) throw new Error('WEBGL2_UNAVAILABLE');
    this.gl = gl;
    this.hdr = !!(gl.getExtension('EXT_color_buffer_float') || gl.getExtension('EXT_color_buffer_half_float'));
    this.maxTexture = gl.getParameter(gl.MAX_TEXTURE_SIZE) as number;
    this.vao = gl.createVertexArray();
    gl.bindVertexArray(this.vao);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, gl.NONE);
  }

  program(name: string, frag: string, vert = VERT): Program {
    const hit = this.programs.get(name);
    if (hit) return hit;
    const { gl } = this;
    const mk = (type: number, src: string) => {
      const s = gl.createShader(type)!;
      gl.shaderSource(s, src);
      gl.compileShader(s);
      return s;
    };
    const vs = mk(gl.VERTEX_SHADER, vert);
    const fs = mk(gl.FRAGMENT_SHADER, frag);
    const p = gl.createProgram()!;
    gl.attachShader(p, vs);
    gl.attachShader(p, fs);
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS) && !gl.isContextLost())
      throw new Error(`Shader "${name}": ${gl.getShaderInfoLog(vs) || ''}${gl.getShaderInfoLog(fs) || ''}${gl.getProgramInfoLog(p) || ''}`);
    gl.deleteShader(vs);
    gl.deleteShader(fs);
    const prog = { p, loc: new Map() };
    this.programs.set(name, prog);
    return prog;
  }

  private setup(t: WebGLTexture, linear = true) {
    const { gl } = this;
    gl.bindTexture(gl.TEXTURE_2D, t);
    const f = linear ? gl.LINEAR : gl.NEAREST;
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, f);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, f);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  }

  /** 8-bit sRGB-encoded texture from any image source. Row 0 = top of the image. */
  image(src: TexImageSource, w: number, h: number, reuse?: Tex): Tex {
    const { gl } = this;
    const t = reuse ?? this.track({ tex: gl.createTexture()!, w, h });
    this.setup(t.tex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, src);
    t.w = w;
    t.h = h;
    return t;
  }

  /** Float RGBA texture from CPU data (stored as half float, linear-filterable everywhere). */
  float(data: Float32Array, w: number, h: number): Tex {
    const { gl } = this;
    const t = this.track({ tex: gl.createTexture()!, w, h });
    this.setup(t.tex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, w, h, 0, gl.RGBA, gl.FLOAT, data);
    return t;
  }

  r8(data: Uint8Array, w: number, h: number): Tex {
    const { gl } = this;
    const t = this.track({ tex: gl.createTexture()!, w, h });
    this.setup(t.tex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, w, h, 0, gl.RED, gl.UNSIGNED_BYTE, data);
    return t;
  }

  lut3d(data: Float32Array, n: number): WebGLTexture {
    const { gl } = this;
    const t = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_3D, t);
    for (const p of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) gl.texParameteri(gl.TEXTURE_3D, p, gl.LINEAR);
    for (const p of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T, gl.TEXTURE_WRAP_R]) gl.texParameteri(gl.TEXTURE_3D, p, gl.CLAMP_TO_EDGE);
    gl.texImage3D(gl.TEXTURE_3D, 0, gl.RGBA16F, n, n, n, 0, gl.RGBA, gl.FLOAT, data);
    return t;
  }

  target(w: number, h: number, hdr = true): Tex {
    const { gl } = this;
    const t: Tex = this.track({ tex: gl.createTexture()!, w: Math.max(1, Math.round(w)), h: Math.max(1, Math.round(h)) });
    this.setup(t.tex);
    if (hdr && this.hdr) gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, t.w, t.h, 0, gl.RGBA, gl.HALF_FLOAT, null);
    else gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, t.w, t.h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    t.fbo = gl.createFramebuffer()!;
    gl.bindFramebuffer(gl.FRAMEBUFFER, t.fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, t.tex, 0);
    return t;
  }

  /** Reuse `t` when the size matches, otherwise free it and allocate again. */
  ensure(t: Tex | null, w: number, h: number, hdr = true): Tex {
    if (t && t.w === Math.max(1, Math.round(w)) && t.h === Math.max(1, Math.round(h))) return t;
    this.free(t);
    return this.target(w, h, hdr);
  }

  private track(t: Tex) {
    this.textures.add(t);
    return t;
  }

  free(...list: (Tex | null | undefined)[]) {
    for (const t of list) {
      if (!t) continue;
      this.gl.deleteTexture(t.tex);
      if (t.fbo) this.gl.deleteFramebuffer(t.fbo);
      this.textures.delete(t);
    }
  }

  use(prog: Program, uniforms: Record<string, UniformValue>) {
    const { gl } = this;
    gl.useProgram(prog.p);
    let unit = 0;
    for (const [k, v] of Object.entries(uniforms)) {
      let l = prog.loc.get(k);
      if (l === undefined) {
        l = gl.getUniformLocation(prog.p, k);
        prog.loc.set(k, l);
      }
      if (!l) continue;
      if (typeof v === 'number') gl.uniform1f(l, v);
      else if (typeof v === 'boolean') gl.uniform1f(l, v ? 1 : 0);
      else if (Array.isArray(v)) {
        if (v.length === 2) gl.uniform2fv(l, v);
        else if (v.length === 3) gl.uniform3fv(l, v);
        else gl.uniform4fv(l, v);
      } else {
        gl.activeTexture(gl.TEXTURE0 + unit);
        if ('lut' in v) gl.bindTexture(gl.TEXTURE_3D, v.lut);
        else gl.bindTexture(gl.TEXTURE_2D, (v as Tex).tex);
        gl.uniform1i(l, unit++);
      }
    }
  }

  /** Full-screen pass into `dst` (null = canvas). */
  pass(prog: Program, dst: Tex | null, uniforms: Record<string, UniformValue>, viewport?: [number, number, number, number]) {
    const { gl } = this;
    this.use(prog, uniforms);
    gl.bindFramebuffer(gl.FRAMEBUFFER, dst?.fbo ?? null);
    if (viewport) gl.viewport(...viewport);
    else gl.viewport(0, 0, dst?.w ?? this.canvas.width, dst?.h ?? this.canvas.height);
    gl.bindVertexArray(this.vao);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  /** Starts reading the pixels of a target; the page does not wait for the GPU. `pixels()` has them a frame or two later */
  read(t: Tex): Reading {
    const { gl } = this, buf = gl.createBuffer()!;
    gl.bindFramebuffer(gl.FRAMEBUFFER, t.fbo!);
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, buf);
    gl.bufferData(gl.PIXEL_PACK_BUFFER, t.w * t.h * 4, gl.STREAM_READ);
    gl.readPixels(0, 0, t.w, t.h, gl.RGBA, gl.UNSIGNED_BYTE, 0);
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
    const sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
    gl.flush();
    return { buf, sync, w: t.w, h: t.h, tries: 0 };
  }
  /** null while the GPU is still busy with it. WebKit sometimes never says that it is done, so the 20th time it is read anyway */
  pixels(r: Reading): Uint8ClampedArray<ArrayBuffer> | null {
    const { gl } = this, { buf, sync, w, h } = r;
    if (sync && ++r.tries < 20 && gl.clientWaitSync(sync, gl.SYNC_FLUSH_COMMANDS_BIT, 0) === gl.TIMEOUT_EXPIRED) return null;
    const px = new Uint8ClampedArray(w * h * 4);
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, buf);
    gl.getBufferSubData(gl.PIXEL_PACK_BUFFER, 0, px);
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
    this.drop({ buf, sync });
    return px;
  }
  drop(r: Pick<Reading, 'buf' | 'sync'> | null) {
    if (!r) return;
    this.gl.deleteBuffer(r.buf);
    this.gl.deleteSync(r.sync);
  }

  dispose() {
    const { gl } = this;
    this.free(...this.textures);
    this.canvas.remove();
    if (gl.isContextLost()) return;
    this.canvas.width = this.canvas.height = 1; // photo-sized memory goes back right away, compiled shaders stay
    this.canvas.removeAttribute('class');
    this.canvas.removeAttribute('data-testid');
    if (!idle.some((x) => x.g === this)) idle.push({ g: this, key: this.key });
  }
}
