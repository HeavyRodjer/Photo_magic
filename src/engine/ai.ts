import type { AiLayer } from './erase';

// Optional "bring your own key" de-flare. The provider only ever proposes pixels: the answer is reduced to the flare
// mask (people excluded) and goes through the same erase layer + Face Lock shader as a local stroke.

export type AiProvider = 'openai' | 'fal' | 'custom';
export interface AiConfig {
  provider: AiProvider;
  /** Key of the current provider. The others wait in `keys`: a key is never sent to a provider it was not entered for. */
  key: string;
  keys: Partial<Record<AiProvider, string>>;
  model: string;
  /** Custom endpoint / proxy URL */
  url: string;
}
export const AI_MODELS: Record<AiProvider, string> = { openai: 'gpt-image-2.6-sunburst', fal: 'fal-ai/flux-pro/v1/fill', custom: '' };
export const aiReady = (c: AiConfig) => (c.provider === 'custom' ? /^https:\/\/|^http:\/\/localhost/.test(c.url) : c.key.trim().length > 8);

const MIN_PIXELS = 655_360;
const PROMPT =
  'Remove only the optical lens flare streaks, light rays and glare inside the mask. Reconstruct the night background that is behind them with the same lighting, noise and sharpness. ' +
  'Preserve background realism. Do not add objects. Do not alter people. Do not change anything outside the mask.';

const toBlob = (c: HTMLCanvasElement) => new Promise<Blob>((ok, no) => c.toBlob((b) => (b ? ok(b) : no(new Error('encode'))), 'image/png'));
const toUrl = (c: HTMLCanvasElement) => c.toDataURL('image/png');

/** Binary flare mask minus people. `flare` and `people` are 0..255 maps of the same size. */
export function buildMask(flare: Uint8Array, people: Uint8Array): Uint8Array {
  return flare.map((v, i) => (v > 40 && people[i] <= 8 ? 255 : 0));
}

/** Size both providers accept: multiples of 16, at least 0.66 MP, sides within 1:3 (a longer photo is squeezed and unsqueezed back). */
export function requestSize(w: number, h: number): [number, number] {
  const k = Math.max(1, Math.sqrt(MIN_PIXELS / (w * h)));
  const up = (v: number) => Math.ceil(v / 16) * 16;
  const W = up(w * k), H = up(h * k);
  return [Math.max(W, up(H / 3)), Math.max(H, up(W / 3))];
}

async function fail(r: Response): Promise<never> {
  const t = await r.text().catch(() => '');
  let msg = t.slice(0, 200);
  try {
    const j = JSON.parse(t);
    msg = j.error?.message ?? j.detail ?? j.message ?? msg;
  } catch { /* plain text */ }
  throw new Error(`${r.status}: ${typeof msg === 'string' ? msg : JSON.stringify(msg).slice(0, 200)}`);
}

export async function aiDeflare(cfg: AiConfig, photo: HTMLCanvasElement, mask: Uint8Array, signal?: AbortSignal): Promise<AiLayer> {
  const { width: w, height: h } = photo;
  const [W, H] = requestSize(w, h);
  const mk = () => Object.assign(document.createElement('canvas'), { width: W, height: H });
  const m1 = Object.assign(document.createElement('canvas'), { width: w, height: h });
  const id = new ImageData(w, h);
  const openai = cfg.provider === 'openai';
  // OpenAI: transparent = editable. Others: white = editable.
  for (let i = 0; i < mask.length; i++) id.data.set(openai ? [0, 0, 0, mask[i] ? 0 : 255] : [mask[i], mask[i], mask[i], 255], i * 4);
  m1.getContext('2d')!.putImageData(id, 0, 0);
  const img = mk(), msk = mk();
  img.getContext('2d')!.drawImage(photo, 0, 0, W, H);
  const mc = msk.getContext('2d')!;
  mc.imageSmoothingEnabled = false;
  mc.drawImage(m1, 0, 0, W, H);

  let result: Blob;
  if (openai) {
    const f = new FormData();
    f.set('model', cfg.model || AI_MODELS.openai);
    f.set('prompt', PROMPT);
    f.set('size', `${W}x${H}`);
    f.set('quality', 'high');
    f.append('image[]', await toBlob(img), 'photo.png');
    f.set('mask', await toBlob(msk), 'mask.png');
    const r = await fetch('https://api.openai.com/v1/images/edits', { method: 'POST', headers: { Authorization: `Bearer ${cfg.key.trim()}` }, body: f, signal });
    if (!r.ok) await fail(r);
    const b64 = (await r.json()).data?.[0]?.b64_json;
    if (!b64) throw new Error('Empty response');
    result = await (await fetch(`data:image/png;base64,${b64}`)).blob();
  } else {
    const fal = cfg.provider === 'fal';
    const url = fal ? `https://fal.run/${cfg.model || AI_MODELS.fal}` : cfg.url;
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (cfg.key.trim()) headers.Authorization = `${fal ? 'Key' : 'Bearer'} ${cfg.key.trim()}`;
    const body = { prompt: PROMPT, image_url: toUrl(img), mask_url: toUrl(msk), num_images: 1, output_format: 'png', ...(fal ? { sync_mode: true } : { model: cfg.model || undefined }) };
    const r = await fetch(url, { method: 'POST', headers, body: JSON.stringify(body), signal });
    if (!r.ok) await fail(r);
    if (r.headers.get('content-type')?.startsWith('image/')) result = await r.blob();
    else {
      const j = await r.json();
      const out = j.images?.[0]?.url ?? j.image?.url ?? j.url ?? (Array.isArray(j.output) ? j.output[0] : j.output);
      if (typeof out !== 'string' || !/^(https:|data:image\/)/.test(out)) throw new Error('Empty response');
      result = await (await fetch(out, { signal })).blob();
    }
  }

  const bmp = await createImageBitmap(result);
  if (Math.min(bmp.width, bmp.height) < 256) throw new Error(`${bmp.width}×${bmp.height} px`); // a placeholder, not a photo
  const c = Object.assign(document.createElement('canvas'), { width: w, height: h });
  const x = c.getContext('2d', { willReadFrequently: true })!;
  x.drawImage(bmp, 0, 0, w, h);
  bmp.close();
  const data = x.getImageData(0, 0, w, h).data;
  // Everything outside the mask is discarded here, before it can reach the picture.
  for (let i = 0; i < mask.length; i++) {
    if (mask[i]) data[i * 4 + 3] = 255;
    else data.fill(0, i * 4, i * 4 + 4);
  }
  return { w, h, data };
}
