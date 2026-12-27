import { useMemo } from 'react';
import { cx } from '../../components/ui';
import { swatch, type LookDef } from '../../engine/look';
import { useT } from '../../strings';

/** Look chips. The four bars show how the look renders skin, sky, foliage and shadow. */
export function LookStrip({ value, looks, onPick, wrap }: { value: string | null; looks: LookDef[]; onPick: (id: string | null) => void; wrap?: boolean }) {
  const t = useT();
  const sw = useMemo(() => new Map(looks.map((l) => [l.id, swatch(l)])), [looks]);
  const chip = (id: string | null, name: string, colors: string[]) => (
    <button key={id ?? 'none'} type="button" aria-pressed={value === id} onClick={() => onPick(id)}
      className={cx('flex h-13 shrink-0 flex-col justify-between overflow-hidden rounded-md border text-left', value === id ? 'border-amber-400' : 'border-transparent bg-zinc-900')}>
      <span className="flex h-4 w-full">{colors.map((c, i) => <i key={i} className="flex-1" style={{ background: c }} />)}</span>
      <span className={cx('px-2.5 pb-1.5 text-[12px] whitespace-nowrap', value === id ? 'text-amber-400' : 'text-zinc-200')}>{name}</span>
    </button>
  );
  return (
    <div className={cx('gap-1.5', wrap ? 'flex flex-wrap' : 'no-bar flex shrink-0 overflow-x-auto px-3')} role="group" aria-label={t.look}>
      {chip(null, t.original, ['#dbab8c', '#5c8fcc', '#598040', '#332e33'])}
      {looks.map((l) => chip(l.id, l.name, sw.get(l.id)!))}
    </div>
  );
}
