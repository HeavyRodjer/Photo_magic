import { useEffect, useState } from 'react';
import { Camera, Check, CheckCheck, ClipboardPaste, FolderOpen, Settings, Trash2 } from 'lucide-react';
import { Button, IconButton, Note, Sheet, Spinner, cx } from '../../components/ui';
import { PwaPrompt } from '../../components/PwaPrompt';
import { applyRecipe } from '../../engine/params';
import { navigate } from '../../lib/router';
import { clipboard, getShot, queueThumb, removeShots, updateShot, useLibrary } from '../../lib/storage';
import { uiStore } from '../../lib/ui';
import { useT } from '../../strings';
import { Thumb } from './Thumb';
import { useImport } from './useImport';

export function LibraryView() {
  const t = useT();
  const { shots, ready, unsaved, unreadable } = useLibrary();
  const [sel, setSel] = useState<string[] | null>(null);
  const [ask, setAsk] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const imp = useImport(setNote);
  useEffect(() => {
    const m = uiStore.takeNotice();
    if (m) setNote(m);
  }, []);
  useEffect(() => {
    if (!note) return;
    const x = setTimeout(() => setNote(null), 3500);
    return () => clearTimeout(x);
  }, [note]);
  const paste = async () => {
    const r = clipboard.get();
    if (!r || !sel) return;
    for (const id of sel) {
      const s = getShot(id);
      if (!s) continue;
      await updateShot(id, { edits: applyRecipe(s.edits, r), thumb: undefined });
      queueThumb(id);
    }
    setNote(t.pasted);
    setSel(null);
  };

  return (
    <main className="flex h-dvh flex-col bg-black pt-[env(safe-area-inset-top)] pr-[env(safe-area-inset-right)] pl-[env(safe-area-inset-left)]" onDragOver={(e) => e.preventDefault()} onDrop={(e) => { e.preventDefault(); void imp.run([...e.dataTransfer.files]); }}>
      <header className="flex shrink-0 items-center gap-1 py-1.5 pr-2 pl-4">
        <h1 className="flex-1 text-lg font-semibold">{sel ? `${t.select}: ${sel.length}` : t.library}</h1>
        {shots.length > 0 && <IconButton label={sel ? t.done : t.select} active={!!sel} onClick={() => setSel(sel ? null : [])}><CheckCheck size={20} /></IconButton>}
        <IconButton label={t.settings} onClick={() => uiStore.openSettings()}><Settings size={20} /></IconButton>
      </header>
      {unsaved > 0 && <p role="alert" className="mx-3 mb-2 shrink-0 rounded-lg bg-red-500/15 px-3 py-2 text-[13px] text-red-200">{t.unsaved} {unsaved}</p>}
      {unreadable && <div role="alert" className="mx-3 mb-2 flex shrink-0 items-center gap-3 rounded-lg bg-red-500/15 px-3 py-1 text-[13px] text-red-200"><p className="flex-1">{t.unreadable}</p><Button variant="ghost" onClick={() => window.location.reload()}>{t.reload}</Button></div>}
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
        {!ready ? <div className="flex h-full items-center justify-center"><Spinner className="h-7 w-7" /></div> : shots.length === 0 ? (
          <div className="flex h-full flex-col items-center justify-center gap-3 px-8 text-center">
            <h2 className="text-xl font-semibold text-balance">{t.empty}</h2>
            <p className="max-w-72 text-sm text-zinc-300">{t.emptyText}</p>
            <Button variant="ghost" onClick={imp.demo}>{t.demo}</Button>
          </div>
        ) : (
          <ul className="grid grid-cols-3 gap-0.5 sm:grid-cols-4 lg:grid-cols-6 xl:grid-cols-8">
            {shots.map((s) => {
              const on = sel?.includes(s.id);
              return (
                <li key={s.id} className="relative aspect-square">
                  <button type="button" aria-pressed={sel ? on : undefined} aria-label={s.name} className="h-full w-full overflow-hidden bg-zinc-950 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-amber-400"
                    onClick={() => (sel ? setSel(on ? sel.filter((x) => x !== s.id) : [...sel, s.id]) : navigate(`/edit/${s.id}`))}>
                    <Thumb shot={s} />
                  </button>
                  {sel && <span className={cx('pointer-events-none absolute top-1.5 right-1.5 flex h-6 w-6 items-center justify-center rounded-full border', on ? 'border-amber-400 bg-amber-400 text-black' : 'border-white/70 bg-black/40')}>{on && <Check size={15} strokeWidth={3} />}</span>}
                </li>
              );
            })}
          </ul>
        )}
      </div>
      {(note || imp.busy) && <div className="pointer-events-none fixed inset-x-0 bottom-28 z-10 flex justify-center"><Note>{imp.busy ? <span className="flex items-center gap-2"><Spinner />{t.processing}</span> : note}</Note></div>}
      {!sel && <PwaPrompt />}
      <footer className="flex shrink-0 justify-center gap-2 px-4 pt-3 pb-[max(1rem,env(safe-area-inset-bottom))]">
        {sel ? (
          <>
            <Button className="flex-1 sm:flex-none" disabled={!sel.length || !clipboard.get()} onClick={() => void paste()}><ClipboardPaste size={18} aria-hidden />{t.paste}</Button>
            <Button variant="danger" disabled={!sel.length} onClick={() => setAsk(true)} aria-label={t.delete}><Trash2 size={18} aria-hidden /></Button>
          </>
        ) : (
          <>
            <Button variant="primary" className="flex-1 sm:max-w-52" onClick={() => navigate('/')}><Camera size={18} aria-hidden />{t.camera}</Button>
            <Button className="flex-1 sm:max-w-52" onClick={imp.pick}><FolderOpen size={18} aria-hidden />{t.import}</Button>
          </>
        )}
      </footer>
      <Sheet open={ask} onClose={() => setAsk(false)} title={t.confirmDelete}>
        <div className="flex gap-2 pt-2">
          <Button className="flex-1" onClick={() => setAsk(false)}>{t.cancel}</Button>
          <Button variant="danger" className="flex-1" onClick={() => { void removeShots(sel ?? []); setAsk(false); setSel(null); }}>{t.delete} ({sel?.length ?? 0})</Button>
        </div>
      </Sheet>
      {imp.input}
    </main>
  );
}
