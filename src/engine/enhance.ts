import type { Lin } from './analysis';
import { linToSrgb } from './look';
import type { Grade } from './params';

/** One-tap correction: gentle slider values read from the brightness of the photo. Night stays night, white stays white.
 *  `lamps`, 0..1: nothing gets brighter around lamps, or their glow would grow. */
export function enhance(img: Lin, lamps = 0): Partial<Grade> {
  const n = img.w * img.h, step = Math.max(1, Math.floor(n / 20000)), v: number[] = [];
  let colour = 0, hot = 0;
  for (let i = 0; i < n; i += step) {
    const r = img.d[i * 3], g = img.d[i * 3 + 1], b = img.d[i * 3 + 2];
    v.push(0.2126 * r + 0.7152 * g + 0.0722 * b);
    if (Math.max(r, g, b) > 0.7) hot++; // one channel is enough: yellow snow under a lamp or a neon sign has only its red near the limit
    colour += linToSrgb(Math.max(r, g, b)) - linToSrgb(Math.min(r, g, b));
  }
  colour /= v.length;
  const room = 1 - 0.85 * Math.min(1, Math.max(0, (hot / v.length - 0.015) / 0.07)); // how much brighter it may still get without burning out
  v.sort((a, b) => a - b);
  const at = (q: number) => linToSrgb(v[Math.floor(q * (v.length - 1))]), clamp = (x: number, a: number, b: number) => Math.round(Math.min(b, Math.max(a, x)));
  const black = at(0.01), mid = at(0.5), bright = at(0.9), top = at(0.99);
  const night = Math.min(1, Math.max(0, (0.42 - mid) / 0.2)); // 0 = day, 1 = night
  const lift = Math.min(1.3, Math.max(0, (0.52 - mid) / 0.3)); // how much light is missing; a bright photo is never darkened: its whites would turn grey
  const deep = 1 - 0.7 * Math.min(1, Math.max(0, (0.25 - mid) / 0.1)); // a starry sky or a dark street stays dark
  // How much fine detail there already is: grass or a print must not become hard, a soft photo may get more
  const { w, h } = img, tone = (i: number) => Math.sqrt(0.2126 * img.d[i * 3] + 0.7152 * img.d[i * 3 + 1] + 0.0722 * img.d[i * 3 + 2]);
  let fine = 0, seen = 0;
  for (let i = w + 1; i < n - w - 1; i += step) if (i % w && (i + 1) % w) { fine += Math.abs(tone(i) - (tone(i - 1) + tone(i + 1) + tone(i - w) + tone(i + w)) / 4); seen++; }
  const calm = 1 - lamps, exposure = clamp(lift * 28 * (1 - bright) * room * calm * deep, 0, 20);
  const crisp = h > 2 && seen ? Math.min(1, Math.max(0, (fine / seen - 0.018) / 0.025)) : 0;
  // No denoise here: it smears leaves and hair, and on a phone photo the camera has already done it
  return {
    exposure,
    highlights: -Math.min(clamp(lift * 26 * top, 0, 30), Math.round(exposure * 2.2)), // holds the lamps back while the rest gets brighter, and no more: white must not turn grey
    shadows: clamp((0.46 - at(0.35)) * 76 * calm * deep, 0, 28 * calm),
    whites: clamp((0.94 - top) * 160 * (1 - night) * room * calm, 0, 24),
    blacks: -clamp((black - 0.02) * 160 + night * Math.min(3, black * 60), 0, 18),
    contrast: clamp((14 - (bright - at(0.1)) * 12 - Math.max(0, mid - 0.55) * 24) * (0.4 + 0.6 * room) * calm, 2 * calm, 12),
    dehaze: clamp((black - 0.06) * 120 + night * 5, 0, 18),
    clarity: Math.round((20 - night * 4) * calm), // grain of a night photo must not grow with the detail
    sharp: Math.round((24 - night * 5) * (1 - 0.7 * crisp)),
    vibrance: clamp((22 - colour * 50 - night * 3) * room, 2, 16),
  };
}
