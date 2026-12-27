import { linFromRgba } from './analysis';
import { LensLight, type Far } from './smear';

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
  /** The light to take away, square roots; null when there is none */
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
  const f = lens.update(linFromRgba(px, w, h), time, whole ? () => linFromRgba(whole.px, whole.w, whole.h) : undefined, crop);
  if (f) for (let i = 0; i < w * h; i++) for (let q = 0; q < 3; q++) px[i * 4 + q] = Math.sqrt(f[i * 3 + q]) * 255; // the root keeps faint light exact enough
  return { px: f && px, w, h, th: lens.drifts.filter((d) => d.sure > 0.5).map((d) => d.th), far: lens.far, copies: lens.copies.marks.slice(0, 8).flatMap((m) => { const r = Math.max(3, m.r * 1.8 + 1.5); return [m.x / w, m.y / h, r / w, r / h]; }), lamps: lens.lamps, time };
}

if (typeof document === 'undefined') {
  const lens = new LensLight(), me = self as unknown as { onmessage: (e: MessageEvent<LensJob>) => void; postMessage(r: LensResult, t: Transferable[]): void };
  me.onmessage = (e) => {
    const r = work(lens, e.data);
    me.postMessage(r, r.px ? [r.px.buffer] : []);
  };
}
