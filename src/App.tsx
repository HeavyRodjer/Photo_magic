import { Component, useEffect, type ReactNode } from 'react';
import { Button } from './components/ui';
import { warmModels } from './engine/faceLock';
import { CameraView } from './features/camera/CameraView';
import { EditorView } from './features/editor/EditorView';
import { LibraryView } from './features/library/LibraryView';
import { SettingsSheet } from './features/settings/SettingsSheet';
import { useLang } from './lib/i18n';
import { useRoute } from './lib/router';
import { initStorage } from './lib/storage';
import { useT } from './strings';

void initStorage();

/** An unexpected error shows a way out instead of a blank page. */
class Guard extends Component<{ children: ReactNode }, { failed: boolean }> {
  override state = { failed: false };
  static getDerivedStateFromError = () => ({ failed: true });
  override render = () => (this.state.failed ? <Crash /> : this.props.children);
}
function Crash() {
  const t = useT();
  return (
    <main className="flex h-dvh flex-col items-center justify-center gap-4 bg-black px-8 text-center text-sm text-zinc-300">
      <p>{t.crash}</p>
      <Button onClick={() => { window.location.hash = '/library'; window.location.reload(); }}>{t.reload}</Button>
    </main>
  );
}

export default function App() {
  const route = useRoute();
  const lang = useLang();
  useEffect(() => {
    document.documentElement.lang = lang;
  }, [lang]);
  useEffect(() => {
    if (!import.meta.env.PROD) return;
    // Face Lock must also work the first time the user is offline: fetch its models once the app is idle.
    const id = setTimeout(() => void navigator.serviceWorker?.ready.then(warmModels).catch(() => null), 6000);
    return () => clearTimeout(id);
  }, []);
  return (
    <Guard>
      {route.name === 'camera' && <CameraView />}
      {route.name === 'library' && <LibraryView />}
      {route.name === 'edit' && <EditorView key={route.id} id={route.id} />}
      <SettingsSheet />
    </Guard>
  );
}
