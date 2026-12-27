import { useEffect, useId, useRef, type ButtonHTMLAttributes, type CSSProperties, type ReactNode } from 'react';
import { X } from 'lucide-react';
import { useT } from '../../strings';

export const cx = (...c: (string | false | null | undefined)[]) => c.filter(Boolean).join(' ');
const focus = 'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-amber-400 disabled:pointer-events-none disabled:opacity-35';

const variants = {
  primary: 'bg-amber-400 text-black hover:bg-amber-300 active:bg-amber-500',
  secondary: 'bg-zinc-800 text-white hover:bg-zinc-700 active:bg-zinc-600',
  ghost: 'text-zinc-300 hover:bg-zinc-900 active:bg-zinc-800',
  danger: 'bg-red-500/15 text-red-300 hover:bg-red-500/25',
};
export function Button({ variant = 'secondary', className, ...rest }: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: keyof typeof variants }) {
  return <button type="button" {...rest} className={cx('inline-flex min-h-11 items-center justify-center gap-2 rounded-lg px-4 text-sm [&_svg]:shrink-0 font-medium transition-colors', focus, variants[variant], className)} />;
}

/** 44 px icon button; `label` is the accessible name. */
export function IconButton({ label, active, className, ...rest }: ButtonHTMLAttributes<HTMLButtonElement> & { label: string; active?: boolean }) {
  return (
    <button type="button" aria-label={label} title={label} aria-pressed={active} {...rest}
      className={cx('inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-lg transition-colors', focus, active ? 'text-amber-400' : 'text-zinc-200 hover:bg-zinc-900 active:bg-zinc-800', className)} />
  );
}

/** Ruler slider: fill grows from the neutral point, double tap returns to it. */
export function Ruler({ label, value, min, max, step = 1, neutral = Math.max(min, Math.min(0, max)), onChange, onCommit, format, hideLabel, disabled }: {
  label: string; value: number; min: number; max: number; step?: number; neutral?: number; onChange: (v: number) => void; onCommit?: (v: number) => void; format?: (v: number) => string; hideLabel?: boolean; disabled?: boolean;
}) {
  const id = useId();
  const pct = (v: number) => ((v - min) / (max - min)) * 100;
  const a = Math.min(pct(neutral), pct(value)), b = Math.max(pct(neutral), pct(value));
  // background-position in % is relative to the free space, hence the correction
  const span = b - a, from = span >= 100 ? 0 : (a / (100 - span)) * 100;
  const text = format ? format(value) : value > 0 && min < 0 ? `+${value}` : String(value);
  const reset = () => {
    onChange(neutral);
    onCommit?.(neutral);
  };
  const touch = useRef({ from: value, t: 0, x: 0 });
  return (
    <div className={cx('min-w-0', disabled && 'opacity-40')}>
      {!hideLabel && (
        <div className="flex items-baseline justify-between gap-3 text-[13px]">
          <label htmlFor={id} className="truncate text-zinc-300">{label}</label>
          <button type="button" onClick={reset} className="tele -my-3 min-h-11 min-w-11 text-right text-zinc-100 tabular-nums" title={label}>{text}</button>
        </div>
      )}
      <input id={id} type="range" className="ruler block" aria-label={label} aria-valuetext={text} min={min} max={max} step={step} value={value} disabled={disabled}
        style={{ '--from': `${from}%`, '--span': `${span}%` } as CSSProperties}
        onChange={(e) => {
          let v = Number(e.target.value);
          if (neutral > min && neutral < max && Math.abs(v - neutral) <= (max - min) * 0.012 && Math.abs(v - value) > step) v = neutral; // detent
          onChange(v);
        }}
        onPointerDown={(e) => {
          const p = touch.current, again = e.timeStamp - p.t < 350 && Math.abs(e.clientX - p.x) < 24;
          touch.current = { from: value, t: again ? -1 : e.timeStamp, x: e.clientX };
        }}
        onPointerUp={(e) => (touch.current.t < 0 ? reset() : onCommit?.(Number(e.currentTarget.value)))}
        onPointerCancel={() => { // the finger was scrolling the page, not moving the slider
          onChange(touch.current.from);
          onCommit?.(touch.current.from);
        }}
        onKeyUp={(e) => onCommit?.(Number(e.currentTarget.value))} onDoubleClick={reset} />
    </div>
  );
}

export function Toggle({ label, checked, onChange, hint }: { label: string; checked: boolean; onChange: (v: boolean) => void; hint?: string }) {
  return (
    <button type="button" role="switch" aria-checked={checked} onClick={() => onChange(!checked)} className={cx('flex min-h-11 w-full items-center justify-between gap-4 text-left', focus)}>
      <span className="min-w-0">
        <span className="block text-sm text-zinc-200">{label}</span>
        {hint && <span className="block text-xs text-zinc-400">{hint}</span>}
      </span>
      <span className={cx('relative h-7 w-12 shrink-0 rounded-full transition-colors', checked ? 'bg-amber-400' : 'bg-zinc-700')}>
        <span className={cx('absolute top-0.5 left-0.5 h-6 w-6 rounded-full transition-transform', checked ? 'translate-x-5 bg-black' : 'bg-zinc-200')} />
      </span>
    </button>
  );
}

export function Segmented<V extends string | number>({ label, value, options, onChange, className }: { label: string; value: V; options: { value: V; label: ReactNode }[]; onChange: (v: V) => void; className?: string }) {
  return (
    <div role="radiogroup" aria-label={label} className={cx('flex rounded-lg bg-zinc-900 p-0.5', className)}>
      {options.map((o) => (
        <button key={String(o.value)} type="button" role="radio" aria-checked={o.value === value} onClick={() => onChange(o.value)}
          className={cx('min-h-11 min-w-0 flex-1 truncate rounded-md px-2 text-[13px] transition-colors', focus, o.value === value ? 'bg-zinc-700 font-medium text-white' : 'text-zinc-400 hover:text-zinc-200')}>
          {o.label}
        </button>
      ))}
    </div>
  );
}

/** Bottom sheet on phones, side panel on desktop. Esc / backdrop closes. */
export function Sheet({ open, onClose, title, children }: { open: boolean; onClose: () => void; title: string; children: ReactNode }) {
  const panel = useRef<HTMLDivElement>(null);
  const t = useT();
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    if (!open) return;
    const prev = document.activeElement as HTMLElement | null;
    panel.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.stopPropagation();
      close.current();
    };
    window.addEventListener('keydown', onKey, true);
    return () => {
      window.removeEventListener('keydown', onKey, true);
      prev?.focus?.();
    };
  }, [open]);
  if (!open) return null;
  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center md:items-stretch md:justify-end">
      <div className="absolute inset-0 bg-black/65" onClick={onClose} aria-hidden />
      <div ref={panel} role="dialog" aria-modal="true" aria-label={title} tabIndex={-1}
        className="relative flex max-h-[88dvh] w-full flex-col rounded-t-2xl border-t border-zinc-800 bg-zinc-950 pb-[env(safe-area-inset-bottom)] outline-none md:pr-[env(safe-area-inset-right)] md:pt-[env(safe-area-inset-top)] md:max-h-none md:w-[420px] md:rounded-none md:border-t-0 md:border-l">
        <div className="flex items-center justify-between gap-2 py-2 pr-2 pl-5">
          <h2 className="text-base font-semibold">{title}</h2>
          <IconButton label={t.close} onClick={onClose}><X size={20} /></IconButton>
        </div>
        <div className="overflow-y-auto overscroll-contain px-5 pb-6">{children}</div>
      </div>
    </div>
  );
}

/** Short status line over the picture. */
export function Note({ children, action }: { children: ReactNode; action?: ReactNode }) {
  return (
    <div role="status" className="pointer-events-auto flex max-w-[min(92vw,26rem)] items-center gap-3 rounded-lg bg-zinc-900/95 px-3.5 py-2 text-[13px] text-zinc-100">
      <span className="min-w-0">{children}</span>
      {action}
    </div>
  );
}
export const Spinner = ({ className }: { className?: string }) => <span aria-hidden className={cx('inline-block h-4 w-4 shrink-0 animate-spin rounded-full border-2 border-zinc-600 border-t-amber-400', className)} />;
