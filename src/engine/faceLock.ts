import type { FaceDetector, ImageSegmenter, ObjectDetector } from '@mediapipe/tasks-vision';
import { rest } from './pace';

// Face & Person Lock: on-device detection. Models and the WASM runtime are served from our own origin and cached by
// the service worker; the photo never leaves the device.

const BASE = import.meta.env.BASE_URL;
interface Models {
  face: FaceDetector;
  person: ObjectDetector;
  seg: ImageSegmenter;
}
let loading: Promise<Models> | null = null;

const MODEL_FILES = ['models/face.tflite', 'models/objects.tflite', 'models/person-seg.tflite', 'mediapipe/vision_wasm_internal.js', 'mediapipe/vision_wasm_internal.wasm'];
const coming = new Map<string, Promise<void>>();

/** Puts the files into the cache, each downloaded once, however many places ask for them at the same time. */
async function store(files: string[]) {
  if (!('caches' in window)) return;
  const c = await caches.open(CACHE);
  for (const f of files) {
    if (!coming.has(f)) coming.set(f, c.match(BASE + f).then((hit) => (hit ? undefined : c.add(BASE + f))).catch(() => undefined).finally(() => coming.delete(f)));
    await coming.get(f);
  }
}
function load(): Promise<Models> {
  loading ??= (async () => {
    const urls = new Map<string, string>();
    if (import.meta.env.PROD && 'caches' in window) {
      // Straight from the cache: on the first visit the service worker may not serve this page yet, and all would load twice
      await store(MODEL_FILES);
      const c = await caches.open(CACHE);
      for (const f of MODEL_FILES) if (!f.endsWith('.js')) await c.match(BASE + f).then(async (hit) => hit && urls.set(f, URL.createObjectURL(await hit.blob()))).catch(() => null);
    }
    const at = (f: string) => urls.get(f) ?? BASE + f;
    const mp = await import('@mediapipe/tasks-vision');
    const files = { wasmLoaderPath: `${BASE}mediapipe/vision_wasm_internal.js`, wasmBinaryPath: at('mediapipe/vision_wasm_internal.wasm') };
    // A canvas of its own for each task: when the browser takes a WebGL context away, the models are loaded again next time
    // (MediaPipe itself keeps using the dead context, which crashes Safari).
    const canvas = () => {
      const c = document.createElement('canvas');
      c.addEventListener('webglcontextlost', () => (loading = null));
      return c;
    };
    const m = (n: string) => ({ modelAssetPath: at(`models/${n}.tflite`), delegate: 'CPU' as const });
    const face = await mp.FaceDetector.createFromOptions(files, { canvas: canvas(), baseOptions: m('face'), runningMode: 'IMAGE', minDetectionConfidence: 0.5 });
    const person = await mp.ObjectDetector.createFromOptions(files, { canvas: canvas(), baseOptions: m('objects'), runningMode: 'IMAGE', scoreThreshold: 0.35, categoryAllowlist: ['person'], maxResults: 25 });
    const seg = await mp.ImageSegmenter.createFromOptions(files, { canvas: canvas(), baseOptions: m('person-seg'), runningMode: 'IMAGE', outputConfidenceMasks: true, outputCategoryMask: false });
    urls.forEach((u) => URL.revokeObjectURL(u));
    return { face, person, seg };
  })();
  loading.catch(() => (loading = null)); // allow a retry when the first load failed offline
  return loading;
}

interface Box { x: number; y: number; w: number; h: number }
const iou = (a: Box, b: Box) => {
  const x = Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x)), y = Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));
  return (x * y) / (a.w * a.h + b.w * b.h - x * y);
};

export interface PeopleMask {
  mask: Uint8Array;
  faces: number;
  people: number;
}

/** Soft 0..255 mask (same size as the canvas) of every person found. */
export async function detectPeople(src: HTMLCanvasElement): Promise<PeopleMask> {
  const { face, person, seg } = await load();
  const W = src.width, H = src.height;
  const crop = document.createElement('canvas');
  const cut = (b: Box, max: number) => {
    const k = Math.min(1.6, max / Math.max(b.w, b.h));
    crop.width = Math.max(1, Math.round(b.w * k));
    crop.height = Math.max(1, Math.round(b.h * k));
    crop.getContext('2d')!.drawImage(src, b.x, b.y, b.w, b.h, 0, 0, crop.width, crop.height);
    return k;
  };
  const clip = (b: Box): Box => {
    const x = Math.max(0, b.x), y = Math.max(0, b.y);
    return { x, y, w: Math.min(W, b.x + b.w) - x, h: Math.min(H, b.y + b.h) - y };
  };

  // The short-range face model only sees large faces: scan the whole frame, then overlapping tiles.
  const faces: Box[] = [];
  const grid = (n: number) => {
    const tiles: Box[] = [];
    // A very long strip is cut into eight pieces at most, not into hundreds of tiny squares
    const s = Math.max(Math.min(Math.max(W, H) / n * 1.3, W, H), Math.max(W, H) / 8), nx = Math.max(1, Math.ceil(W / s + 0.3)), ny = Math.max(1, Math.ceil(H / s + 0.3));
    for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) tiles.push({ x: nx > 1 ? ((W - s) * i) / (nx - 1) : 0, y: ny > 1 ? ((H - s) * j) / (ny - 1) : 0, w: Math.min(s, W), h: Math.min(s, H) });
    return tiles;
  };
  const lookFaces = async (t: Box, sure = 0) => {
    const k = cut(t, 640);
    for (const d of face.detect(crop).detections) {
      const b = d.boundingBox;
      if (!b || (d.categories[0]?.score ?? 1) < sure) continue;
      const f = { x: t.x + b.originX / k, y: t.y + b.originY / k, w: b.width / k, h: b.height / k };
      if (!faces.some((q) => iou(q, f) > 0.25)) faces.push(f);
    }
    await rest(); // keep the UI alive between tiles
  };

  const bodies: Box[] = [];
  const lookBodies = async (t: Box) => {
    const k = cut(t, 1024), whole = t.w === W && t.h === H;
    for (const d of person.detect(crop).detections) {
      const b = d.boundingBox;
      if (!b) continue;
      const f = { x: t.x + b.originX / k, y: t.y + b.originY / k, w: b.width / k, h: b.height / k };
      // A person cut by the edge of a tile is found whole by its neighbour or by the full frame
      if (!whole && (f.w > t.w * 0.9 || f.h > t.h * 0.98)) continue;
      if (!bodies.some((q) => iou(q, f) > 0.5)) bodies.push(f);
    }
    await rest();
  };
  const all = { x: 0, y: 0, w: W, h: H };
  for (const t of [all, ...grid(2), ...grid(3)]) await lookFaces(t);
  for (const t of [all, ...grid(2)]) await lookBodies(t);
  // Several people, or small ones: look again through a finer grid, where a face in a crowd is large enough to be seen
  if (bodies.length > 3 || bodies.some((b) => b.h < H * 0.4) || faces.some((f) => f.h < H * 0.07)) {
    for (const t of [...grid(4), ...grid(5)]) await lookFaces(t, 0.65);
    for (const t of [...grid(3), ...grid(4)]) await lookBodies(t);
  }
  // A wheel or a bush can pass for a face once. A real one is found again in a close-up and usually has a body.
  for (const f of faces.slice()) {
    const c = { x: f.x + f.w / 2, y: f.y + f.h / 2 }, body = bodies.some((b) => c.x > b.x && c.x < b.x + b.w && c.y > b.y && c.y < b.y + b.h * 0.6);
    if (body) continue;
    let best = 0;
    for (const z of [1.6, 2.4]) {
      const t = clip({ x: c.x - f.w * z * 0.5, y: c.y - f.h * z * 0.5, w: f.w * z, h: f.h * z }), k = cut(t, 256);
      for (const d of face.detect(crop).detections) {
        const b = d.boundingBox;
        if (b && iou({ x: t.x + b.originX / k, y: t.y + b.originY / k, w: b.width / k, h: b.height / k }, f) > 0.3) best = Math.max(best, d.categories[0]?.score ?? 0);
      }
    }
    const t = clip({ x: f.x + f.w * 0.25, y: f.y + f.h * 0.25, w: f.w * 0.5, h: f.h * 0.5 });
    cut(t, 16);
    const d = crop.getContext('2d')!.getImageData(0, 0, crop.width, crop.height).data, sum = [0, 0, 0];
    d.forEach((v, i) => i % 4 < 3 && (sum[i % 4] += v));
    const skin = sum[0] > sum[1] * 1.08 && sum[1] > sum[2] * 0.95 && sum[0] > sum[2] * 1.15;
    if (best < (skin ? 0.5 : 0.8)) faces.splice(faces.indexOf(f), 1);
  }
  for (const f of faces) {
    const c = { x: f.x + f.w / 2, y: f.y + f.h / 2 };
    if (!bodies.some((b) => c.x > b.x && c.x < b.x + b.w && c.y > b.y && c.y < b.y + b.h * 0.6)) bodies.push({ x: c.x - f.w * 1.9, y: f.y - f.h * 0.9, w: f.w * 3.8, h: f.h * 6 });
  }

  const m = new Float32Array(W * H);
  for (const raw of bodies) {
    const b = clip({ x: raw.x - raw.w * 0.12, y: raw.y - raw.h * 0.08, w: raw.w * 1.24, h: raw.h * 1.16 });
    if (b.w < 8 || b.h < 8) continue;
    cut(b, 512);
    const res = seg.segment(crop);
    const cm = res.confidenceMasks?.[res.confidenceMasks.length - 1];
    if (cm) {
      const a = cm.getAsFloat32Array(), mw = cm.width, mh = cm.height;
      for (let y = Math.floor(b.y); y < b.y + b.h && y < H; y++)
        for (let x = Math.floor(b.x); x < b.x + b.w && x < W; x++) {
          const u = Math.min(mw - 1, (((x - b.x) / b.w) * mw) | 0), v = Math.min(mh - 1, (((y - b.y) / b.h) * mh) | 0);
          const p = a[Math.max(0, v) * mw + Math.max(0, u)], i = y * W + x;
          if (p > m[i]) m[i] = p;
        }
    }
    res.close();
    await rest();
  }
  // The head itself is always locked, even where the silhouette model hesitates.
  for (const f of faces) {
    const cx = f.x + f.w / 2, cy = f.y + f.h * 0.4, rx = f.w * 0.72, ry = f.h * 0.92;
    for (let y = Math.max(0, Math.floor(cy - ry)); y < Math.min(H, cy + ry); y++)
      for (let x = Math.max(0, Math.floor(cx - rx)); x < Math.min(W, cx + rx); x++) if (((x - cx) / rx) ** 2 + ((y - cy) / ry) ** 2 < 1) m[y * W + x] = 1;
  }
  // One person is often boxed several times (whole, by half, by tile): a box mostly inside a larger one is not another person
  const kept: Box[] = [];
  for (const b of [...bodies].sort((p, q) => q.w * q.h - p.w * p.h)) {
    const inside = (q: Box) => (Math.max(0, Math.min(b.x + b.w, q.x + q.w) - Math.max(b.x, q.x)) * Math.max(0, Math.min(b.y + b.h, q.y + q.h) - Math.max(b.y, q.y))) / (b.w * b.h);
    if (!kept.some((q) => inside(q) > 0.6)) kept.push(b);
  }
  const count = kept.length;
  return { mask: feather(m, W, H), faces: faces.length, people: Math.max(count, faces.length) };
}

/** Threshold, grow a little, then soften outwards: the inside stays at exactly 255. */
function feather(m: Float32Array, w: number, h: number): Uint8Array {
  const r = Math.max(2, Math.round(Math.max(w, h) / 320));
  let a = m.map((v) => (v > 0.4 ? 1 : 0)), b = new Float32Array(a.length);
  const run = (f: (s: Float32Array, o: number, step: number, n: number, i: number, r: number) => number, rad: number) => {
    for (const hor of [true, false]) {
      const n = hor ? w : h, lines = hor ? h : w, step = hor ? 1 : w, line = hor ? w : 1;
      for (let j = 0; j < lines; j++) for (let i = 0; i < n; i++) b[j * line + i * step] = f(a, j * line, step, n, i, rad);
      [a, b] = [b, a];
    }
  };
  run((s, o, st, n, i, q) => { let v = 0; for (let k = Math.max(0, i - q); k <= Math.min(n - 1, i + q); k++) v = Math.max(v, s[o + k * st]); return v; }, r * 2);
  run((s, o, st, n, i, q) => { let v = 0; for (let k = -q; k <= q; k++) v += s[o + Math.min(n - 1, Math.max(0, i + k)) * st]; return v / (2 * q + 1); }, r);
  return Uint8Array.from(a, (v) => Math.round(Math.min(1, v * 1.04) * 255));
}

/** Same name as in vite.config.ts: the service worker serves the models from here. */
const CACHE = 'opticlab-models-v1';

/** Stores the models while the app is idle, so Face Lock works offline later. Resolves when they are really on disk. */
export async function warmModels() {
  if (!('caches' in window)) return;
  const c = await caches.open(CACHE);
  await store(MODEL_FILES);
  // Earlier versions kept a redraw network here (28 MB) that nothing uses any more
  for (const q of await c.keys()) if (/\/models\/heal\//.test(q.url)) await c.delete(q);
  // Only WebKit decodes HEIC by itself; elsewhere the decoder must be at hand offline too.
  if (!NEEDS_HEIC) return;
  await import('heic-to/csp').catch(() => null);
  // On the very first visit the service worker does not see this request yet, so the file is stored by hand
  for (const { name } of performance.getEntriesByType('resource')) if (HEIC_FILE.test(name) && !(await c.match(name))) await c.add(name).catch(() => null);
}
const NEEDS_HEIC = /Chrome\/|Firefox\//.test(navigator.userAgent), HEIC_FILE = /\/assets\/heic-to[^/]*\.js$/;

/** Is everything for work without a network on the device? */
export async function offlineReady() {
  if (!('caches' in window)) return false;
  const c = await caches.open(CACHE), models = await Promise.all(MODEL_FILES.map((f) => c.match(BASE + f)));
  return models.every(Boolean) && (!NEEDS_HEIC || (await c.keys()).some((r) => HEIC_FILE.test(r.url)));
}
