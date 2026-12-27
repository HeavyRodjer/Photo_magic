import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { ArrowLeft, Aperture, ClipboardCopy, ClipboardPaste, Columns2, Eraser, Eye, Film, Minus, Paintbrush, Palette, Plus, Redo2, RotateCcw, ScanFace, Share, Sparkles, Sun, Trash2, Undo2, WandSparkles } from 'lucide-react';
import { Button, IconButton, Note, Ruler, Segmented, Spinner, Toggle, cx } from '../../components/ui';
import { aiDeflare, aiReady, buildMask } from '../../engine/ai';
import { exifSummary } from '../../engine/exif';
import { LOOKS } from '../../engine/look';
import { applyRecipe, defaultEdits, GRADE_KEYS, recipeOf, SEARCH, swap, unclean, withoutAuto, withoutSmear, type Edits, type GradeKey } from '../../engine/params';
import { PhotoSession } from '../../engine/session';
import { navigate } from '../../lib/router';
import { useSettings } from '../../lib/settings';
import { addPreset, cleaningOf, clipboard, getFiles, getShot, queueThumb, removePreset, saveAiLayers, saveBeforeExit, updateShot, useLibrary } from '../../lib/storage';
import { uiStore } from '../../lib/ui';
import { useT } from '../../strings';
import type { Shot, ShotFiles } from '../../types';
import { ExportSheet } from './ExportSheet';
import { LookStrip } from './LookStrip';
import { Stage, type PaintMode } from './Stage';
import { useHistory } from './useHistory';

type Tab = 'flare' | 'erase' | 'lock' | 'look' | 'light' | 'optic' | 'color';

export function EditorView({ id }: { id: string }) {
  const t = useT();
  const { shots, ready } = useLibrary();
  const shot = shots.find((s) => s.id === id);
  const [open, setOpen] = useState<{ session: PhotoSession; files: ShotFiles } | null>(null);
  const [fail, setFail] = useState(false);
  const found = !!shot;
  useEffect(() => {
    if (!ready) return;
    if (!found) return setFail(true);
    let gone = false, s: PhotoSession | null = null;
    setFail(false);
    (async () => {
      const files = await getFiles(id), saved = getShot(id);
      if (!files) throw new Error('missing');
      const used = saved?.edits.erase.flatMap((o) => (o.kind === 'ai' ? [o.id] : [])) ?? [];
      if (Object.keys(files.ai ?? {}).some((k) => !used.includes(k))) void saveAiLayers(id, {}, used); // answers that were undone
      s = await PhotoSession.open(files.original, files.ai);
      if (saved && !gone) await s.prepare(saved.edits);
      if (gone) s.dispose();
      else setOpen({ session: s, files });
    })().catch(() => !gone && setFail(true));
    return () => {
      gone = true;
      setOpen(null);
      s?.dispose();
    };
  }, [id, ready, found]);
  if (open && shot) return <Editor key={id} shot={shot} session={open.session} files={open.files} />;
  return (
    <main className="flex h-dvh flex-col items-center justify-center gap-4 bg-black text-sm text-zinc-300">
      {fail ? <><p>{t.openFail}</p><Button onClick={() => navigate('/library')}>{t.library}</Button></> : <><Spinner className="h-7 w-7" /><p>{t.opening}</p></>}
    </main>
  );
}

function Editor({ shot, session, files }: { shot: Shot; session: PhotoSession; files: ShotFiles }) {
  const t = useT();
  const [settings] = useSettings();
  const { presets } = useLibrary();
  const hist = useHistory<Edits>(shot.edits);
  const { state: e, cur, set, commit, apply, amend } = hist;
  const [tab, setTab] = useState<Tab>('flare');
  const [split, setSplit] = useState<number | null>(null);
  const [holding, setHolding] = useState(false);
  const [brush, setBrush] = useState<'line' | 'brush'>('line');
  const [size, setSize] = useState(24); // tenths of a percent of the long side
  const [maskMode, setMaskMode] = useState<'add' | 'erase'>('add');
  const [maskSize, setMaskSize] = useState(70);
  const [showMask, setShowMask] = useState(true);
  const [people, setPeople] = useState<'scan' | 'fail' | number>('scan');
  const [info, setInfo] = useState<{ lights: number; rays: number } | null>(null);
  const [note, setNote] = useState<ReactNode>(null);
  const [exporting, setExporting] = useState(false);
  const [ai, setAi] = useState<'idle' | 'ask' | 'run'>('idle');
  const [gen, setGen] = useState(0); // bumps when the GPU view is (re)created
  const [group, setGroup] = useState<'g7x' | 'film' | 'mine'>(LOOKS.find((l) => l.id === e.look.id)?.group ?? 'g7x');

  useEffect(() => {
    if (!note) return;
    const x = setTimeout(() => setNote(null), 4000);
    return () => clearTimeout(x);
  }, [note]);

  // ---- GPU view ----
  const watch = useRef<AbortController | null>(null); // canvases are reused, so their listeners must go with the editor
  const mount = useCallback((host: HTMLElement) => {
    const create = (): HTMLCanvasElement => {
      watch.current?.abort();
      watch.current = new AbortController();
      host.querySelector('canvas')?.remove();
      const c = session.attach();
      c.dataset.testid = 'result';
      host.appendChild(c);
      c.addEventListener('webglcontextlost', (ev) => {
        ev.preventDefault();
        if (!c.isConnected) return;
        setNote(t.gpuLost);
        setTimeout(() => c.isConnected && create(), 300);
      }, { signal: watch.current.signal });
      setGen((n) => n + 1);
      return c;
    };
    return create();
    // eslint-disable-next-line
  }, [session]);
  useEffect(() => () => { watch.current?.abort(); session.detach(); }, [session]);

  const maskVisible = tab === 'lock' && showMask;
  const heavy = useRef('');
  useEffect(() => {
    if (!gen) return;
    // Threshold and angle re-run the light analysis: wait for a short pause in the drag. Everything else is one GPU pass.
    const key = `${e.flare.threshold}|${e.flare.angle}`, slow = heavy.current !== '' && heavy.current !== key;
    heavy.current = key;
    const draw = () => {
      session.render(e, maskVisible);
      setInfo((p) => {
        const n = e.flare.on ? session.flareInfo : null;
        return p?.rays === n?.rays && p?.lights === n?.lights ? p : n;
      });
    };
    if (slow) {
      const x = setTimeout(draw, 70);
      return () => clearTimeout(x);
    }
    const r = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(r);
  }, [e, maskVisible, gen, session, people]);

  const scan = useCallback(() => {
    setPeople('scan');
    session.findPeople().then((r) => setPeople(r.people), () => setPeople('fail'));
  }, [session]);
  useEffect(() => {
    const x = setTimeout(scan, 60); // first paint first
    return () => clearTimeout(x);
  }, [scan]);

  // ---- autosave ----
  const latest = useRef(e);
  latest.current = e;
  const saved = useRef(shot.edits);
  useEffect(() => {
    if (e === saved.current) return;
    const x = setTimeout(() => {
      saved.current = e;
      void updateShot(shot.id, { edits: e });
    }, 500);
    return () => clearTimeout(x);
  }, [e, shot.id]);
  // The same photo was edited in another tab: take that over, unless something here is not saved yet
  useEffect(() => {
    if (shot.edits === saved.current || latest.current !== saved.current) return;
    saved.current = shot.edits;
    (unclean(latest.current) ? amend : apply)(() => shot.edits);
  }, [shot.edits, apply, amend]);
  // Phones kill background tabs without warning: save the moment the app is left, not after the pause
  useEffect(() => {
    const flush = () => {
      if (saved.current === latest.current) return;
      saved.current = latest.current;
      saveBeforeExit(shot.id, latest.current);
    };
    const hidden = () => document.visibilityState === 'hidden' && flush();
    window.addEventListener('pagehide', flush);
    document.addEventListener('visibilitychange', hidden);
    return () => {
      window.removeEventListener('pagehide', flush);
      document.removeEventListener('visibilitychange', hidden);
    };
  }, [shot.id]);
  const first = useRef(shot.edits);
  useEffect(() => () => {
    if (latest.current === first.current) return;
    if (saved.current !== latest.current) void updateShot(shot.id, { edits: latest.current });
    queueThumb(shot.id);
  }, [shot.id]);

  useEffect(() => {
    const k = (ev: KeyboardEvent) => {
      if (!(ev.metaKey || ev.ctrlKey) || ev.key.toLowerCase() !== 'z') return;
      ev.preventDefault();
      if (ev.shiftKey) hist.redo();
      else hist.undo();
    };
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [hist]);

  // ---- editing helpers ----
  const flare = (p: Partial<Edits['flare']>) => set((v) => ({ ...v, flare: { ...v.flare, on: true, tuned: v.flare.on ? v.flare.tuned : {}, ...p } })); // a slider of the rays leaves light and colour alone
  const grade = (k: GradeKey, n: number) => set((v) => ({ ...v, grade: { ...v.grade, [k]: n } }));
  const onStroke = (pts: number[]) => {
    if (tab === 'lock') return apply((v) => ({ ...v, lock: true, mask: [...v.mask, { mode: maskMode, pts, r: maskSize / 2000 }] }));
    const dot = brush === 'line' && (pts.length < 4 || Math.hypot((pts[2] - pts[0]) * session.w, (pts[3] - pts[1]) * session.h) < Math.max(session.w, session.h) * 0.015);
    if (dot) return onTap(pts[0], pts[1]);
    if (brush === 'line' && pts.length === 4) apply((v) => ({ ...v, erase: [...v.erase, { kind: 'line', a: [pts[0], pts[1]], b: [pts[2], pts[3]], w: size / 1000 }] }));
    else apply((v) => ({ ...v, erase: [...v.erase, { kind: 'brush', pts, r: size / 2000 }] }));
  };
  // Rays from lamps are a live effect; broad smear streaks are found once and kept as eraser strokes that go away with it
  const [cleaning, setCleaning] = useState(false);
  const running = useRef(false);
  const clean = useCallback(async (put: typeof apply) => {
    if (running.current) return;
    running.current = true;
    setCleaning(true);
    try {
      await new Promise((r) => setTimeout(r, 30)); // let the button change first
      const was = cur.current, found = await session.streaks(was).catch(() => was.erase.filter((o) => o.kind === 'smear'));
      // Switched off, reset or undone meanwhile: that is the newer wish. New strokes of the user are no reason to throw the result away
      const now = cur.current, fresh = now.erase.slice(was.erase.length);
      const same = now.erase === was.erase || (fresh.length > 0 && !fresh.some((o) => 'auto' in o) && was.erase.every((o, i) => o === now.erase[i]));
      // One button does it all; light, colour or a look the user has already chosen stay as they are
      const tuned = session.finish(now, shot.source === 'camera');
      if (same && (now.flare.on || !was.flare.on)) put((v) => ({ ...v, flare: { ...v.flare, on: true, wide: true, rev: SEARCH, tuned: tuned ?? v.flare.tuned }, erase: [...withoutSmear(v.erase), ...found], grade: { ...v.grade, ...dimmed(v), ...tuned } }));
    } finally {
      running.current = false;
      setCleaning(false);
    }
  }, [session, cur, shot.id, shot.source, t]);
  /** Switched on again: as dark as the viewfinder was, unless the light has been changed */
  const dimmed = ({ grade, flare: { held, tuned } }: Edits) => (held && !tuned && GRADE_KEYS.every((k) => (held[0][k] ?? grade[k]) === grade[k]) ? held[1] : {});
  const cleanOff = (v: Edits): Edits => {
    // What the user has moved since then stays
    const { tuned, held } = v.flare, grade = swap(swap(v.grade, held?.[1], held?.[0]), tuned);
    return { ...v, flare: { ...v.flare, on: false, wide: false, tuned: undefined }, erase: withoutAuto(v), grade };
  };
  const toggleFlare = () => (e.flare.on ? apply(cleanOff) : void clean(apply));
  // A new photo or a pasted recipe comes with the cleaning on: a part of that step, not a new one
  const wants = unclean(e), busy = cleaning || wants; // an export asked for meanwhile opens as soon as it is done
  useEffect(() => {
    if (!wants || !gen || cleaning) return;
    // Already at work in the background: its result arrives with the photo's record
    const other = cleaningOf(shot.id);
    if (!other) return void clean(amend);
    setCleaning(true);
    void other.then(() => setCleaning(false));
  }, [wants, gen, cleaning, clean, amend, shot.id]);
  const onTap = (x: number, y: number) => {
    const op = session.streakAt(x, y);
    if (op) apply((v) => ({ ...v, erase: [...v.erase, op] }));
    else setNote(t.noStreak);
  };
  const paint: PaintMode = tab === 'erase' ? { kind: brush, size: size / 1000, color: '#fbb024' } : tab === 'lock' ? { kind: 'brush', size: maskSize / 1000, color: maskMode === 'add' ? '#fbb024' : '#f87171' } : null;

  const aiCall = useRef<AbortController | null>(null);
  useEffect(() => () => aiCall.current?.abort(), []); // leaving the editor cancels the request
  const runAi = async () => {
    const ctl = (aiCall.current = new AbortController()), { signal } = ctl;
    const late = setTimeout(() => ctl.abort(new Error('timeout')), 180_000);
    setAi('run');
    try {
      const p = await session.findPeople().catch(() => null);
      if (p) setPeople(p.people);
      else if (!e.mask.some((m) => m.mode === 'add')) throw new Error('NO_LOCK'); // never let a provider touch a photo whose faces are not masked
      session.render(e, maskVisible); // makes sure the people mask includes manual strokes
      const mask = buildMask(session.flareMask(e), session.peopleMask);
      if (!mask.some((v) => v)) throw new Error('NONE');
      const layer = await aiDeflare(settings.ai, session.small, mask, signal);
      const lid = `ai${Date.now().toString(36)}`;
      await saveAiLayers(shot.id, { [lid]: layer }); // before the edit that needs it
      if (signal.aborted) return;
      session.ai.set(lid, layer);
      apply((v) => ({ ...v, erase: [...v.erase, { kind: 'ai', id: lid }] }));
    } catch (x) {
      if (x instanceof DOMException && x.name === 'AbortError') return; // cancelled by the user
      const m = x instanceof Error ? x.message : String(x);
      setNote(m === 'NONE' ? t.aiNone : m === 'NO_LOCK' ? t.lockFail : `${t.aiFail}: ${m}`);
    } finally {
      clearTimeout(late);
      setAi('idle');
    }
  };

  const tabs: { id: Tab; label: string; icon: ReactNode; dirty: boolean }[] = [
    { id: 'flare', label: t.tFlare, icon: <WandSparkles size={20} />, dirty: e.flare.on },
    { id: 'erase', label: t.tErase, icon: <Eraser size={20} />, dirty: e.erase.length > 0 },
    { id: 'lock', label: t.tLock, icon: <ScanFace size={20} />, dirty: e.mask.length > 0 },
    { id: 'look', label: t.tLook, icon: <Film size={20} />, dirty: !!e.look.id },
    { id: 'light', label: t.tLight, icon: <Sun size={20} />, dirty: (['exposure', 'contrast', 'highlights', 'shadows', 'whites', 'blacks'] as const).some((k) => e.grade[k]) },
    { id: 'optic', label: t.tOptic, icon: <Aperture size={20} />, dirty: (['dehaze', 'clarity', 'denoise', 'sharp'] as const).some((k) => e.grade[k]) },
    { id: 'color', label: t.tColor, icon: <Palette size={20} />, dirty: (['temp', 'tint', 'vibrance', 'saturation'] as const).some((k) => e.grade[k]) },
  ];
  const slider = (k: GradeKey, label: string, min = -100): Param => ({ id: k, label, value: e.grade[k], min, max: 100, set: (n) => grade(k, n), format: k === 'exposure' ? (v) => `${v > 0 ? '+' : ''}${((v / 100) * 3).toFixed(2)} EV` : undefined });
  const looks = useMemo(() => LOOKS.filter((l) => l.group === group), [group]);
  const meta = useMemo(() => exifSummary(shot.exif), [shot.exif]);
  const lockText = people === 'scan' ? t.lockScan : people === 'fail' ? t.lockFail : people === 0 ? t.lockNone : `${t.people}: ${people}`;

  return (
    <main className="flex h-dvh flex-col overflow-hidden bg-black pt-[env(safe-area-inset-top)] pr-[env(safe-area-inset-right)] pl-[env(safe-area-inset-left)] lg:flex-row landscape:max-lg:flex-row">
      <h1 className="sr-only">{shot.name}</h1>
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        <header className="flex shrink-0 items-center gap-0.5 px-1.5 py-1">
          <IconButton label={t.back} onClick={() => navigate('/library')}><ArrowLeft size={21} /></IconButton>
          <IconButton label={t.undo} disabled={!hist.canUndo} onClick={hist.undo}><Undo2 size={20} /></IconButton>
          <IconButton label={t.redo} disabled={!hist.canRedo} onClick={hist.redo}><Redo2 size={20} /></IconButton>
          <p className="tele hidden min-w-0 flex-1 truncate px-3 text-center text-[12px] text-zinc-400 md:block">{shot.w}×{shot.h}{meta && ` · ${meta}`}</p>
          <span className="flex-1 md:hidden" />
          <IconButton label={t.split} active={split !== null} onClick={() => setSplit(split === null ? 0.5 : null)}><Columns2 size={20} /></IconButton>
          <IconButton label={t.hold} active={holding} onPointerDown={(ev) => { ev.currentTarget.setPointerCapture(ev.pointerId); setHolding(true); }} onPointerUp={() => setHolding(false)} onPointerCancel={() => setHolding(false)}
            onKeyDown={(ev) => (ev.key === ' ' || ev.key === 'Enter') && setHolding(true)} onKeyUp={() => setHolding(false)} onBlur={() => setHolding(false)} onContextMenu={(ev) => ev.preventDefault()}><Eye size={20} /></IconButton>
          <Button variant="primary" className="ml-1.5 min-h-10 px-3.5" aria-busy={exporting && busy} onClick={() => { commit(); setExporting(!(exporting && busy)); }}>{exporting && busy ? <Spinner /> : <Share size={16} aria-hidden />}<span className="max-[359px]:sr-only landscape:max-[700px]:sr-only">{t.export}</span></Button>
        </header>
        <div className="relative flex min-h-0 flex-1">
          <Stage session={session} onMount={mount} split={split} setSplit={setSplit} holding={holding} paint={paint} onStroke={onStroke} onTap={tab === 'flare' ? onTap : undefined} />
          {(note || ai === 'run') && <div className="pointer-events-none absolute inset-x-0 bottom-3 z-10 flex justify-center"><Note>{ai === 'run' ? <span className="flex items-center gap-2"><Spinner />{t.aiWork}</span> : note}</Note></div>}
        </div>
      </div>

      <div className="flex shrink-0 flex-col bg-black pb-[env(safe-area-inset-bottom)] lg:w-[380px] lg:flex-col-reverse lg:justify-end lg:border-l lg:border-zinc-900 landscape:max-lg:w-[320px]">
        <section aria-label={tabs.find((x) => x.id === tab)!.label} className="flex h-[204px] flex-col justify-center gap-2.5 px-4 pt-2 lg:h-auto lg:min-h-0 lg:flex-1 lg:justify-start lg:gap-5 lg:overflow-y-auto lg:px-5 lg:py-5">
          {tab === 'flare' && (
            <>
              <div className="flex items-center gap-2">
                <Button variant={e.flare.on ? 'secondary' : 'primary'} className="min-w-0 flex-1" aria-pressed={e.flare.on} disabled={cleaning} onClick={toggleFlare}>
                  {cleaning ? <Spinner /> : <WandSparkles size={18} aria-hidden className={cx(e.flare.on && 'text-amber-400')} />}{e.flare.on ? t.flareOn : t.flareAuto}
                </Button>
                {ai === 'run' ? <Button className="px-3 text-[13px]" onClick={() => aiCall.current?.abort()}><Spinner />{t.cancel}</Button> : <Button className="px-3 text-[13px]" onClick={() => (aiReady(settings.ai) ? setAi('ask') : uiStore.openSettings())}><Sparkles size={16} aria-hidden />{aiReady(settings.ai) ? 'AI' : t.aiSetup}</Button>}
              </div>
              {ai === 'ask' ? (
                <div className="flex flex-col gap-2 text-[13px] text-zinc-300">
                  <p>{t.aiSend}{settings.ai.provider === 'custom' && ` (${settings.ai.url})`}</p>
                  <div className="flex gap-2"><Button variant="primary" className="flex-1" onClick={() => void runAi()}>{t.send}</Button><Button className="flex-1" onClick={() => setAi('idle')}>{t.cancel}</Button></div>
                </div>
              ) : (
                <>
                  <Params onCommit={commit} list={[
                    { id: 'ray', label: t.ray, value: e.flare.ray, min: 0, max: 100, set: (n) => flare({ ray: n }), format: (v) => `${v}%`, neutral: 0 },
                    { id: 'halo', label: t.halo, value: e.flare.halo, min: 0, max: 100, set: (n) => flare({ halo: n }), format: (v) => `${v}%`, neutral: 0 },
                    { id: 'threshold', label: t.threshold, value: e.flare.threshold, min: 50, max: 99, set: (n) => flare({ threshold: n }), format: (v) => `${v}%`, neutral: 88 },
                    { id: 'angle', label: t.angle, value: e.flare.angle ?? -1, min: -1, max: 180, set: (n) => flare({ angle: n < 0 ? null : n }), format: (v) => (v < 0 ? t.auto : `${v}°`), neutral: -1 },
                  ]} />
                  <p className="flex flex-wrap gap-x-2 text-[11px] leading-tight text-zinc-300"><span className="tele tracking-tighter text-zinc-400" data-testid="flare-info">{e.flare.on && info?.lights ? `${t.sources}: ${info.lights} · ${t.rays}: ${info.rays + e.erase.filter((o) => (o.kind === 'line' || o.kind === 'ray') && o.auto).length}` : ''}</span>{t.tapHint}</p>
                </>
              )}
            </>
          )}
          {tab === 'erase' && (
            <>
              <div className="flex items-center gap-2">
                <Segmented className="flex-1" label={t.tErase} value={brush} onChange={setBrush} options={[{ value: 'line', label: <span className="inline-flex items-center gap-1.5"><Minus size={16} className="-rotate-45" aria-hidden />{t.line}</span> }, { value: 'brush', label: <span className="inline-flex items-center gap-1.5"><Paintbrush size={15} aria-hidden />{t.brush}</span> }]} />
                <IconButton label={t.clear} disabled={!withoutAuto(e).length} onClick={() => apply((v) => ({ ...v, erase: v.erase.filter((o) => 'auto' in o) }))}><Trash2 size={19} /></IconButton>
              </div>
              <Ruler label={t.size} value={size} min={6} max={160} neutral={6} onChange={setSize} format={(v) => `${(v / 10).toFixed(1)}%`} />
              <p className="text-[13px] text-zinc-400">{brush === 'line' ? t.lineHint : t.brushHint}</p>
            </>
          )}
          {tab === 'lock' && (
            <>
              <div className="flex items-center justify-between gap-3">
                <p className="flex min-w-0 items-center gap-2 text-[13px] text-zinc-200" data-testid="people">{people === 'scan' && <Spinner />}<span>{lockText}</span></p>
                <div className="flex shrink-0">
                  <IconButton label={t.showMask} active={showMask} onClick={() => setShowMask(!showMask)}><Eye size={19} /></IconButton>
                  <IconButton label={t.clear} disabled={!e.mask.length} onClick={() => apply((v) => ({ ...v, mask: [] }))}><RotateCcw size={18} /></IconButton>
                </div>
              </div>
              <div className="flex items-center gap-4">
                <Segmented className="flex-1" label={t.tLock} value={maskMode} onChange={setMaskMode} options={[{ value: 'add', label: <span className="inline-flex items-center gap-1.5"><Plus size={16} aria-hidden className="max-[379px]:hidden landscape:max-lg:hidden" />{t.addMask}</span> }, { value: 'erase', label: <span className="inline-flex items-center gap-1.5"><Minus size={16} aria-hidden className="max-[379px]:hidden landscape:max-lg:hidden" />{t.eraseMask}</span> }]} />
                <div className="w-28"><Ruler hideLabel label={t.size} value={maskSize} min={15} max={240} neutral={15} onChange={setMaskSize} /></div>
              </div>
              <Toggle label={t.lockOn} checked={e.lock} onChange={(lock) => apply((v) => ({ ...v, lock }))} hint={t.lockHint} />
            </>
          )}
          {tab === 'look' && (
            <>
              <Segmented label={t.tLook} value={group} onChange={setGroup} options={[{ value: 'g7x', label: t.g7x }, { value: 'film', label: t.film }, { value: 'mine', label: t.mine }]} />
              {group === 'mine' ? <Mine presets={presets} onApply={(r) => apply((v) => applyRecipe(v, r))} edits={e} notify={setNote} /> : (
                <>
                  <div className="-mx-4 lg:mx-0"><div className="lg:hidden"><LookStrip looks={looks} value={e.look.id} onPick={(lid) => apply((v) => ({ ...v, look: { ...v.look, id: lid } }))} /></div><div className="hidden lg:block"><LookStrip wrap looks={looks} value={e.look.id} onPick={(lid) => apply((v) => ({ ...v, look: { ...v.look, id: lid } }))} /></div></div>
                  <Ruler label={t.amount} value={e.look.amount} min={0} max={100} neutral={0} disabled={!e.look.id} onChange={(n) => set((v) => ({ ...v, look: { ...v.look, amount: n } }))} onCommit={commit} format={(v) => `${v}%`} />
                </>
              )}
            </>
          )}
          {tab === 'light' && <Button className="shrink-0" onClick={() => apply((v) => ({ ...v, grade: { ...v.grade, ...session.enhanced() } }))}><Sparkles size={17} aria-hidden className="text-amber-400" />{t.enhance}</Button>}
          {tab === 'light' && <Params key="light" onCommit={commit} list={[slider('exposure', t.exposure), slider('contrast', t.contrast), slider('highlights', t.highlights), slider('shadows', t.shadows), slider('whites', t.whites), slider('blacks', t.blacks)]} />}
          {tab === 'optic' && <Params key="optic" onCommit={commit} list={[slider('dehaze', t.dehaze), slider('clarity', t.clarity), slider('denoise', t.denoise, 0), slider('sharp', t.sharp, 0)]} />}
          {tab === 'color' && <Params key="color" onCommit={commit} list={[slider('temp', t.temp), slider('tint', t.tint), slider('vibrance', t.vibrance), slider('saturation', t.saturation)]} />}
        </section>

        <div className="no-bar flex shrink-0 overflow-x-auto border-t border-zinc-900 px-1 lg:grid lg:grid-cols-7 lg:border-t-0 lg:border-b" role="tablist" aria-label="OpticLab">
          {tabs.map((x) => (
            <button key={x.id} type="button" role="tab" aria-selected={tab === x.id} onClick={() => setTab(x.id)} className={cx('relative flex h-15 min-w-[54px] flex-1 flex-col items-center justify-center gap-1 text-[11px] focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-amber-400', tab === x.id ? 'text-amber-400' : 'text-zinc-300')}>
              {x.icon}
              <span>{x.label}</span>
              {x.dirty && <i className="absolute top-2 left-1/2 ml-3 h-1.5 w-1.5 rounded-full bg-amber-400" />}
            </button>
          ))}
        </div>
      </div>
      <ExportSheet open={exporting && !busy} onClose={() => setExporting(false)} session={session} edits={e} shot={shot} original={files.heic ?? files.original} />
    </main>
  );
}

interface Param { id: string; label: string; value: number; min: number; max: number; set: (n: number) => void; format?: (v: number) => string; neutral?: number }

/** Phones: value chips + one big slider under the thumb. Desktop: all sliders at once. */
function Params({ list, onCommit }: { list: Param[]; onCommit: () => void }) {
  const [sel, setSel] = useState(list[0].id);
  const p = list.find((x) => x.id === sel) ?? list[0];
  const zero = (x: Param) => x.neutral ?? 0;
  return (
    <>
      <div className="flex flex-col gap-2.5 lg:hidden">
        <div className="no-bar -mx-4 flex gap-1.5 overflow-x-auto px-4">
          {list.map((x) => (
            <button key={x.id} type="button" aria-pressed={x.id === p.id} onClick={() => setSel(x.id)} className={cx('flex h-13 min-w-[74px] shrink-0 flex-col items-center justify-center rounded-md px-2.5', x.id === p.id ? 'bg-zinc-800' : 'bg-zinc-950')}>
              <span className={cx('tele text-[13px]', x.value !== zero(x) ? 'text-amber-400' : 'text-zinc-200')}>{x.format ? x.format(x.value).replace(' EV', '') : x.value > 0 && x.min < 0 ? `+${x.value}` : x.value}</span>
              <span className={cx('text-[11px] whitespace-nowrap', x.id === p.id ? 'text-white' : 'text-zinc-400')}>{x.label}</span>
            </button>
          ))}
        </div>
        <Ruler key={p.id} hideLabel label={p.label} value={p.value} min={p.min} max={p.max} neutral={zero(p)} onChange={p.set} onCommit={onCommit} format={p.format} />
      </div>
      <div className="hidden flex-col gap-3 lg:flex">
        {list.map((x) => <Ruler key={x.id} label={x.label} value={x.value} min={x.min} max={x.max} neutral={zero(x)} onChange={x.set} onCommit={onCommit} format={x.format} />)}
      </div>
    </>
  );
}

function Mine({ presets, onApply, edits, notify }: { presets: ReturnType<typeof useLibrary>['presets']; onApply: (r: ReturnType<typeof recipeOf>) => void; edits: Edits; notify: (m: string) => void }) {
  const t = useT();
  const [name, setName] = useState<string | null>(null);
  const clip = clipboard.get();
  if (name !== null)
    return (
      <form className="flex gap-2" onSubmit={(ev) => { ev.preventDefault(); if (name.trim()) void addPreset(name.trim(), recipeOf(edits)); setName(null); }}>
        <input id="preset-name" autoFocus aria-label={t.presetName} placeholder={t.presetName} value={name} maxLength={40} onChange={(ev) => setName(ev.target.value)} className="h-11 min-w-0 flex-1 rounded-lg bg-zinc-900 px-3 text-base outline-none focus:ring-1 focus:ring-amber-400" />
        <Button type="submit" variant="primary" disabled={!name.trim()}>{t.done}</Button>
      </form>
    );
  return (
    <>
      <div className="no-bar flex min-h-11 items-center gap-1.5 overflow-x-auto lg:flex-wrap">
        {presets.length === 0 && <p className="text-[13px] text-zinc-400">{t.noPresets}</p>}
        {presets.map((p) => (
          <span key={p.id} className="flex shrink-0 items-center rounded-md bg-zinc-900">
            <button type="button" className="h-11 max-w-44 truncate pl-3 text-[13px]" onClick={() => onApply(p.recipe)}>{p.name}</button>
            <button type="button" aria-label={`${t.delete}: ${p.name}`} className="flex h-11 w-11 items-center justify-center text-zinc-400" onClick={() => void removePreset(p.id)}><Trash2 size={14} /></button>
          </span>
        ))}
      </div>
      <div className="flex gap-1.5">
        <Button className="min-w-0 flex-1 px-2 text-[13px]" onClick={() => setName('')}>{t.savePreset}</Button>
        <IconButton className="bg-zinc-900" label={t.copy} onClick={() => { clipboard.set(recipeOf(edits)); notify(t.copied); }}><ClipboardCopy size={18} /></IconButton>
        <IconButton className="bg-zinc-900" label={t.paste} disabled={!clip} onClick={() => clip && onApply(clip)}><ClipboardPaste size={18} /></IconButton>
        <IconButton className="bg-zinc-900" label={t.resetAll} onClick={() => onApply(recipeOf(defaultEdits()))}><RotateCcw size={18} /></IconButton>
      </div>
    </>
  );
}
