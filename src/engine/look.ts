// Look engine: every look is a small colour-science description that is baked into a 3D LUT (Oklab maths on
// the CPU, once per look), plus the optical part (roll-off, glow, grain, vignette, flash) done in the shader.

export interface LookDef {
  id: string;
  group: 'g7x' | 'film';
  name: string;
  /** Linear RGB white-balance multipliers */
  wb: [number, number, number];
  contrast: number; // S-curve strength
  toe: number; // >0 lifted blacks, <0 deeper blacks
  gamma: number; // mid-tone lift (>1 = brighter)
  sat: number;
  /** Skin: hue pull towards a creamy peach (0..1), chroma and lightness factors */
  skin: [pull: number, chroma: number, light: number];
  /** Hue bands: [hue shift deg, chroma factor, lightness factor] */
  green: [number, number, number];
  blue: [number, number, number];
  red: [number, number, number];
  /** Split toning in Oklab a / b */
  shadow: [number, number];
  high: [number, number];
  mono?: boolean;
  roll: number;
  glow: number;
  grain: number;
  vig: number;
  flash?: number;
}

const base: Omit<LookDef, 'id' | 'group' | 'name'> = {
  wb: [1, 1, 1], contrast: 0.2, toe: 0, gamma: 1, sat: 1, skin: [0.4, 1, 1.02],
  green: [0, 1, 1], blue: [0, 1, 1], red: [0, 1, 1], shadow: [0, 0], high: [0, 0],
  roll: 0.7, glow: 0.12, grain: 0.022, vig: 0.12,
};

export const LOOKS: LookDef[] = [
  { ...base, id: 'g7x-daylight', group: 'g7x', name: 'Daylight Classic', wb: [1.035, 1, 0.975], contrast: 0.3, gamma: 1.05, sat: 1.07,
    skin: [0.5, 0.97, 1.035], green: [-5, 1.06, 0.97], blue: [3, 1.12, 0.93], red: [2, 1.05, 1] },
  { ...base, id: 'g7x-flash', group: 'g7x', name: 'Night Flash', wb: [1.05, 1, 0.95], contrast: 0.42, toe: -0.018, gamma: 1.04, sat: 1.08,
    skin: [0.55, 0.98, 1.055], green: [-8, 0.85, 0.94], blue: [2, 1.08, 0.88], red: [1, 1.07, 1], shadow: [0, -0.004], high: [0.003, 0.007],
    roll: 0.9, glow: 0.2, grain: 0.034, vig: 0.3, flash: 0.8 },
  { ...base, id: 'g7x-golden', group: 'g7x', name: 'Golden Hour', wb: [1.13, 1.01, 0.82], contrast: 0.22, toe: 0.014, gamma: 1.07, sat: 1.06,
    skin: [0.45, 1.04, 1.03], green: [-12, 0.94, 1], blue: [-4, 0.86, 0.97], red: [4, 1.05, 1.01], shadow: [0.007, 0.01], high: [0.005, 0.017],
    roll: 0.95, glow: 0.3, grain: 0.026, vig: 0.14 },
  { ...base, id: 'g7x-cafe', group: 'g7x', name: 'Moody Cafe', wb: [1.07, 1, 0.9], contrast: 0.34, toe: 0.006, gamma: 0.9, sat: 0.9,
    skin: [0.45, 0.97, 1.02], green: [-14, 0.7, 0.92], blue: [-8, 0.72, 0.9], red: [3, 1.02, 0.98], shadow: [0.002, 0.004], high: [0.004, 0.012],
    roll: 1, glow: 0.16, grain: 0.04, vig: 0.38 },
  { ...base, id: 'g7x-neutral', group: 'g7x', name: 'Crisp Neutral', contrast: 0.16, gamma: 1.02, sat: 1.0, skin: [0.3, 0.98, 1.015],
    green: [-3, 0.97, 1], blue: [1, 1.02, 0.98], roll: 0.6, glow: 0.05, grain: 0.014, vig: 0.06 },
  { ...base, id: 'film-cine', group: 'film', name: 'Cinema Film', contrast: 0.12, toe: 0.02, gamma: 0.97, sat: 0.92, skin: [0.3, 1, 1.01],
    green: [6, 0.85, 0.97], blue: [-8, 0.95, 0.95], shadow: [-0.007, -0.01], high: [0.004, 0.01], roll: 1, glow: 0.1, grain: 0.02, vig: 0.16 },
  { ...base, id: 'film-kp', group: 'film', name: 'K-Portrait 400', wb: [1.05, 1, 0.94], contrast: 0.1, toe: 0.018, gamma: 1.1, sat: 0.94,
    skin: [0.45, 0.98, 1.03], green: [-10, 0.86, 1.03], blue: [-5, 0.9, 1.02], high: [0.002, 0.009], roll: 1, glow: 0.12, grain: 0.038, vig: 0.05 },
  { ...base, id: 'film-kg', group: 'film', name: 'K-Gold 200', wb: [1.09, 1, 0.86], contrast: 0.26, toe: 0.012, gamma: 1.05, sat: 1.1,
    skin: [0.35, 1.04, 1.02], green: [-10, 1, 0.98], red: [5, 1.1, 1], high: [0.002, 0.016], shadow: [0.004, 0.004], glow: 0.18, grain: 0.045, vig: 0.12 },
  { ...base, id: 'film-fc', group: 'film', name: 'F-Chrome', contrast: 0.36, toe: 0.004, gamma: 0.96, sat: 0.8, skin: [0.25, 0.96, 1.01],
    green: [8, 0.8, 0.93], blue: [-10, 0.95, 0.86], red: [-3, 0.92, 0.97], shadow: [-0.004, -0.004], roll: 0.7, glow: 0.05, grain: 0.03, vig: 0.12 },
  { ...base, id: 'film-fv', group: 'film', name: 'F-Vivid 50', contrast: 0.4, gamma: 1.01, sat: 1.25, skin: [0.4, 0.86, 1.02],
    green: [6, 1.16, 0.93], blue: [4, 1.2, 0.88], red: [-2, 1.1, 0.98], roll: 0.6, glow: 0.05, grain: 0.012, vig: 0.1 },
  { ...base, id: 'film-tx', group: 'film', name: 'Mono 400', contrast: 0.42, toe: 0.006, gamma: 1.03, sat: 0, mono: true, roll: 0.9, glow: 0.12, grain: 0.06, vig: 0.2 },
];

export const lookById = (id: string | null) => LOOKS.find((l) => l.id === id) ?? null;

export const srgbToLin = (c: number) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
export const linToSrgb = (c: number) => (c <= 0.0031308 ? Math.max(0, c) * 12.92 : 1.055 * c ** (1 / 2.4) - 0.055);

type V3 = [number, number, number];
export function toOklab([r, g, b]: V3): V3 {
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s, 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s, 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s];
}
export function fromOklab([L, a, b]: V3): V3 {
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
  return [4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s, -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s, -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s];
}

const hueDiff = (a: number, b: number) => ((a - b + 540) % 360) - 180;
const band = (h: number, centre: number, width: number) => {
  const d = Math.abs(hueDiff(h, centre)) / width;
  return d >= 1 ? 0 : (1 - d * d) ** 2;
};
const smooth = (a: number, b: number, x: number) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

/** Display-encoded RGB in, display-encoded RGB out. */
export function applyLook(d: LookDef, rgb: V3): V3 {
  const lin = rgb.map((c, i) => srgbToLin(c) * d.wb[i]) as V3;
  const y0 = 0.2126 * srgbToLin(rgb[0]) + 0.7152 * srgbToLin(rgb[1]) + 0.0722 * srgbToLin(rgb[2]);
  const y1 = 0.2126 * lin[0] + 0.7152 * lin[1] + 0.0722 * lin[2];
  const n = y1 > 0 ? y0 / y1 : 1;
  let [L, a, b] = toOklab(lin.map((c) => c * n) as V3);
  let C = Math.hypot(a, b);
  let h = ((Math.atan2(b, a) * 180) / Math.PI + 360) % 360;
  const w = smooth(0.012, 0.05, C); // near-neutrals keep their hue: no colour noise amplification

  // Skin: orange-red band, moderate chroma, not too dark. Greenish / yellow casts are pulled to creamy peach.
  const skin = band(h, 55, 48) * smooth(0.015, 0.05, C) * (1 - smooth(0.15, 0.23, C)) * smooth(0.22, 0.42, L);
  h += hueDiff(54, h) * d.skin[0] * skin;
  C *= 1 + (d.skin[1] - 1) * skin;
  L *= 1 + (d.skin[2] - 1) * skin * (1 - smooth(0.85, 1, L));
  for (const [c, width, [dh, kc, kl]] of [[138, 52, d.green], [255, 58, d.blue], [22, 34, d.red]] as [number, number, V3][]) {
    const k = band(h, c, width) * w * (1 - 0.8 * skin);
    h += dh * k;
    C *= 1 + (kc - 1) * k;
    L *= 1 + (kl - 1) * k;
  }
  C *= d.sat;
  C /= 1 + Math.max(0, C - 0.22) * 1.6; // compress extreme chroma instead of clipping it

  // Tone curve on Oklab lightness
  L = Math.max(0, L) ** (1 / d.gamma);
  L += d.contrast * 1.6 * L * (1 - L) * (L - 0.5);
  L = d.toe >= 0 ? L + d.toe * 2.2 * (1 - L) ** 3 : Math.max(0, L + d.toe * 2.2 * (1 - L) ** 4 * smooth(0, 0.1, L));
  L = Math.min(L, 1);

  a = Math.cos((h * Math.PI) / 180) * C;
  b = Math.sin((h * Math.PI) / 180) * C;
  const sh = (1 - smooth(0.1, 0.6, L)) * smooth(0, 0.12, L);
  const hi = smooth(0.5, 0.85, L) * (1 - smooth(0.94, 1, L));
  a += d.shadow[0] * sh * 1.6 + d.high[0] * hi * 1.4;
  b += d.shadow[1] * sh * 1.6 + d.high[1] * hi * 1.4;
  if (d.mono) a = b = 0;

  // Gamut mapping: reduce chroma until the colour fits, never clip channels (keeps hue)
  let out = fromOklab([L, a, b]);
  for (let i = 0; i < 12 && (Math.min(...out) < -0.002 || Math.max(...out) > 1.002); i++) {
    a *= 0.9;
    b *= 0.9;
    out = fromOklab([L, a, b]);
  }
  return out.map((c) => Math.min(1, Math.max(0, linToSrgb(Math.min(1, Math.max(0, c)))))) as V3;
}

export const LUT_N = 33;
const cache = new Map<string, Float32Array>();
export function lutFor(d: LookDef): Float32Array {
  const hit = cache.get(d.id);
  if (hit) return hit;
  const out = new Float32Array(LUT_N ** 3 * 4);
  let i = 0;
  for (let b = 0; b < LUT_N; b++)
    for (let g = 0; g < LUT_N; g++)
      for (let r = 0; r < LUT_N; r++) {
        const c = applyLook(d, [r / (LUT_N - 1), g / (LUT_N - 1), b / (LUT_N - 1)]);
        out.set([c[0], c[1], c[2], 1], i);
        i += 4;
      }
  cache.set(d.id, out);
  return out;
}

/** CSS colours for the look chip: how skin, sky, foliage and shadow come out. */
export function swatch(d: LookDef): string[] {
  return ([[0.86, 0.67, 0.55], [0.36, 0.56, 0.8], [0.35, 0.5, 0.25], [0.2, 0.18, 0.2]] as V3[]).map((c) => `rgb(${applyLook(d, c).map((x) => Math.round(x * 255)).join(' ')})`);
}

/** Uniforms of the shared LOOK shader chunk. */
export function lookUniforms(d: LookDef | null, amount: number, aspect: number, lut: WebGLTexture) {
  const k = d ? amount / 100 : 0;
  return {
    uLut: { lut }, uLutN: LUT_N, uLook: k, uRoll: d ? d.roll * k : 0, uGlow: d ? d.glow * k : 0, uGrain: d ? d.grain * k : 0,
    uVig: d ? d.vig * k : 0, uFlash: d?.flash ? d.flash * k : 0, uAspect: aspect, uSeed: 7.3,
  };
}
