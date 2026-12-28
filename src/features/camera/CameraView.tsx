import { useCallback, useEffect, useRef, useState, type PointerEvent as RPointer, type ReactNode } from 'react';
import { Activity, AlignCenter, Camera as CameraIcon, Crop, FolderOpen, Grid3x3, Image as ImageIcon, RotateCcw, Settings, Sparkles, SwitchCamera, Timer, TriangleAlert, Vibrate, Video, Zap, ZapOff, Download, Share } from 'lucide-react';
import { Button, IconButton, Note, Ruler, Sheet, Spinner, cx } from '../../components/ui';
import { LiveEngine, type Histogram, type LiveOptions } from '../../engine/liveEngine';
import { LOOKS, lookById } from '../../engine/look';
import { defaultEdits, ZERO_GRADE } from '../../engine/params';
import { MARGIN, Stabilizer } from '../../engine/stabilizer';
import { navigate } from '../../lib/router';
import { useSettings, type Grid, type Ratio } from '../../lib/settings';
import { hold } from '../../engine/pace';
import { addShot, isUnsaved, useLibrary } from '../../lib/storage';
import { uiStore } from '../../lib/ui';
import { useWakeLock } from '../../lib/useWakeLock';
import { useT } from '../../strings';
import { useImport } from '../library/useImport';
import { Thumb } from '../library/Thumb';
import { LookStrip } from '../editor/LookStrip';
import { saveBlob } from '../editor/ExportSheet';
import { cropFor, takeStill, thumbOf } from './capture';
import { GridOverlay, HistogramView, LevelOverlay } from './overlays';
import { useCamera, type Facing } from './useCamera';
import { useRecorder, type Clip } from './useRecorder';
import { askMotion, motionNeedsTap, useLevel } from './useLevel';

type Dial = 'ev' | 'iso' | 'wb' | 'tint' | 'focus' | 'zoom' | 'look' | null;
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v));
const kelvin = (temp: number) => 5500 + temp * 35;
const next = <V,>(list: readonly V[], v: V) => list[(list.indexOf(v) + 1) % list.length];

export function CameraView() {
  const t = useT();
  const [s, set] = useSettings();
  const { shots } = useLibrary();
  const [on, setOn] = useState(s.cameraOk);
  const [facing, setFacing] = useState<Facing>('environment');
  const cam = useCamera(on, facing);
  const { caps, apply, status } = cam;
  const [dial, setDial] = useState<Dial>(null);
  const [ev, setEv] = useState(0);
  const [temp, setTemp] = useState(0);
  const [tint, setTint] = useState(0);
  const [iso, setIso] = useState<number | null>(null);
  const [focus, setFocus] = useState<number | null>(null);
  const [zoom, setZoom] = useState(1);
  const [flash, setFlash] = useState(false);
  const [count, setCount] = useState(0);
  const [busy, setBusy] = useState(false);
  const [white, setWhite] = useState(false);
  const [blink, setBlink] = useState(0);
  const [note, setNote] = useState<string | null>(null);
  const [tele, setTele] = useState({ w: 0, h: 0, fps: 0, ms: 0 });
  const [refused, setRefused] = useState<string[]>([]);
  const [box, setBox] = useState({ w: 0, h: 0 });
  const [noGl, setNoGl] = useState(false);
  const video = useRef<HTMLVideoElement>(null);
  const area = useRef<HTMLDivElement>(null);
  const holder = useRef<HTMLDivElement>(null);
  const histSink = useRef<((h: Histogram) => void) | null>(null);
  const cancelTimer = useRef(false);
  useEffect(() => {
    if (s.level && motionNeedsTap()) set({ level: false }); // iOS forgets the permission: the button must not look on
    // eslint-disable-next-line
  }, []);
  const roll = useLevel(s.level && status === 'ready');
  const imp = useImport(setNote);
  const rec = useRecorder(() => setNote(t.recFail));
  const recording = rec.since !== null;
  const view = useRef<HTMLCanvasElement | null>(null);
  const engine = useRef<LiveEngine | null>(null);
  useWakeLock(status === 'ready');

  const live = status === 'ready' && tele.w > 0;
  const hw = (k: keyof typeof caps) => !!caps[k] && !refused.includes(k);
  const hwEv = hw('exposureCompensation'), hwWb = hw('colorTemperature') && !!caps.whiteBalanceMode?.includes('manual');
  const hwIso = hw('iso') && !!caps.exposureMode?.includes('manual'), hwFocus = hw('focusDistance') && !!caps.focusMode?.includes('manual');

  useEffect(() => {
    if (status === 'ready' && !s.cameraOk) set({ cameraOk: true });
  }, [status, s.cameraOk, set]);
  useEffect(() => {
    if (!note) return;
    const id = setTimeout(() => setNote(null), 3500);
    return () => clearTimeout(id);
  }, [note]);
  useEffect(() => {
    setRefused([]);
    setIso(null);
    setFocus(null);
  }, [cam.stream]);

  // ---- hardware controls (each one falls back to WebGL when refused) ----
  const tryHw = useCallback((k: string, x: Parameters<typeof apply>[0]) => {
    const tr = cam.track.current; // a late refusal must not be blamed on the next camera
    void apply(x).then((ok) => !ok && tr && tr === cam.track.current && setRefused((r) => (r.includes(k) ? r : [...r, k])));
  }, [apply, cam.track]);
  useEffect(() => {
    const r = caps.exposureCompensation;
    if (hwEv && r) tryHw('exposureCompensation', { exposureCompensation: clamp((ev / 100) * 3, r.min, r.max) });
  }, [ev, hwEv, caps, tryHw]);
  useEffect(() => {
    const r = caps.colorTemperature;
    if (hwWb && r) tryHw('colorTemperature', temp ? { whiteBalanceMode: 'manual', colorTemperature: clamp(kelvin(temp), r.min, r.max) } : { whiteBalanceMode: 'continuous' });
  }, [temp, hwWb, caps, tryHw]);
  useEffect(() => {
    if (hwIso) tryHw('iso', iso ? { exposureMode: 'manual', iso } : { exposureMode: 'continuous' });
  }, [iso, hwIso, tryHw]);
  useEffect(() => {
    if (hwFocus) tryHw('focusDistance', focus !== null ? { focusMode: 'manual', focusDistance: focus } : { focusMode: 'continuous' });
  }, [focus, hwFocus, tryHw]);

  // ---- zoom: optical / driver zoom first, the rest is a digital crop ----
  const minZoom = hw('zoom') && caps.zoom!.min < 1 ? caps.zoom!.min : cam.ultra ? 0.5 : 1;
  const rel = cam.isUltra ? zoom / 0.5 : zoom;
  const hwZoom = hw('zoom') ? clamp(rel, caps.zoom!.min, caps.zoom!.max) : 1;
  const digital = Math.max(1, rel / hwZoom);
  useEffect(() => {
    if (hw('zoom')) tryHw('zoom', { zoom: hwZoom });
    // eslint-disable-next-line
  }, [hwZoom, cam.stream]);
  const zoomTo = (z: number) => {
    z = clamp(Math.round(z * 10) / 10, recording && cam.ultra && !cam.isUltra ? 1 : minZoom, recording && cam.isUltra ? 0.9 : 10); // another lens would cut the clip
    if (cam.ultra && !(hw('zoom') && caps.zoom!.min < 1)) cam.useUltra(z < 1);
    setZoom(z);
  };

  // ---- live rendering ----
  const opts = useRef<LiveOptions & { hist: boolean; video: boolean; stab: boolean; recording: boolean }>(null!);
  const softGrade = { exposure: hwEv ? 0 : ev, temp: hwWb ? 0 : temp, tint };
  opts.current = {
    crop: cropFor(tele.w || 4, tele.h || 3, s.ratio, digital), mirror: facing === 'user', ...softGrade,
    look: s.look, amount: s.lookAmount, zebra: s.zebra && !s.video ? s.zebra / 100 : 0, peaking: s.peaking && !s.video, clean: s.autoDeflare, hist: s.hist, // drawn into the clip otherwise
    video: s.video, stab: s.video && s.stab, recording,
  };
  useEffect(() => {
    const v = video.current!, host = holder.current;
    if (!cam.stream || !host) return;
    v.srcObject = cam.stream;
    void v.play().catch(() => null);
    let raf = 0, eng: LiveEngine | null = null, canvas: HTMLCanvasElement, frames = 0, eis: Stabilizer | null = null, t0 = performance.now(), lastTime = -1, tick = 0, fresh = true, next = 0, drawn = 0, spent = 0;
    // The time of a camera stream runs on between its frames: only a new frame is worth drawing
    const arrived = () => {
      fresh = true;
      next = v.requestVideoFrameCallback?.(arrived);
    };
    arrived();
    const mount = () => {
      eng?.dispose();
      eng = engine.current = new LiveEngine();
      canvas = view.current = eng.canvas;
      canvas.className = 'absolute inset-0 h-full w-full';
      canvas.dataset.testid = 'viewfinder';
      host.prepend(canvas);
    };
    try {
      mount();
    } catch {
      setNoGl(true);
      return;
    }
    const loop = (now: number) => {
      raf = requestAnimationFrame(loop);
      if (v.readyState < 2 || document.hidden) return;
      if (eng!.lost) mount();
      if (v.currentTime === lastTime || (!fresh && now - drawn < 40)) return; // some browsers forget to call `arrived`
      lastTime = v.currentTime;
      fresh = false;
      drawn = now;
      const o = opts.current;
      const r = host.getBoundingClientRect(), k = o.video ? 1920 / Math.max(r.width, r.height, 1) : Math.min(window.devicePixelRatio || 1, 1600 / Math.max(r.width, r.height, 1));
      const n = o.video ? 2 : 1, w = Math.max(2, Math.round((r.width * k) / n) * n), h = Math.max(2, Math.round((r.height * k) / n) * n); // exactly the pixels of the screen, or the browser would blur it; an encoder needs even ones
      if (!o.recording && (canvas.width !== w || canvas.height !== h)) Object.assign(canvas, { width: w, height: h }); // an encoder cannot change its size
      let crop = o.crop;
      if (o.stab) {
        const [dx, dy] = (eis ??= new Stabilizer()).update(v, v.videoWidth, v.videoHeight), [x, y, cw, ch] = crop, m = MARGIN;
        crop = [clamp(x + cw * m + dx, 0, 1 - cw * (1 - 2 * m)), clamp(y + ch * m + dy, 0, 1 - ch * (1 - 2 * m)), cw * (1 - 2 * m), ch * (1 - 2 * m)];
      } else eis = null;
      const h2 = eng!.draw(v, crop === o.crop ? o : { ...o, crop }, now, o.hist && tick++ % 4 === 0);
      if (h2) histSink.current?.(h2);
      spent += performance.now() - now;
      frames++;
      if (now - t0 > 1000) {
        const fps = Math.round((frames * 1000) / (now - t0)), ms = fps < 20 ? Math.round(spent / frames) : 0;
        frames = spent = 0;
        t0 = now;
        setTele((p) => (p.fps === fps && p.ms === ms && p.w === v.videoWidth && p.h === v.videoHeight ? p : { w: v.videoWidth, h: v.videoHeight, fps, ms }));
      }
    };
    const meta = () => setTele((p) => ({ ...p, w: v.videoWidth, h: v.videoHeight }));
    v.addEventListener('loadedmetadata', meta);
    v.addEventListener('resize', meta);
    raf = requestAnimationFrame(loop);
    return () => {
      cancelAnimationFrame(raf);
      v.cancelVideoFrameCallback?.(next);
      v.removeEventListener('loadedmetadata', meta);
      v.removeEventListener('resize', meta);
      v.srcObject = null;
      rec.stop();
      eng?.dispose();
      setTele({ w: 0, h: 0, fps: 0, ms: 0 });
    };
  }, [cam.stream]);

  // Frame box: the largest rectangle of the current ratio that fits
  const c = opts.current.crop, aspect = tele.w ? (c[2] * tele.w) / (c[3] * tele.h) : 3 / 4;
  useEffect(() => {
    const el = area.current!;
    const fit = () => {
      const W = el.clientWidth, H = el.clientHeight;
      const w = Math.min(W, H * aspect);
      setBox({ w: Math.floor(w), h: Math.floor(w / aspect) });
    };
    const ro = new ResizeObserver(fit);
    ro.observe(el);
    fit();
    return () => ro.disconnect();
  }, [aspect]);

  // ---- shutter ----
  // What the photographer sees at the moment of the shot, not at the moment of the tap (the timer runs in between)
  const now = useRef(null! as { s: typeof s; digital: number; softGrade: typeof softGrade; flash: boolean; torch: boolean });
  now.current = { s, digital, softGrade, flash, torch: flash && facing === 'environment' && !!caps.torch };
  const shoot = useCallback(async () => {
    if (count) {
      cancelTimer.current = true;
      setCount(0);
      return;
    }
    if (busy || !live) return;
    setBusy(true);
    cancelTimer.current = false;
    let torch = false;
    const secs = s.timer;
    try {
      for (let n = secs; n > 0; n--) {
        setCount(n);
        for (let k = 0; k < 10; k++) {
          await wait(100);
          if (cancelTimer.current) return;
        }
      }
      setCount(0);
      const { s, digital, softGrade, flash } = now.current;
      torch = now.current.torch;
      if (torch) {
        await apply({ torch: true });
        await wait(450); // let auto-exposure settle on the lit scene
      } else if (flash) {
        setWhite(true);
        await wait(420);
      }
      setBlink((b) => b + 1);
      hold(8000);
      const { th, far, star, hold: glow } = engine.current?.seen ?? { th: [], far: [], star: 0, hold: 0 };
      const small = engine.current && !engine.current.lost ? thumbOf(engine.current, video.current!, opts.current).catch(() => undefined) : undefined;
      const shot = await takeStill(video.current!, cam.track.current, s.ratio, digital);
      navigator.vibrate?.(12);
      if (torch) void apply({ torch: (torch = false) });
      setWhite(false);
      const e = defaultEdits();
      e.flare.on = s.autoDeflare;
      e.look = { id: s.look, amount: s.lookAmount };
      e.grade = { ...ZERO_GRADE, ...softGrade };
      if (s.autoDeflare) {
        // The same as it was seen: without the streaks and held back
        e.flare.held = [{ hold: 0 }, { hold: glow }];
        e.grade.hold = glow;
        if (th.length || star) {
          Object.assign(e.flare, { smear: th, star, far });
          e.erase = [{ kind: 'smear', th, far, star, auto: true }];
        }
      }
      const d = new Date(), p = (v: number) => String(v).padStart(2, '0');
      const saved = await addShot({ blob: shot.blob, w: shot.w, h: shot.h, source: 'camera', edits: e, thumb: await small, name: `OL_${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}_${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}` });
      if (isUnsaved(saved.id)) setNote(`${t.unsaved} 1`);
    } catch {
      setNote(t.captureFail);
    } finally {
      hold(0);
      if (torch) void apply({ torch: false });
      setCount(0);
      setWhite(false);
      setBusy(false);
    }
  }, [count, busy, live, s.timer, apply, cam.track, t]);
  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      if ((e.key === ' ' || e.key === 'Enter') && e.target === document.body) {
        e.preventDefault();
        pressRef.current();
      }
    };
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, []);

  const record = () => {
    if (recording) {
      rec.stop();
      if (flash) void apply({ torch: false });
    } else if (live && view.current) {
      if (now.current.torch) void apply({ torch: true });
      void rec.start(view.current);
    }
  };
  const press = s.video ? record : () => void shoot();
  const pressRef = useRef(press);
  pressRef.current = press;

  // Leaving the app cancels the countdown; coming back wakes the picture (iOS may leave the video paused)
  useEffect(() => {
    const f = () => {
      if (document.hidden) {
        cancelTimer.current = true;
        setCount(0);
      } else void video.current?.play().catch(() => null);
    };
    document.addEventListener('visibilitychange', f);
    return () => document.removeEventListener('visibilitychange', f);
  }, []);

  // Pinch on the picture = zoom
  const touches = useRef(new Map<number, [number, number]>());
  const pinch = useRef({ d: 0, z: 1 });
  const spread = () => {
    const [a, b] = [...touches.current.values()];
    return Math.hypot(a[0] - b[0], a[1] - b[1]);
  };
  const onDown = (e: RPointer) => {
    touches.current.set(e.pointerId, [e.clientX, e.clientY]);
    if (touches.current.size === 2) pinch.current = { d: spread(), z: zoom };
  };
  const onMove = (e: RPointer) => {
    if (!touches.current.has(e.pointerId)) return;
    touches.current.set(e.pointerId, [e.clientX, e.clientY]);
    if (touches.current.size === 2 && pinch.current.d) zoomTo((pinch.current.z * spread()) / pinch.current.d);
  };
  const onUp = (e: RPointer) => void touches.current.delete(e.pointerId);

  const toggleLevel = async () => {
    if (s.level) return set({ level: false });
    if (await askMotion()) set({ level: true });
    else setNote(t.levelDenied);
  };
  const open = (d: Dial) => setDial((v) => (v === d ? null : d));
  // Hardware values are shown as the camera really got them, within its own limits
  const evReal = hwEv ? clamp((ev / 100) * 3, caps.exposureCompensation!.min, caps.exposureCompensation!.max) : (ev / 100) * 3;
  const evText = `${ev > 0 ? '+' : ''}${evReal.toFixed(1)}`;
  const wbReal = Math.round(hwWb ? clamp(kelvin(temp), caps.colorTemperature!.min, caps.colorTemperature!.max) : kelvin(temp));
  const upright = tele.h > tele.w; // held upright 4:3 means 3:4, and 16:9 already is 9:16
  const last = shots[0];
  const problem = noGl ? t.noWebgl : { denied: t.camDenied, none: t.camNone, busy: t.camBusy, insecure: t.camInsecure, ended: t.camEnded, idle: '', requesting: '', ready: '' }[status];

  return (
    <main className="flex h-dvh flex-col overflow-hidden bg-black pt-[env(safe-area-inset-top)] pr-[env(safe-area-inset-right)] pl-[env(safe-area-inset-left)] lg:flex-row landscape:max-lg:flex-row">
      <h1 className="sr-only">OpticLab</h1>
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        <div className="flex shrink-0 items-center gap-1 px-1.5">
          <div className="no-bar flex min-w-0 flex-1 overflow-x-auto" role="toolbar" aria-label="Telemetry">
            <Cell k="EV" v={evText} src={hwEv ? 'HW' : 'WEBGL-EV'} on={dial === 'ev'} set={ev !== 0} onClick={() => open('ev')} label={t.ev} />
            <Cell k="ISO" v={hwIso && iso ? String(iso) : 'AUTO'} src={hwIso ? 'HW' : 'AUTO-SENS'} on={dial === 'iso'} set={!!iso} onClick={() => open('iso')} label={t.iso} />
            <Cell k="WB" v={temp ? `${wbReal}K` : 'AUTO'} src={hwWb ? 'HW' : 'WEBGL-WB'} on={dial === 'wb'} set={temp !== 0} onClick={() => open('wb')} label={t.wb} />
            <Cell k="TINT" v={tint > 0 ? `+${tint}` : String(tint)} src="WEBGL" on={dial === 'tint'} set={tint !== 0} onClick={() => open('tint')} label={t.tint} />
            <Cell k="FOCUS" v={focus === null ? 'AF' : 'MF'} src={hwFocus ? 'HW' : 'AUTO'} on={dial === 'focus'} set={focus !== null} onClick={() => open('focus')} label={t.focus} />
          </div>
          <IconButton label={t.settings} onClick={() => uiStore.openSettings()}><Settings size={19} /></IconButton>
        </div>

        <div ref={area} className="relative flex min-h-0 flex-1 items-center justify-center">
          <div ref={holder} className="stage relative overflow-hidden bg-zinc-950" style={{ width: box.w, height: box.h }} onPointerDown={onDown} onPointerMove={onMove} onPointerUp={onUp} onPointerCancel={onUp} onPointerLeave={onUp}>
            {live && (
              <>
                <GridOverlay grid={s.grid} />
                <LevelOverlay roll={roll} />
                {s.hist && <HistogramView sink={histSink} className="pointer-events-none absolute top-2 left-2 h-12 w-28 rounded-sm bg-black/50" />}
                <p className="tele pointer-events-none absolute bottom-2 left-2 rounded-sm bg-black/50 px-1.5 py-0.5 text-[11px] text-white/90">
                  {tele.w}×{tele.h} · {tele.fps || '--'} FPS{tele.ms ? ` · ${tele.ms} ms` : ''}{digital > 1.01 ? ` · DIGITAL ${digital.toFixed(1)}×` : ''}
                </p>
              </>
            )}
            {recording && <RecTime since={rec.since!} />}
            {blink > 0 && <div key={blink} className="shutter-blink pointer-events-none absolute inset-0 bg-black" />}
            {count > 0 && <div className="tele pointer-events-none absolute inset-0 flex items-center justify-center text-8xl font-light text-white" role="timer">{count}</div>}
          </div>
          {!live && (
            <div className="absolute inset-0 flex flex-col items-center justify-center gap-4 px-8 text-center">
              {status === 'requesting' || status === 'ready' ? <Spinner className="h-7 w-7" /> : (
                <>
                  {problem ? <TriangleAlert className="text-amber-400" size={30} aria-hidden /> : <CameraIcon className="text-zinc-400" size={34} strokeWidth={1.4} aria-hidden />}
                  <p className="max-w-72 text-sm text-balance text-zinc-300">{problem || t.camIntro}</p>
                  <div className="flex flex-wrap justify-center gap-2">
                    {!noGl && status !== 'insecure' && <Button variant="primary" onClick={() => (on ? cam.retry() : setOn(true))}>{on ? t.retry : t.enableCam}</Button>}
                    <Button onClick={imp.pick}><FolderOpen size={17} aria-hidden />{t.import}</Button>
                    <Button variant="ghost" onClick={imp.demo}>{t.demo}</Button>
                  </div>
                </>
              )}
            </div>
          )}
          {(note || imp.busy) && <div className="pointer-events-none absolute inset-x-0 bottom-3 z-10 flex justify-center"><Note>{imp.busy ? <span className="flex items-center gap-2"><Spinner />{t.processing}</span> : note}</Note></div>}
        </div>
      </div>

      <div className="flex shrink-0 flex-col justify-end gap-1 pb-[max(0.75rem,env(safe-area-inset-bottom))] lg:w-[360px] lg:justify-center lg:gap-4 lg:border-l lg:border-zinc-900 lg:px-4 landscape:max-lg:w-[320px]">
        <div className="min-h-[62px] px-4 pt-1.5">
          {dial === null && (
            <div className="flex h-[54px] items-center justify-center gap-1.5" role="group" aria-label={t.zoom}>
              {[0.5, 1, 2, 3].map((z) => {
                const active = z === 0.5 ? zoom < 1 : z === 3 ? zoom >= 3 : zoom >= z && zoom < z + 1;
                return (
                  <button key={z} type="button" disabled={z < minZoom || !live} onClick={() => (active ? open('zoom') : zoomTo(z))} aria-pressed={active}
                    className={cx('tele h-11 min-w-11 rounded-full px-2 text-[13px] disabled:opacity-30', active ? 'bg-zinc-800 text-amber-400' : 'text-zinc-200')}>
                    {active && zoom !== z ? zoom.toFixed(1) : String(z).replace('0.', '.')}×
                  </button>
                );
              })}
            </div>
          )}
          {dial === 'zoom' && <Ruler label={t.zoom} value={zoom} min={minZoom} max={10} step={0.1} neutral={1} onChange={zoomTo} format={(v) => `${v.toFixed(1)}×`} />}
          {dial === 'ev' && <Ruler label={t.ev} value={ev} min={-100} max={100} onChange={setEv} format={() => `${evText} EV`} />}
          {dial === 'wb' && <Ruler label={t.wb} value={temp} min={-100} max={100} onChange={setTemp} format={(v) => (v ? `${wbReal} K` : 'AUTO')} />}
          {dial === 'tint' && <Ruler label={t.tint} value={tint} min={-100} max={100} onChange={setTint} />}
          {dial === 'iso' && (hwIso ? <Ruler label="ISO" value={iso ?? caps.iso!.min} min={caps.iso!.min} max={caps.iso!.max} step={caps.iso!.step || 1} neutral={caps.iso!.min} onChange={(v) => setIso(v <= caps.iso!.min ? null : v)} format={() => (iso ? String(iso) : 'AUTO')} /> : <Hint text={t.isoAuto} go="EV" onGo={() => setDial('ev')} />)}
          {dial === 'focus' && (hwFocus ? <Ruler label={t.focus} value={focus ?? caps.focusDistance!.min} min={caps.focusDistance!.min} max={caps.focusDistance!.max} step={caps.focusDistance!.step || 0.01} neutral={caps.focusDistance!.min} onChange={(v) => setFocus(v <= caps.focusDistance!.min ? null : v)} format={() => (focus === null ? 'AF' : focus.toFixed(2))} /> : <Hint text={t.focusAuto} />)}
          {dial === 'look' && <Ruler label={`${t.look}: ${lookById(s.look)?.name ?? t.original}`} value={s.lookAmount} min={0} max={100} disabled={!s.look} neutral={0} onChange={(v) => set({ lookAmount: v })} format={(v) => `${v}%`} />}
        </div>

        {dial === 'look' ? (
          <LookStrip value={s.look} looks={LOOKS} onPick={(id) => set({ look: id })} />
        ) : (
          <div className="no-bar flex shrink-0 overflow-x-auto px-1.5 lg:grid lg:grid-cols-5 lg:gap-y-2 lg:overflow-visible" role="toolbar" aria-label={t.camera}>
            <Tool icon={<Video size={19} />} label={t.video} on={s.video} disabled={recording} onClick={() => set({ video: !s.video })} />
            {s.video && <Tool icon={<Vibrate size={19} />} label={t.stab} on={s.stab} onClick={() => set({ stab: !s.stab })} />}
            <Tool icon={<Activity size={19} />} label={t.hist} on={s.hist} onClick={() => set({ hist: !s.hist })} />
            <Tool icon={<Stripes />} label={s.zebra ? `${s.zebra}%` : t.zebra} name={t.zebra} on={!!s.zebra} onClick={() => set({ zebra: next([0, 85, 95, 100] as const, s.zebra) })} />
            <Tool icon={<Peak />} label={t.peak} on={s.peaking} onClick={() => set({ peaking: !s.peaking })} />
            <Tool icon={<AlignCenter size={19} />} label={t.level} on={s.level} onClick={() => void toggleLevel()} />
            <Tool icon={<Grid3x3 size={19} />} label={{ off: t.grid, thirds: t.gThirds, golden: t.gGolden, cross: t.gCross }[s.grid]} name={t.grid} on={s.grid !== 'off'} onClick={() => set({ grid: next<Grid>(['off', 'thirds', 'golden', 'cross'], s.grid) })} />
            <Tool icon={<Crop size={19} />} label={upright && s.ratio !== '9:16' ? s.ratio.split(':').reverse().join(':') : s.ratio} name={t.ratio} on={s.ratio !== '4:3'} disabled={recording} onClick={() => set({ ratio: next<Ratio>(upright ? ['4:3', '3:2', '16:9', '1:1'] : ['4:3', '3:2', '16:9', '1:1', '9:16'], upright && s.ratio === '9:16' ? '16:9' : s.ratio) })} />
            <Tool icon={<Timer size={19} />} label={s.timer ? `${s.timer}s` : t.timer} name={t.timer} on={!!s.timer} onClick={() => set({ timer: next([0, 3, 10] as const, s.timer) })} />
            <Tool icon={flash ? <Zap size={19} /> : <ZapOff size={19} />} label={t.flash} on={flash} onClick={() => setFlash(!flash)} />
            <Tool icon={<Sparkles size={19} />} label={t.autofix} on={s.autoDeflare} onClick={() => set({ autoDeflare: !s.autoDeflare })} />
          </div>
        )}

        <div className="grid shrink-0 grid-cols-[1fr_auto_1fr] items-center gap-3 px-5 pt-1 max-[379px]:gap-1.5 max-[379px]:px-2 landscape:max-lg:gap-1.5 landscape:max-lg:px-2">
          <div className="flex items-center gap-2">
            <button type="button" aria-label={last ? t.last : t.library} title={last ? t.last : t.library} disabled={recording} onClick={() => navigate(last ? `/edit/${last.id}` : '/library')} className="relative h-13 w-13 overflow-hidden rounded-lg bg-zinc-900 focus-visible:outline-2 focus-visible:outline-amber-400">
              {last ? <Thumb shot={last} /> : <ImageIcon className="mx-auto text-zinc-400" size={20} aria-hidden />}
            </button>
            <IconButton label={t.library} disabled={recording} onClick={() => navigate('/library')}><FolderOpen size={20} /></IconButton>
          </div>
          <button type="button" aria-label={!s.video ? t.shutter : recording ? t.recStop : t.recStart} onClick={press} disabled={!live}
            className="flex h-19 w-19 items-center justify-center rounded-full border-[3px] border-white transition-transform active:scale-95 disabled:border-zinc-700 focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-amber-400">
            <span className={cx('transition-all', recording ? 'h-8 w-8 rounded-md' : 'h-15 w-15 rounded-full', !live ? 'bg-zinc-800' : s.video ? 'bg-red-500' : count ? 'bg-amber-400' : busy ? 'bg-zinc-400' : 'bg-white')} />
          </button>
          <div className="flex items-center justify-end gap-2">
            <button type="button" onClick={() => open('look')} aria-pressed={dial === 'look'} aria-label={t.look} className={cx('flex h-13 min-w-13 flex-col items-center justify-center rounded-lg px-1.5 text-[11px]', dial === 'look' ? 'bg-zinc-800 text-amber-400' : 'text-zinc-200')}>
              <LookDots id={s.look} />
              {t.look}
            </button>
            <IconButton label={t.flip} disabled={!on || recording} onClick={() => { setZoom(1); setFacing(facing === 'user' ? 'environment' : 'user'); }}><SwitchCamera size={21} /></IconButton>
          </div>
        </div>
      </div>

      <video ref={video} playsInline muted autoPlay className="pointer-events-none fixed top-0 left-0 h-px w-px opacity-0" aria-hidden />
      {white && <div className="fixed inset-0 z-50" style={{ background: 'radial-gradient(circle at 50% 38%, #fffaf2, #ffefdc)' }} aria-hidden />}
      {imp.input}
      <Sheet open={!!rec.clip} onClose={rec.drop} title={t.video}>
        {rec.clip && <ClipView clip={rec.clip} />}
      </Sheet>
    </main>
  );
}

function Cell({ k, v, src, on, set, onClick, label }: { k: string; v: string; src: string; on: boolean; set: boolean; onClick: () => void; label: string }) {
  return (
    <button type="button" onClick={onClick} aria-pressed={on} aria-label={`${label}: ${v} (${src})`} className={cx('tele flex min-w-[66px] flex-1 flex-col items-center rounded-md py-1.5 leading-tight lg:max-w-28', on && 'bg-zinc-900')}>
      <span className="text-[10px] text-zinc-400">{k}</span>
      <span className={cx('text-[14px]', on || set ? 'text-amber-400' : 'text-white')}>{v}</span>
      <span className="text-[9px] text-zinc-400">{src}</span>
    </button>
  );
}
function RecTime({ since }: { since: number }) {
  const [n, setN] = useState(0);
  useEffect(() => {
    const id = setInterval(() => setN(Math.floor((Date.now() - since) / 1000)), 250);
    return () => clearInterval(id);
  }, [since]);
  return <p role="timer" className="tele pointer-events-none absolute top-2 left-1/2 flex -translate-x-1/2 items-center gap-1.5 rounded-md bg-red-600 px-2 py-0.5 text-[13px] text-white"><i className="h-2 w-2 rounded-full bg-white" />{Math.floor(n / 60)}:{String(n % 60).padStart(2, '0')}</p>;
}
/** Clips are not kept in the library: save it from here. */
function ClipView({ clip }: { clip: Clip }) {
  const t = useT();
  const file = new File([clip.blob], clip.name, { type: clip.blob.type }), share = !!navigator.canShare?.({ files: [file] });
  return (
    <div className="flex flex-col gap-3 pt-1">
      <video src={clip.url} controls playsInline loop className="max-h-[50dvh] w-full rounded-lg bg-black" />
      <p className="text-[13px] text-zinc-300">{t.clipHint}</p>
      {share && <Button variant="primary" onClick={() => void navigator.share({ files: [file] }).catch(() => null)}><Share size={18} aria-hidden />{t.share}</Button>}
      <Button variant={share ? 'secondary' : 'primary'} onClick={() => saveBlob(file, file.name)}><Download size={18} aria-hidden />{t.download}</Button>
    </div>
  );
}
function Tool({ icon, label, name, on, disabled, onClick }: { icon: ReactNode; label: string; name?: string; on: boolean; disabled?: boolean; onClick: () => void }) {
  return (
    <button type="button" onClick={onClick} disabled={disabled} aria-pressed={on} aria-label={name && name !== label ? `${name}: ${label}` : label} className={cx('flex h-13 min-w-[62px] shrink-0 flex-col items-center justify-center gap-1 rounded-lg px-1 text-[11px]', on ? 'text-amber-400' : 'text-zinc-300')}>
      {icon}
      <span className="whitespace-nowrap">{label}</span>
    </button>
  );
}
function Hint({ text, go, onGo }: { text: string; go?: string; onGo?: () => void }) {
  return (
    <div className="flex h-[54px] items-center justify-between gap-3 text-[13px] text-zinc-300">
      <span>{text}</span>
      {go && <Button className="tele shrink-0" onClick={onGo}>{go}</Button>}
    </div>
  );
}
function LookDots({ id }: { id: string | null }) {
  return id ? <Sparkle color={lookById(id)?.group === 'film' ? '#e4e4e7' : '#fbb024'} /> : <RotateCcw size={18} aria-hidden className="mb-0.5" />;
}
const Sparkle = ({ color }: { color: string }) => (
  <svg width="20" height="20" viewBox="0 0 20 20" className="mb-0.5" aria-hidden>
    <circle cx="7.5" cy="8" r="5" fill="none" stroke={color} strokeWidth="1.6" /><circle cx="12.5" cy="8" r="5" fill="none" stroke={color} strokeWidth="1.6" /><circle cx="10" cy="12.5" r="5" fill="none" stroke={color} strokeWidth="1.6" />
  </svg>
);
const Stripes = () => (
  <svg width="19" height="19" viewBox="0 0 19 19" aria-hidden><rect x="2" y="2" width="15" height="15" rx="2" fill="none" stroke="currentColor" strokeWidth="1.6" /><path d="M2 11 11 2M4 16.5 16.500 4M10 17 17 10" stroke="currentColor" strokeWidth="1.6" /></svg>
);
const Peak = () => (
  <svg width="19" height="19" viewBox="0 0 19 19" aria-hidden><path d="M2 6V2h4M13 2h4v4M17 13v4h-4M6 17H2v-4" fill="none" stroke="currentColor" strokeWidth="1.6" /><path d="M5.500 12.500 9.500 6l4 6.500z" fill="none" stroke="currentColor" strokeWidth="1.6" /></svg>
);
