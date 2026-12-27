import { useRef, useState } from 'react';
import { navigate } from '../../lib/router';
import { addShot, importFiles } from '../../lib/storage';
import { uiStore } from '../../lib/ui';
import { useT } from '../../strings';

export function useImport(notify: (m: string) => void) {
  const t = useT();
  const ref = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const run = async (files: File[]) => {
    if (!files.length) return;
    setBusy(true);
    const from = window.location.hash;
    const { added, failed } = await importFiles(files);
    setBusy(false);
    // The user may have opened another screen meanwhile: never pull them out of it
    const stayed = window.location.hash === from, to = !stayed || !added.length ? null : added.length === 1 && !failed.length ? (`/edit/${added[0].id}` as const) : '/library';
    if (failed.length) (stayed && (!to || from === '#/library') ? notify : uiStore.leaveNotice)(`${t.importFail}: ${failed.join(', ')}`);
    if (to) navigate(to);
  };
  const demo = async () => {
    setBusy(true);
    try {
      const { demoBlob } = await import('../../engine/demo');
      const s = await addShot({ blob: await demoBlob(), name: 'demo-night', source: 'import', w: 1600, h: 1200 });
      navigate(`/edit/${s.id}`);
    } finally {
      setBusy(false);
    }
  };
  const input = (
    <input ref={ref} type="file" accept="image/*,.heic,.heif" multiple hidden data-testid="file-input"
      onChange={(e) => {
        const files = [...(e.target.files ?? [])];
        e.target.value = '';
        void run(files);
      }} />
  );
  return { pick: () => ref.current?.click(), run, demo, busy, input };
}
