import { linFromRgba } from './analysis';
import { GLARES, LensLight, TILE_H, TILE_W, type Far } from './smear';

// The search for streaks in the viewfinder takes longer than a frame, so it runs beside the page and the picture never waits for it.

export interface LensJob {
  /** The visible part of the frame, about 480 px */
  px: Uint8ClampedArray<ArrayBuffer>;
  w: number;
  h: number;
  /** The frame without the zoom */
  whole: { px: Uint8ClampedArray<ArrayBuffer>; w: number; h: number } | null;
  crop: number[];
  time: number;
  /** The phone was turned since the last one */
  turned: boolean;
}
export interface LensResult {
  /** The light of the lamps, one under the other, square roots: angle (the first again at the end) and distance; and where they are: x, y of the visible part, reach and core as shares of its long side; and its size and brightness */
  tiles: Uint8ClampedArray<ArrayBuffer> | null;
  glares: number[];
  bright: number[];
  /** How sure the rays of the lens are */
  star: number;
  /** The light that comes in over the border, square roots; null when there is none */
  px: Uint8ClampedArray<ArrayBuffer> | null;
  w: number;
  h: number;
  th: number[];
  far: Far[];
  /** Copies of lamps: x, y, half width, half height, 0..1 of the visible part */
  copies: number[];
  lamps: number;
  /** Of the job */
  time: number;
}

export function work(lens: LensLight, { px, w, h, whole, crop, time, turned }: LensJob): LensResult {
  if (turned) lens.turn();
  const f = lens.update(linFromRgba(px, w, h), time, whole ? () => linFromRgba(whole.px, whole.w, whole.h) : undefined, crop, true), D = Math.max(w, h), W = TILE_W + 1, tiles = lens.glares.length ? new Uint8ClampedArray(W * TILE_H * GLARES * 4) : null;
  if (tiles) lens.glares.forEach(({ tile }, n) => { for (let i = 0; i < TILE_H; i++) for (let a = 0; a < W; a++) for (let q = 0; q < 3; q++) tiles[((n * TILE_H + i) * W + a) * 4 + q] = Math.sqrt(tile[(i * TILE_W + (a % TILE_W)) * 3 + q]) * 255; });
  if (f) for (let i = 0; i < w * h; i++) for (let q = 0; q < 3; q++) px[i * 4 + q] = Math.sqrt(f[i * 3 + q]) * 255; // the root keeps faint light exact enough
  return { tiles, glares: lens.glares.flatMap((g) => [g.x / w, g.y / h, g.r / D, g.core / D]), bright: lens.glares.flatMap((g) => [g.size / D, g.bright, 0, 0]), star: lens.star, px: f && px, w, h, th: lens.drifts.filter((d) => d.sure > 0.5).map((d) => d.th), far: lens.far, copies: lens.copies.marks.slice(0, 8).flatMap((m) => { const r = Math.max(3, m.r * 1.8 + 1.5); return [m.x / w, m.y / h, r / w, r / h]; }), lamps: lens.lamps, time };
}

if (typeof document === 'undefined') {
  const lens = new LensLight(), me = self as unknown as { onmessage: (e: MessageEvent<LensJob>) => void; postMessage(r: LensResult, t: Transferable[]): void };
  me.onmessage = (e) => {
    const r = work(lens, e.data);
    me.postMessage(r, [r.px, r.tiles].flatMap((p) => (p ? [p.buffer] : [])));
  };
}
