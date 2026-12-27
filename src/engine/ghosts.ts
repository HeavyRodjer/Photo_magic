import { findLights, type Lin } from './analysis';
import type { EraseOp } from './params';

// A bright lamp is mirrored between the lenses: a small mint-green copy of it hangs on the other side of the middle of the photo.
// Leaves are green too, but with little blue in them, and they do not sit right opposite a lamp.
// One such match proves nothing (a green sign may stand there), so at least two lamps must have copies shifted by the same distance.

type Spot = Extract<EraseOp, { kind: 'spot' }>;

/** How much more green than red there is in a pixel, if there is enough blue with it; 0 for anything else. */
const mint = (d: Float32Array, i: number) => Math.max(0, Math.min(d[i + 1] - 1.25 * d[i], (d[i + 2] - 0.34 * d[i + 1]) * 3));

export function findGhosts(img: Lin, people: Uint8Array | null): Spot[] {
  const { w, h, d } = img, D = Math.max(w, h), reach = D * 0.028, all: { x: number; y: number; r: number; dx: number; dy: number; lx: number; ly: number; red: number; blue: number }[] = [];
  for (const l of findLights(img, 88, 24)) {
    if (l.r < 2.5) continue;
    const mx = w - l.x, my = h - l.y;
    if (Math.hypot(mx - l.x, my - l.y) < D * 0.05) continue; // near the middle a lamp and its copy cannot be told apart
    let top = 0, x0 = 0, y0 = 0;
    const at = (x: number, y: number) => {
      let s = 0;
      for (let v = -1; v <= 1; v++) for (let u = -1; u <= 1; u++) s += mint(d, (Math.min(h - 1, Math.max(0, y + v)) * w + Math.min(w - 1, Math.max(0, x + u))) * 3);
      return s / 9;
    };
    for (let y = Math.ceil(my - reach); y <= my + reach; y++) for (let x = Math.ceil(mx - reach); x <= mx + reach; x++) {
      if (x < 2 || y < 2 || x >= w - 2 || y >= h - 2 || Math.hypot(x - mx, y - my) > reach) continue;
      const v = at(x, y);
      if (v > top) { top = v; x0 = x; y0 = y; }
    }
    if (top < 0.012 || (people && people[y0 * w + x0] > 8)) continue;
    // Its middle and size: everything mint around the brightest point
    const R = Math.ceil(D * 0.03);
    let sum = 0, red = 0, green = 0, blue = 0, sx = 0, sy = 0, s2 = 0, rim = 0, n = 0;
    for (let v = -R; v <= R; v++) for (let u = -R; u <= R; u++) {
      const x = x0 + u, y = y0 + v, q = Math.hypot(u, v);
      if (x < 0 || y < 0 || x >= w || y >= h || q > R) continue;
      const e = mint(d, (y * w + x) * 3);
      if (q > R * 0.75) { rim += e; n++; }
      if (e < top * 0.2) continue;
      const j = (y * w + x) * 3;
      red += d[j]; green += d[j + 1]; blue += d[j + 2];
      sum += e; sx += e * x; sy += e * y; s2 += e * q * q;
    }
    const size = Math.sqrt(s2 / (sum || 1)) * 2.2;
    if (rim / (n || 1) > top * 0.06 || size > R * 0.8 || size < 2) continue; // a green lamp lights up more than itself, a green sign is larger
    const x = sx / sum, y = sy / sum;
    all.push({ x, y, r: Math.max(5, size * 1.5) / D, dx: x - mx, dy: y - my, lx: l.x, ly: l.y, red: red / green, blue: blue / green });
  }
  const near = D * 0.004, out: Spot[] = [];
  for (const p of all) {
    const twin = all.some((q) => Math.hypot(q.dx - p.dx, q.dy - p.dy) < near && Math.hypot(q.lx - p.lx, q.ly - p.ly) > D * 0.08 && Math.abs(q.red - p.red) < 0.2 && Math.abs(q.blue - p.blue) < 0.2);
    if (twin && !out.some((o) => Math.hypot(o.at[0] * w - p.x, o.at[1] * h - p.y) < (o.r + p.r) * D)) out.push({ kind: 'spot', at: [p.x / w, p.y / h], r: p.r, auto: true });
  }
  return out.slice(0, 6);
}
