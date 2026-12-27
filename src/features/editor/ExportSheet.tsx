import { useEffect, useState } from 'react';
import { Download, FileImage, Share } from 'lucide-react';
import { Button, Ruler, Segmented, Sheet } from '../../components/ui';
import type { Edits } from '../../engine/params';
import type { ExportFormat, ExportResult, PhotoSession } from '../../engine/session';
import { useSettings } from '../../lib/settings';
import { useT } from '../../strings';
import type { Shot } from '../../types';

const EXT: Record<string, string> = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/heic': 'heic', 'image/heif': 'heic' };
const mb = (n: number) => `${(n / 1048576).toFixed(n > 10485760 ? 0 : 1)} MB`;

export function saveBlob(blob: Blob, name: string) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 60_000);
}

/** Renders as soon as it opens: iOS allows the share sheet only right after a tap, so the file must be ready by then. */
export function ExportSheet({ open, onClose, session, edits, shot, original }: { open: boolean; onClose: () => void; session: PhotoSession; edits: Edits; shot: Shot; original: Blob }) {
  const t = useT();
  const [s, set] = useSettings();
  const [res, setRes] = useState<ExportResult | null>(null);
  const [prog, setProg] = useState(0);
  const [err, setErr] = useState<string | null>(null);
  const [q, setQ] = useState(s.quality);

  useEffect(() => {
    if (!open) return;
    const ctl = new AbortController(), { signal } = ctl; // a new format stops the render that is still running
    setRes(null);
    setErr(null);
    setProg(0);
    session.export(edits, { type: s.format, quality: s.quality, exif: shot.exif, takenAt: shot.createdAt, signal, onProgress: (p) => !signal.aborted && setProg(p) }).then(
      (r) => !signal.aborted && setRes(r),
      (e: unknown) => !signal.aborted && setErr(e instanceof Error ? e.message : String(e)),
    );
    return () => ctl.abort();
  }, [open, session, edits, s.format, s.quality, shot.exif, shot.createdAt]);

  const file = res && new File([res.blob], `${shot.name}_opticlab.${EXT[res.type]}`, { type: res.type });
  const canShare = !!file && !!navigator.canShare?.({ files: [file] });
  return (
    <Sheet open={open} onClose={onClose} title={t.export}>
      <div className="flex flex-col gap-5 pt-1">
        <div>
          <p className="mb-1.5 text-[13px] text-zinc-300">{t.format}</p>
          <Segmented<ExportFormat> label={t.format} value={s.format} options={[{ value: 'image/jpeg', label: 'JPEG' }, { value: 'image/png', label: 'PNG' }, { value: 'image/webp', label: 'WebP' }]} onChange={(format) => set({ format })} />
        </div>
        {s.format !== 'image/png' && <Ruler label={t.quality} value={Math.round(q * 100)} min={80} max={100} neutral={80} onChange={(v) => setQ(v / 100)} onCommit={(v) => set({ quality: v / 100 })} format={(v) => `${v}%`} />}
        <div aria-live="polite" className="min-h-16 rounded-lg bg-zinc-900 px-4 py-3">
          {err ? <p className="text-sm text-red-300">{t.exportFail}: {err}</p> : res ? (
            <>
              <p className="tele text-[15px]" data-testid="export-info">{res.w}×{res.h} · {EXT[res.type].toUpperCase()} · {mb(res.blob.size)}</p>
              <p className="mt-1 text-xs text-zinc-400">
                {res.type !== s.format ? (res.type === 'image/jpeg' ? t.forcedJpeg : t.webpNo) : res.type === 'image/jpeg' ? (res.exifKept ? t.exifKept : t.exifNew) : t.exifNo}
              </p>
              {res.unlocked && <p role="alert" className="mt-1 text-xs text-red-300">{t.lockFail}</p>}
            </>
          ) : (
            <>
              <p className="text-sm text-zinc-300">{t.rendering}</p>
              <div className="mt-2.5 h-1 overflow-hidden rounded-full bg-zinc-800"><div className="h-full bg-amber-400 transition-[width]" style={{ width: `${Math.max(4, prog * 100)}%` }} /></div>
            </>
          )}
        </div>
        <div className="flex flex-col gap-2">
          {canShare && <Button variant="primary" onClick={() => void navigator.share({ files: [file] }).catch(() => null)}><Share size={18} aria-hidden />{t.share}</Button>}
          <Button variant={canShare ? 'secondary' : 'primary'} disabled={!file} onClick={() => file && saveBlob(file, file.name)}><Download size={18} aria-hidden />{t.download}</Button>
          <Button variant="ghost" onClick={() => saveBlob(original, `${shot.name}.${EXT[original.type] ?? 'jpg'}`)}><FileImage size={18} aria-hidden />{t.downloadOrig} · {mb(original.size)}</Button>
        </div>
      </div>
    </Sheet>
  );
}
