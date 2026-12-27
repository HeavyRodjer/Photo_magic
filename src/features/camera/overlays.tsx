import { useEffect, useRef, type RefObject } from 'react';
import type { Histogram } from '../../engine/liveEngine';
import type { Grid } from '../../lib/settings';

const PHI = 0.381966;
export function GridOverlay({ grid }: { grid: Grid }) {
  if (grid === 'off') return null;
  const p = grid === 'thirds' ? [1 / 3, 2 / 3] : grid === 'golden' ? [PHI, 1 - PHI] : [];
  return (
    <svg className="pointer-events-none absolute inset-0 h-full w-full" aria-hidden>
      <g stroke="#fff" strokeOpacity=".38" strokeWidth="1">
        {p.map((v) => <line key={`v${v}`} x1={`${v * 100}%`} x2={`${v * 100}%`} y1="0" y2="100%" />)}
        {p.map((v) => <line key={`h${v}`} y1={`${v * 100}%`} y2={`${v * 100}%`} x1="0" x2="100%" />)}
      </g>
      {grid === 'cross' && (
        <svg x="50%" y="50%" overflow="visible">
          <path d="M-22 0H-5M5 0H22M0 -22V-5M0 5V22" stroke="#fff" strokeOpacity=".8" strokeWidth="1.25" />
        </svg>
      )}
    </svg>
  );
}

export function LevelOverlay({ roll }: { roll: number | null }) {
  if (roll === null) return null;
  const ok = Math.abs(roll) <= 1;
  return (
    <div className="pointer-events-none absolute inset-0 flex items-center justify-center" aria-hidden>
      <div className="absolute flex w-[62%] max-w-80 justify-between"><i className="h-px w-5 bg-white/60" /><i className="h-px w-5 bg-white/60" /></div>
      <div className={ok ? 'h-0.5 w-[48%] max-w-60 bg-emerald-400' : 'h-px w-[48%] max-w-60 bg-white'} style={{ transform: `rotate(${-roll}deg)` }} />
      <span className={`tele absolute mt-9 text-[11px] ${ok ? 'text-emerald-400' : 'text-white'}`}>{roll.toFixed(1)}°</span>
    </div>
  );
}

/** RGB + luma histogram; the parent writes data into `sink` straight from the render loop, without React renders. */
export function HistogramView({ sink, className }: { sink: RefObject<((h: Histogram) => void) | null>; className?: string }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const c = ref.current!, x = c.getContext('2d')!;
    sink.current = (h) => {
      const { width: w, height: H } = c;
      x.clearRect(0, 0, w, H);
      ['#ff4d4d', '#3ddc6a', '#4d8dff', '#ffffff'].forEach((color, ch) => {
        x.beginPath();
        x.moveTo(0, H);
        for (let i = 0; i < 64; i++) x.lineTo((i / 63) * w, H - h[ch * 64 + i] * (H - 2));
        x.lineTo(w, H);
        x.globalCompositeOperation = ch < 3 ? 'lighter' : 'source-over';
        x.globalAlpha = ch < 3 ? 0.55 : 0.9;
        if (ch < 3) {
          x.fillStyle = color;
          x.fill();
        } else {
          x.strokeStyle = color;
          x.lineWidth = 1.5;
          x.stroke();
        }
      });
      x.globalAlpha = 1;
      // Clipping markers: crushed blacks / blown highlights
      const clip = (i: number) => Math.max(h[i], h[64 + i], h[128 + i]);
      x.fillStyle = '#ff4d4d';
      if (clip(0) > 0.55) x.fillRect(0, 0, 4, 6);
      if (clip(63) > 0.3) x.fillRect(w - 4, 0, 4, 6);
    };
    return () => void (sink.current = null);
  }, [sink]);
  return <canvas ref={ref} width={192} height={80} aria-hidden className={className} />;
}
