import type { LiveEngine, LiveOptions } from '../../engine/liveEngine';
import type { Ratio } from '../../lib/settings';

/** Largest centred crop (0..1) of a w x h frame with the given ratio and digital zoom. Ratios follow the frame orientation. */
export function cropFor(w: number, h: number, ratio: Ratio, zoom: number): [number, number, number, number] {
  let r = { '4:3': 4 / 3, '3:2': 3 / 2, '16:9': 16 / 9, '1:1': 1, '9:16': 9 / 16 }[ratio];
  if (h > w && r > 1) r = 1 / r;
  const f = w / h;
  const cw = (f > r ? r / f : 1) / zoom, ch = (f > r ? 1 : f / r) / zoom;
  return [(1 - cw) / 2, (1 - ch) / 2, cw, ch];
}

type StillCapture = { takePhoto(): Promise<Blob> };
declare global {
  interface Window { ImageCapture?: new (t: MediaStreamTrack) => StillCapture }
}

/** Hand shake blurs some frames more than others: of a few in a row the sharpest one is kept. */
async function sharpest(video: HTMLVideoElement): Promise<ImageBitmap> {
  const c = Object.assign(document.createElement('canvas'), { width: 256, height: 256 }), x = c.getContext('2d', { willReadFrequently: true })!;
  let best: ImageBitmap | null = null, top = -1;
  for (let n = 0; n < 5; n++) {
    if (n) await new Promise((r) => setTimeout(r, 40));
    const f = await createImageBitmap(video), k = Math.min(f.width, f.height, 768);
    x.drawImage(f, (f.width - k) / 2, (f.height - k) / 2, k, k, 0, 0, 256, 256);
    const d = x.getImageData(0, 0, 256, 256).data;
    let s = 0;
    for (let i = 0; i < d.length - 1028; i += 4) s += (d[i + 1] - d[i + 5]) ** 2 + (d[i + 1] - d[i + 1025]) ** 2;
    if (s > top) {
      best?.close();
      best = f;
      top = s;
    } else f.close();
  }
  return best!;
}

/** Full sensor still when the browser has ImageCapture (Android Chrome), otherwise the full-size video frame (iOS). */
/** The viewfinder as a thumbnail: to draw one from the shot itself would hold the picture for a second */
export async function thumbOf(eng: LiveEngine, video: HTMLVideoElement, o: LiveOptions): Promise<Blob | undefined> {
  eng.draw(video, { ...o, zebra: 0, peaking: false }, performance.now(), false);
  const { canvas } = eng, k = Math.min(1, 512 / Math.max(canvas.width, canvas.height)), cv = Object.assign(document.createElement('canvas'), { width: Math.round(canvas.width * k), height: Math.round(canvas.height * k) }), g = cv.getContext('2d')!;
  if (o.mirror) g.setTransform(-1, 0, 0, 1, cv.width, 0);
  g.drawImage(canvas, 0, 0, cv.width, cv.height);
  return new Promise((ok) => cv.toBlob((b) => ok(b ?? undefined), 'image/jpeg', 0.82));
}

export async function takeStill(video: HTMLVideoElement, track: MediaStreamTrack | null, ratio: Ratio, zoom: number): Promise<{ blob: Blob; w: number; h: number; native: boolean }> {
  let src: ImageBitmap | HTMLVideoElement = video, w = video.videoWidth, h = video.videoHeight, blob: Blob | null = null;
  if (window.ImageCapture && track?.readyState === 'live') {
    try {
      const b = await Promise.race([new window.ImageCapture(track).takePhoto(), new Promise<never>((_, no) => setTimeout(() => no(new Error('timeout')), 3500))]);
      const bmp = await createImageBitmap(b);
      if (bmp.width * bmp.height >= w * h) {
        src = bmp;
        w = bmp.width;
        h = bmp.height;
        blob = b;
      } else bmp.close();
    } catch {
      /* fall back to the video frame */
    }
  }
  if (!w || !h) throw new Error('NO_FRAME');
  if (src === video) src = await sharpest(video).catch(() => video);
  const native = !!blob;
  // Some phones stream 16:9 but take 4:3 photos: keep only what the viewfinder showed
  const vr = video.videoWidth / video.videoHeight, f = w / h, same = !native || w > h !== video.videoWidth > video.videoHeight;
  const bw = same || f < vr ? 1 : vr / f, bh = same || f > vr ? 1 : f / vr;
  const i = cropFor(w * bw, h * bh, ratio, zoom);
  const c = [(1 - bw) / 2 + i[0] * bw, (1 - bh) / 2 + i[1] * bh, i[2] * bw, i[3] * bh];
  if (blob && c[2] > 0.995 && c[3] > 0.995) {
    (src as ImageBitmap).close();
    return { blob, w, h, native };
  }
  const cw = Math.round(c[2] * w), ch = Math.round(c[3] * h);
  const cv = Object.assign(document.createElement('canvas'), { width: cw, height: ch });
  cv.getContext('2d')!.drawImage(src, Math.round(c[0] * w), Math.round(c[1] * h), cw, ch, 0, 0, cw, ch);
  if (src !== video) (src as ImageBitmap).close();
  const out = await new Promise<Blob>((ok, no) => cv.toBlob((b) => (b ? ok(b) : no(new Error('ENCODE'))), 'image/jpeg', 0.98));
  cv.width = cv.height = 0;
  return { blob: out, w: cw, h: ch, native };
}
