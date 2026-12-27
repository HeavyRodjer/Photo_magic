import { linToSrgb } from './look';

// Procedural night street with known ground truth: used as the in-app demo photo.

export interface Scene {
  w: number;
  h: number;
  clean: ImageData;
  flared: ImageData;
}

export function demoScene(w = 1600, h = 1200): Scene {
  let seed = 11;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  const c = Object.assign(document.createElement('canvas'), { width: w, height: h });
  const x = c.getContext('2d', { willReadFrequently: true })!;
  const u = w / 1600;
  const sky = x.createLinearGradient(0, 0, 0, h * 0.62);
  sky.addColorStop(0, '#0b1020');
  sky.addColorStop(1, '#27283c');
  x.fillStyle = sky;
  x.fillRect(0, 0, w, h);
  for (let i = 0; i < 13; i++) {
    const bw = (90 + rnd() * 120) * u, bh = (240 + rnd() * 330) * u, bx = i * 130 * u - 40 * u, by = h * 0.64 - bh;
    x.fillStyle = `hsl(${220 + rnd() * 30} 16% ${8 + rnd() * 7}%)`;
    x.fillRect(bx, by, bw, bh);
    for (let yy = by + 16 * u; yy < h * 0.62; yy += 30 * u)
      for (let xx = bx + 12 * u; xx < bx + bw - 14 * u; xx += 24 * u)
        if (rnd() < 0.32) {
          x.fillStyle = `hsl(${32 + rnd() * 20} ${40 + rnd() * 30}% ${24 + rnd() * 22}%)`;
          x.fillRect(xx, yy, 11 * u, 15 * u);
        }
  }
  const road = x.createLinearGradient(0, h * 0.62, 0, h);
  road.addColorStop(0, '#1c1c22');
  road.addColorStop(1, '#34323a');
  x.fillStyle = road;
  x.fillRect(0, h * 0.62, w, h);
  x.fillStyle = '#8b8877';
  for (let i = 0; i < 6; i++) {
    const t = i / 6, y = h * (0.66 + t * t * 0.36), s = (0.2 + t) * u;
    x.beginPath();
    x.moveTo(w * 0.5 - 9 * s, y);
    x.lineTo(w * 0.5 + 9 * s, y);
    x.lineTo(w * 0.5 + 13 * s, y + 46 * s);
    x.lineTo(w * 0.5 - 13 * s, y + 46 * s);
    x.fill();
  }
  const lamps = [
    { x: 0.27, y: 0.3, r: 15, c: [1, 0.86, 0.6] },
    { x: 0.71, y: 0.24, r: 17, c: [1, 0.9, 0.7] },
    { x: 0.55, y: 0.6, r: 9, c: [0.93, 0.96, 1] },
    { x: 0.6, y: 0.6, r: 9, c: [0.93, 0.96, 1] },
    { x: 0.12, y: 0.55, r: 7, c: [1, 0.25, 0.16] },
  ];
  x.strokeStyle = '#17171c';
  x.lineWidth = 9 * u;
  for (const l of lamps.slice(0, 2)) {
    x.beginPath();
    x.moveTo(l.x * w, l.y * h);
    x.lineTo(l.x * w, h * 0.72);
    x.stroke();
  }
  const img = x.getImageData(0, 0, w, h);
  const toLin = Float32Array.from({ length: 256 }, (_, i) => (i <= 10 ? i / 255 / 12.92 : ((i / 255 + 0.055) / 1.055) ** 2.4));
  const clean = new ImageData(w, h), flared = new ImageData(w, h);
  const smear = 0.62; // direction of the grease smear on the lens, rad
  for (let yy = 0, i = 0; yy < h; yy++)
    for (let xx = 0; xx < w; xx++, i += 4) {
      const n = (rnd() + rnd() - 1) * 0.006;
      const v = [0, 1, 2].map((k) => Math.max(0, toLin[img.data[i + k]] * (1 + n * 6) + n));
      const f = [0, 0, 0];
      for (const l of lamps) {
        const dx = xx - l.x * w, dy = yy - l.y * h, d = Math.hypot(dx, dy) / u, r = l.r;
        const body = Math.max(0, Math.min(1, (r - d) * 0.6 + 0.5));
        const pool = 0.035 / (1 + (d / 70) ** 2); // real light on the scene, not a flare
        for (let k = 0; k < 3; k++) v[k] += body * 3 * l.c[k] + pool * l.c[k] * (0.4 + v[k] * 6);
        const P = (r / 15) ** 2;
        let g = 0.3 * P * Math.exp(-d / 34) + (0.05 * P) / (1 + (d / 95) ** 2);
        for (const [a, amp, wd] of [[smear, 0.62, 3.6], [smear + 1.571, 0.16, 2.6], [smear + 0.8, 0.12, 2.2]] as const) {
          const t = Math.abs(dx * Math.cos(a) + dy * Math.sin(a)) / u, s = (-dx * Math.sin(a) + dy * Math.cos(a)) / u;
          const ww = wd + t * 0.006;
          g += (amp * P * Math.exp(-0.5 * (s / ww) ** 2)) / (1 + t / 42) * Math.exp(-t / (amp > 0.5 ? 520 : 170));
        }
        for (let k = 0; k < 3; k++) f[k] += g * l.c[k];
      }
      for (let k = 0; k < 3; k++) {
        clean.data[i + k] = Math.round(255 * linToSrgb(Math.min(1, v[k])));
        flared.data[i + k] = Math.round(255 * linToSrgb(Math.min(1, v[k] + f[k])));
      }
      clean.data[i + 3] = flared.data[i + 3] = 255;
    }
  return { w, h, clean, flared };
}

export async function demoBlob(): Promise<Blob> {
  const s = demoScene();
  const c = Object.assign(document.createElement('canvas'), { width: s.w, height: s.h });
  c.getContext('2d')!.putImageData(s.flared, 0, 0);
  return new Promise((ok, no) => c.toBlob((b) => (b ? ok(b) : no(new Error('encode'))), 'image/jpeg', 0.96));
}
