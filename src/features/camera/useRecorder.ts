import { useCallback, useEffect, useRef, useState } from 'react';

const TYPES = ['video/mp4;codecs=avc1.640028,mp4a.40.2', 'video/mp4', 'video/webm;codecs=vp9,opus', 'video/webm'];
export interface Clip { blob: Blob; url: string; name: string }

/** Records what the viewfinder canvas shows, with sound when the microphone is allowed. */
export function useRecorder(onFail: () => void) {
  const [since, setSince] = useState<number | null>(null);
  const [clip, setClip] = useState<Clip | null>(null);
  const rec = useRef<MediaRecorder | null>(null);
  const starting = useRef(false);
  const fail = useRef(onFail);
  fail.current = onFail;

  const stop = useCallback(() => {
    if (rec.current?.state === 'recording') rec.current.stop();
  }, []);
  const start = useCallback(async (canvas: HTMLCanvasElement) => {
    if (starting.current || rec.current) return;
    starting.current = true;
    let mic: MediaStream | null = null;
    try {
      mic = await navigator.mediaDevices.getUserMedia({ audio: true }).catch(() => null);
      if (!canvas.isConnected) throw new Error('GONE');
      const out = canvas.captureStream(30);
      mic?.getAudioTracks().forEach((a) => out.addTrack(a));
      const mimeType = TYPES.find((m) => MediaRecorder.isTypeSupported(m));
      const r = new MediaRecorder(out, { mimeType, videoBitsPerSecond: 12_000_000 }), parts: Blob[] = [];
      r.ondataavailable = (e) => e.data.size && parts.push(e.data);
      r.onstop = () => {
        out.getTracks().forEach((x) => x.stop());
        rec.current = null;
        setSince(null);
        if (!parts.length) return fail.current();
        const type = (r.mimeType || mimeType || 'video/mp4').split(';')[0], blob = new Blob(parts, { type });
        const d = new Date(), p = (v: number) => String(v).padStart(2, '0');
        setClip({ blob, url: URL.createObjectURL(blob), name: `OL_${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}_${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}.${type.includes('mp4') ? 'mp4' : 'webm'}` });
      };
      r.start(1000); // in pieces: a long clip is not lost if the end goes wrong
      rec.current = r;
      setSince(Date.now());
    } catch {
      mic?.getTracks().forEach((x) => x.stop());
      fail.current();
    } finally {
      starting.current = false;
    }
  }, []);
  // A phone suspends the page in the background: finish the clip while it still can
  useEffect(() => {
    const f = () => document.hidden && stop();
    document.addEventListener('visibilitychange', f);
    return () => {
      document.removeEventListener('visibilitychange', f);
      stop();
    };
  }, [stop]);
  const drop = useCallback(() => setClip((c) => {
    if (c) URL.revokeObjectURL(c.url);
    return null;
  }), []);
  return { since, clip, start, stop, drop };
}
