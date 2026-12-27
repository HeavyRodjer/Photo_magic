// Electronic image stabilisation for video. The shift between frames is measured on a tiny grey copy by laying blocks of the
// previous frame over the new one, the camera path is smoothed, and the visible crop moves against the shake inside a spare
// margin. Works on every phone and needs no motion-sensor permission.

const W = 160;
const REACH = 9; // search, px of the small copy
const BLOCK = 20;
/** Part of the frame kept in reserve on each side. */
export const MARGIN = 0.07;

type Grey = Float32Array;

/** Shift (px, sub-pixel) of one block; null when it has nothing to hold on to. */
function match(a: Grey, b: Grey, w: number, x0: number, y0: number): [number, number] | null {
  const n = REACH * 2 + 1, cost = new Float32Array(n * n);
  let best = 0, sum = 0;
  for (let dy = -REACH; dy <= REACH; dy++)
    for (let dx = -REACH; dx <= REACH; dx++) {
      let s = 0;
      for (let y = 0; y < BLOCK; y += 2) {
        const p = (y0 + y) * w + x0, q = p + dy * w + dx;
        for (let x = 0; x < BLOCK; x += 2) s += Math.abs(a[p + x] - b[q + x]);
      }
      const i = (dy + REACH) * n + dx + REACH;
      cost[i] = s;
      sum += s;
      if (s < cost[best]) best = i;
    }
  const X = best % n, Y = (best / n) | 0;
  if (cost[best] > (sum / cost.length) * 0.6 || !X || !Y || X === n - 1 || Y === n - 1) return null;
  const sub = (l: number, c: number, r: number) => (l - r) / (2 * Math.max(l - c, r - c, 1e-6));
  return [X - REACH + sub(cost[best - 1], cost[best], cost[best + 1]), Y - REACH + sub(cost[best - n], cost[best], cost[best + n])];
}

const median = (v: number[]) => v.sort((p, q) => p - q)[v.length >> 1];

/** Movement of the whole picture: the middle of all blocks, so a person walking through does not count. */
export function shift(a: Grey, b: Grey, w: number, h: number): [number, number] {
  const xs: number[] = [], ys: number[] = [], nx = 5, ny = 4, E = REACH;
  for (let j = 0; j < ny; j++)
    for (let i = 0; i < nx; i++) {
      const m = match(a, b, w, Math.round(E + ((w - BLOCK - 2 * E) * i) / (nx - 1)), Math.round(E + ((h - BLOCK - 2 * E) * j) / (ny - 1)));
      if (m) { xs.push(m[0]); ys.push(m[1]); }
    }
  return xs.length < 4 ? [0, 0] : [median(xs), median(ys)];
}

export class Stabilizer {
  private c = document.createElement('canvas');
  private x = this.c.getContext('2d', { willReadFrequently: true })!;
  private last: Grey | null = null;
  /** How far the real camera is from the smooth path, in frame fractions */
  private off = [0, 0];

  /** Feed every frame once; returns where the crop has to move, as fractions of the frame. */
  update(src: CanvasImageSource, w: number, h: number): [number, number] {
    // The long side is always 160 px, so upright and lying phones cost the same
    const k = W / Math.max(w, h), cw = Math.max(64, Math.round(w * k)), ch = Math.max(64, Math.round(h * k));
    if (this.c.width !== cw || this.c.height !== ch) {
      Object.assign(this.c, { width: cw, height: ch });
      this.last = null;
    }
    this.x.drawImage(src, 0, 0, cw, ch);
    const d = this.x.getImageData(0, 0, cw, ch).data, g = new Float32Array(cw * ch);
    for (let i = 0; i < g.length; i++) g[i] = d[i * 4] * 0.3 + d[i * 4 + 1] * 0.6 + d[i * 4 + 2] * 0.1;
    if (this.last) {
      const [mx, my] = shift(this.last, g, cw, ch);
      this.off = [mx / cw, my / ch].map((m, i) => {
        const v = this.off[i] + m, far = Math.min(1, Math.abs(v) / MARGIN);
        // Back to the centre: barely while the shake is small, quickly near the edge, so that a pan stays a pan
        return Math.min(MARGIN, Math.max(-MARGIN, v * (1 - 0.015 - 0.12 * far ** 3)));
      });
    }
    this.last = g;
    return [this.off[0], this.off[1]];
  }
}
