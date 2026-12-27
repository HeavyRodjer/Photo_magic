import { useCallback, useEffect, useRef, useState } from 'react';

export type CamStatus = 'idle' | 'requesting' | 'ready' | 'denied' | 'none' | 'busy' | 'insecure' | 'ended';
export type Facing = 'environment' | 'user';

interface Range { min: number; max: number; step?: number }
/** Image-capture fields that TypeScript's DOM lib does not know. */
export interface Caps {
  zoom?: Range;
  exposureCompensation?: Range;
  iso?: Range;
  colorTemperature?: Range;
  focusDistance?: Range;
  exposureTime?: Range;
  torch?: boolean;
  exposureMode?: string[];
  whiteBalanceMode?: string[];
  focusMode?: string[];
}
type Extra = Partial<Record<'zoom' | 'exposureCompensation' | 'iso' | 'colorTemperature' | 'focusDistance', number>> & { torch?: boolean; exposureMode?: string; whiteBalanceMode?: string; focusMode?: string };

const range = (r: unknown): Range | undefined => {
  const v = r as Range | undefined;
  return v && typeof v.min === 'number' && typeof v.max === 'number' && v.max > v.min ? v : undefined;
};
function readCaps(track: MediaStreamTrack): Caps {
  try {
    const c = (track.getCapabilities?.() ?? {}) as Record<string, unknown>;
    const list = (v: unknown) => (Array.isArray(v) ? (v as string[]) : undefined);
    return {
      zoom: range(c.zoom), exposureCompensation: range(c.exposureCompensation), iso: range(c.iso), colorTemperature: range(c.colorTemperature),
      focusDistance: range(c.focusDistance), exposureTime: range(c.exposureTime),
      torch: c.torch === true || (Array.isArray(c.torch) && c.torch.includes(true)),
      exposureMode: list(c.exposureMode), whiteBalanceMode: list(c.whiteBalanceMode), focusMode: list(c.focusMode),
    };
  } catch {
    return {};
  }
}

const errName = (e: unknown) => (e && typeof e === 'object' && 'name' in e ? String((e as { name: unknown }).name) : '');
const stop = (s: MediaStream | null) => s?.getTracks().forEach((t) => t.stop());

/** Highest resolution first, then anything that works. */
async function acquire(facing: Facing, deviceId?: string): Promise<MediaStream> {
  const who: MediaTrackConstraints = deviceId ? { deviceId: { exact: deviceId } } : { facingMode: { ideal: facing } };
  const tries: MediaTrackConstraints[] = [
    { ...who, width: { ideal: 4032 }, height: { ideal: 3024 }, frameRate: { ideal: 30 } },
    { ...who, width: { ideal: 1920 }, height: { ideal: 1440 } },
    who,
  ];
  let last: unknown;
  for (const video of tries) {
    try {
      return await navigator.mediaDevices.getUserMedia({ video, audio: false });
    } catch (e) {
      last = e;
      if (!['OverconstrainedError', 'NotReadableError', 'AbortError'].includes(errName(e))) throw e;
    }
  }
  throw last;
}

/**
 * Live camera with whatever manual control the browser really gives. Anything missing from `caps` is done in WebGL by
 * the caller, so iOS Safari (no ISO / shutter / EV access) never gets an error, only another telemetry label.
 */
export function useCamera(enabled: boolean, facing: Facing) {
  const [stream, setStream] = useState<MediaStream | null>(null);
  const [status, setStatus] = useState<CamStatus>('idle');
  const [caps, setCaps] = useState<Caps>({});
  const [ultra, setUltra] = useState<string>();
  const [deviceId, setDeviceId] = useState<string>();
  const [attempt, setAttempt] = useState(0);
  const track = useRef<MediaStreamTrack | null>(null);

  useEffect(() => setDeviceId(undefined), [facing]);

  useEffect(() => {
    if (!enabled) return setStatus('idle');
    if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) return setStatus('insecure');
    let gone = false, own: MediaStream | null = null;
    setStatus('requesting');
    acquire(facing, deviceId).then(
      async (s) => {
        if (gone) return stop(s);
        own = s;
        const t = s.getVideoTracks()[0];
        track.current = t;
        t.addEventListener('ended', () => {
          if (gone) return;
          setStream(null);
          setStatus('ended');
        });
        setCaps(readCaps(t));
        setStream(s);
        setStatus('ready');
        const list = await navigator.mediaDevices.enumerateDevices().catch(() => []);
        const u = list.find((d) => d.kind === 'videoinput' && /ultra[- ]?wide|ультрашир|надшир/i.test(d.label) && !/front|фронт/i.test(d.label));
        if (!gone) setUltra(facing === 'environment' ? u?.deviceId : undefined);
      },
      (e: unknown) => {
        if (gone) return;
        const n = errName(e);
        setStatus(/NotAllowed|Security|Permission/.test(n) ? 'denied' : /NotFound|Overconstrained|DevicesNotFound/.test(n) ? 'none' : 'busy');
      },
    );
    return () => {
      gone = true;
      stop(own);
      track.current = null;
      setStream(null);
    };
  }, [enabled, facing, deviceId, attempt]);

  // iOS stops the camera in the background without an 'ended' event: reopen it on return.
  useEffect(() => {
    const onShow = () => {
      if (document.visibilityState === 'visible' && enabled && track.current && track.current.readyState !== 'live') setAttempt((a) => a + 1);
    };
    document.addEventListener('visibilitychange', onShow);
    return () => document.removeEventListener('visibilitychange', onShow);
  }, [enabled]);

  /** Returns false when the hardware refused; the caller then falls back to WebGL. */
  const apply = useCallback(async (x: Extra) => {
    try {
      await track.current?.applyConstraints({ advanced: [x as MediaTrackConstraintSet] });
      return !!track.current;
    } catch {
      return false;
    }
  }, []);

  return { stream, status, caps, apply, ultra, isUltra: !!ultra && deviceId === ultra, useUltra: (on: boolean) => setDeviceId(on ? ultra : undefined), retry: () => setAttempt((a) => a + 1), track };
}
export type Camera = ReturnType<typeof useCamera>;
