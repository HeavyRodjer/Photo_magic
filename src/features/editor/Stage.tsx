import { useCallback, useEffect, useImperativeHandle, useRef, useState, type PointerEvent as RPointer, type Ref } from 'react';
import type { PhotoSession } from '../../engine/session';
import { useT } from '../../strings';

export interface Stroke {
  pts: number[];
}
export interface StageApi {
  canvas: () => HTMLCanvasElement | null;
}
export type PaintMode = { kind: 'line' | 'brush'; /** width as a fraction of the long side */ size: number; color: string } | null;

const LOUPE = 128;

/**
 * Picture area: pinch-zoom up to 400 %, pan, before/after curtain and finger painting with a loupe.
 * Zoom and pan are written straight to the DOM, so gestures do not re-render React.
 */
export function Stage({ session, onMount, split, setSplit, holding, paint, onStroke, onTap, ref }: {
  session: PhotoSession; onMount: (host: HTMLElement) => HTMLCanvasElement; split: number | null; setSplit: (v: number) => void; holding: boolean; paint: PaintMode; onStroke: (pts: number[]) => void; /** A short touch without a drag (0..1) */ onTap?: (x: number, y: number) => void; ref?: Ref<StageApi>;
}) {
  const t = useT();
  const box = useRef<HTMLDivElement>(null);
  const layer = useRef<HTMLDivElement>(null);
  const orig = useRef<HTMLCanvasElement>(null);
  const over = useRef<HTMLDivElement>(null);
  const gl = useRef<HTMLCanvasElement | null>(null);
  const loupe = useRef<HTMLCanvasElement>(null);
  const line = useRef<SVGPolylineElement>(null);
  const view = useRef({ z: 1, x: 0, y: 0 });
  const [fit, setFit] = useState({ w: 0, h: 0, W: 0, H: 0 });
  const [zoomed, setZoomed] = useState(1);
  useImperativeHandle(ref, () => ({ canvas: () => gl.current }));

  useEffect(() => {
    gl.current = onMount(over.current!);
    const c = orig.current!;
    c.width = session.proxy.width;
    c.height = session.proxy.height;
    c.getContext('2d')!.drawImage(session.proxy, 0, 0);
    // eslint-disable-next-line
  }, [session]);

  const paintView = useCallback(() => {
    const { z, x, y } = view.current;
    if (layer.current) layer.current.style.transform = `translate(${x}px, ${y}px) scale(${z})`;
    // The curtain stays under the finger while the picture is zoomed
    const el = over.current, f = fit;
    if (el) {
      const cut = split === null || !f.w ? 0 : ((split * f.W - (f.W - f.w * z) / 2 - x) / (f.w * z)) * 100;
      el.style.clipPath = holding ? 'inset(0 0 0 100%)' : split === null ? '' : `inset(0 0 0 ${Math.min(100, Math.max(0, cut))}%)`;
    }
  }, [fit, split, holding]);
  useEffect(paintView, [paintView]);

  useEffect(() => {
    const el = box.current!;
    const ro = new ResizeObserver(() => {
      const W = el.clientWidth, H = el.clientHeight, k = Math.min(W / session.w, H / session.h);
      setFit({ w: session.w * k, h: session.h * k, W, H });
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [session]);

  const setView = (z: number, x: number, y: number) => {
    z = Math.min(4, Math.max(1, z));
    const mx = Math.max(0, (fit.w * z - fit.W) / 2), my = Math.max(0, (fit.h * z - fit.H) / 2);
    view.current = { z, x: Math.min(mx, Math.max(-mx, x)), y: Math.min(my, Math.max(-my, y)) };
    paintView();
    setZoomed(Math.round(z * 100) / 100);
  };
  const zoomAt = (k: number, cx: number, cy: number) => {
    const v = view.current, z = Math.min(4, Math.max(1, v.z * k)), q = z / v.z;
    setView(z, cx - (cx - v.x) * q, cy - (cy - v.y) * q);
  };
  /** Pointer position relative to the centre of the box */
  const rel = (e: { clientX: number; clientY: number }) => {
    const r = box.current!.getBoundingClientRect();
    return [e.clientX - r.left - r.width / 2, e.clientY - r.top - r.height / 2] as const;
  };
  const toImage = (e: { clientX: number; clientY: number }): [number, number] => {
    const [x, y] = rel(e), v = view.current;
    return [(x - v.x) / (fit.w * v.z) + 0.5, (y - v.y) / (fit.h * v.z) + 0.5];
  };

  const ptr = useRef(new Map<number, { x: number; y: number }>());
  const gest = useRef<{ kind: 'none' | 'pan' | 'pinch' | 'paint' | 'split'; d: number; cx: number; cy: number; pts: number[] }>({ kind: 'none', d: 0, cx: 0, cy: 0, pts: [] });
  const tap = useRef({ t: 0, x: 0, y: 0 });
  const single = useRef(0);
  useEffect(() => () => clearTimeout(single.current), []);

  const drawStroke = (e?: { clientX: number; clientY: number }) => {
    const g = gest.current, pl = line.current!, lp = loupe.current!;
    if (g.kind !== 'paint' || !paint) {
      pl.setAttribute('points', '');
      lp.style.display = 'none';
      return;
    }
    const pts: string[] = [];
    for (let i = 0; i < g.pts.length; i += 2) pts.push(`${g.pts[i] * session.w},${g.pts[i + 1] * session.h}`);
    if (pts.length === 1) pts.push(pts[0]);
    pl.setAttribute('points', pts.join(' '));
    if (!e || !gl.current) return;
    // Loupe: what is under the finger, magnified, in the corner away from it
    const [ix, iy] = toImage(e), [bx, by] = rel(e), src = gl.current;
    lp.style.display = 'block';
    lp.style.left = bx < 0 && by < 0 ? 'auto' : '12px';
    lp.style.right = bx < 0 && by < 0 ? '12px' : 'auto';
    const x = lp.getContext('2d')!, dpr = lp.width / LOUPE, scale = Math.max(2.2, view.current.z * 1.8);
    const span = (LOUPE / (fit.w * scale)) * src.width;
    x.fillStyle = '#000';
    x.fillRect(0, 0, lp.width, lp.height);
    x.drawImage(src, ix * src.width - span / 2, iy * src.height - span / 2, span, span, 0, 0, lp.width, lp.height);
    x.strokeStyle = paint.color;
    x.lineWidth = 1.5 * dpr;
    const rad = ((paint.size * Math.max(fit.w, fit.h) * scale) / 2) * dpr;
    x.beginPath();
    x.arc(lp.width / 2, lp.height / 2, Math.max(2, rad), 0, Math.PI * 2);
    x.stroke();
  };

  const onDown = (e: RPointer) => {
    if (e.button > 0) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    ptr.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    const g = gest.current, n = ptr.current.size;
    clearTimeout(single.current);
    if (n === 2) {
      tap.current.t = 0;
      const [a, b] = [...ptr.current.values()];
      Object.assign(g, { kind: 'pinch', d: Math.hypot(a.x - b.x, a.y - b.y), cx: (a.x + b.x) / 2, cy: (a.y + b.y) / 2, pts: [] });
      drawStroke();
      return;
    }
    if (n > 2) return;
    const [x] = rel(e);
    if (paint) {
      const [ix, iy] = toImage(e);
      if (ix < -0.05 || iy < -0.05 || ix > 1.05 || iy > 1.05) return;
      Object.assign(g, { kind: 'paint', pts: [ix, iy] });
      drawStroke(e);
      return;
    }
    if (split !== null && Math.abs(x + fit.W / 2 - split * fit.W) < 28) {
      g.kind = 'split';
      return;
    }
    Object.assign(g, { kind: 'pan', cx: e.clientX, cy: e.clientY });
    const now = e.timeStamp, p = tap.current;
    if (now - p.t < 320 && Math.hypot(p.x - e.clientX, p.y - e.clientY) < 24) {
      const [bx, by] = rel(e);
      if (view.current.z > 1.05) setView(1, 0, 0);
      else zoomAt(2.5, bx, by);
      tap.current.t = 0;
    } else tap.current = { t: now, x: e.clientX, y: e.clientY };
  };
  const onMove = (e: RPointer) => {
    if (!ptr.current.has(e.pointerId)) return;
    ptr.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    const g = gest.current, v = view.current;
    if (g.kind === 'pinch' && ptr.current.size >= 2) {
      const [a, b] = [...ptr.current.values()], d = Math.hypot(a.x - b.x, a.y - b.y), cx = (a.x + b.x) / 2, cy = (a.y + b.y) / 2;
      const [rx, ry] = rel({ clientX: cx, clientY: cy });
      const q = Math.min(4, Math.max(1, (v.z * d) / g.d)) / v.z;
      setView(v.z * q, rx - (rx - v.x) * q + (cx - g.cx), ry - (ry - v.y) * q + (cy - g.cy));
      Object.assign(g, { d, cx, cy });
    } else if (g.kind === 'pan') {
      setView(v.z, v.x + e.clientX - g.cx, v.y + e.clientY - g.cy);
      Object.assign(g, { cx: e.clientX, cy: e.clientY });
    } else if (g.kind === 'split') {
      const [x] = rel(e);
      setSplit(Math.min(0.98, Math.max(0.02, x / fit.W + 0.5)));
    } else if (g.kind === 'paint' && paint) {
      const [x, y] = toImage(e), n = g.pts.length;
      if (paint.kind === 'line') g.pts = [g.pts[0], g.pts[1], x, y];
      else if (Math.hypot((x - g.pts[n - 2]) * fit.w, (y - g.pts[n - 1]) * fit.h) * v.z > 3) g.pts.push(x, y);
      drawStroke(e);
    }
  };
  const onUp = (e: RPointer) => {
    if (!ptr.current.delete(e.pointerId)) return;
    const g = gest.current;
    if (g.kind === 'paint') {
      const pts = g.pts;
      g.kind = 'none';
      drawStroke();
      if (e.type === 'pointerup' && pts.length) onStroke(pts.map((v) => Math.round(v * 1e5) / 1e5));
    } else if (!ptr.current.size) {
      const p = tap.current;
      if (onTap && g.kind === 'pan' && e.type === 'pointerup' && p.t && e.timeStamp - p.t < 300 && Math.hypot(p.x - e.clientX, p.y - e.clientY) < 10) {
        const [x, y] = toImage(e);
        if (x >= 0 && y >= 0 && x <= 1 && y <= 1) single.current = window.setTimeout(() => onTap(x, y), 330); // a second touch means zoom
      }
      g.kind = 'none';
    }
    else if (g.kind === 'pinch') {
      const [p] = ptr.current.values();
      Object.assign(g, { kind: paint ? 'none' : 'pan', cx: p.x, cy: p.y });
    }
  };
  useEffect(() => {
    const el = box.current!;
    const wheel = (e: WheelEvent) => {
      e.preventDefault();
      const [x, y] = rel(e);
      zoomAt(Math.exp(-e.deltaY * (e.ctrlKey ? 0.012 : 0.0022)), x, y);
    };
    el.addEventListener('wheel', wheel, { passive: false });
    return () => el.removeEventListener('wheel', wheel);
  });

  const long = Math.max(session.w, session.h);
  return (
    <div ref={box} data-testid="stage" className="stage relative min-h-0 min-w-0 flex-1 overflow-hidden bg-black" style={{ cursor: paint ? 'crosshair' : zoomed > 1 ? 'grab' : 'default' }}
      onPointerDown={onDown} onPointerMove={onMove} onPointerUp={onUp} onPointerCancel={onUp}>
      <div className="absolute inset-0 flex items-center justify-center">
        <div ref={layer} className="relative shrink-0 origin-center will-change-transform" style={{ width: fit.w, height: fit.h }}>
          <canvas ref={orig} className="absolute inset-0 h-full w-full" data-testid="original" />
          <div ref={over} className="absolute inset-0 [&>canvas]:h-full [&>canvas]:w-full" />
          <svg viewBox={`0 0 ${session.w} ${session.h}`} className="pointer-events-none absolute inset-0 h-full w-full overflow-visible" aria-hidden>
            <polyline ref={line} fill="none" stroke={paint?.color ?? 'none'} strokeOpacity=".5" strokeWidth={(paint?.size ?? 0) * long} strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </div>
      </div>
      {split !== null && !holding && (
        <div className="pointer-events-none absolute inset-y-0" style={{ left: `${split * 100}%` }}>
          <div className="absolute inset-y-0 -left-px w-0.5 bg-white" />
          <div className="absolute top-1/2 -left-4 flex h-8 w-8 items-center justify-center rounded-full bg-white text-black">
            <svg width="16" height="10" viewBox="0 0 16 10" aria-hidden><path d="M5 1 1 5l4 4M11 1l4 4-4 4" fill="none" stroke="currentColor" strokeWidth="1.8" /></svg>
          </div>
          <span className="absolute top-3 right-3 rounded-sm bg-black/60 px-1.5 py-0.5 text-[11px] whitespace-nowrap">{t.before}</span>
          <span className="absolute top-3 left-3 rounded-sm bg-black/60 px-1.5 py-0.5 text-[11px] whitespace-nowrap">{t.after}</span>
        </div>
      )}
      {holding && <span className="pointer-events-none absolute top-3 left-3 rounded-sm bg-black/60 px-1.5 py-0.5 text-[11px]">{t.original}</span>}
      {zoomed > 1.01 && <button type="button" onPointerDown={(e) => e.stopPropagation()} onClick={() => setView(1, 0, 0)} className="tele absolute right-2 bottom-2 h-11 rounded-md bg-black/60 px-2.5 text-[12px] text-white">{Math.round(zoomed * 100)}%</button>}
      <canvas ref={loupe} width={LOUPE * 2} height={LOUPE * 2} className="pointer-events-none absolute top-3 hidden rounded-full border-2 border-white" style={{ width: LOUPE, height: LOUPE }} aria-hidden />
    </div>
  );
}
