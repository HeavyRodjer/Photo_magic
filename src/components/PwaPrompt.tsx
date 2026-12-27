import { useEffect, useState, useSyncExternalStore, type ReactNode } from 'react';
import { Download, RefreshCw, Share, X } from 'lucide-react';
import { registerSW } from 'virtual:pwa-register';
import { defineStrings, useStrings } from '../lib/i18n';
import { onlyInMemory } from '../lib/storage';
import { Button } from './ui';

// Two small notices above the library buttons (in the layout, so they never cover a control):
//  • "Install app" — Chrome/Edge/Android `beforeinstallprompt`, or a hint for iOS Safari (no install API there);
//  • "New version available": only while the page is in use. A page nobody has touched yet (just started, or just
//    back from the editor) reloads into the new version by itself; the next start always runs it.

const S = defineStrings({
  uk: {
    installTitle: 'Встановити OpticLab',
    installText: 'Працює офлайн і відкривається на весь екран, як звичайний застосунок.',
    install: 'Встановити',
    iosText: 'Натисніть «Поділитися», потім «На екран „Додому“».',
    updateText: 'Доступна нова версія.',
    update: 'Оновити',
    close: 'Закрити',
  },
  en: {
    installTitle: 'Install OpticLab',
    installText: 'Works offline and opens full screen, like a regular app.',
    install: 'Install',
    iosText: 'Tap “Share”, then “Add to Home Screen”.',
    updateText: 'A new version is available.',
    update: 'Update',
    close: 'Close',
  },
});

interface InstallEvent extends Event {
  prompt(): Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

const DISMISS_KEY = 'opticlab.installDismissed';

type PwaState = { install: InstallEvent | null; needRefresh: boolean };
let state: PwaState = { install: null, needRefresh: false };
const listeners = new Set<() => void>();
const set = (patch: Partial<PwaState>) => {
  state = { ...state, ...patch };
  listeners.forEach((l) => l());
};
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};
const getState = () => state;

/** The user has done something on this screen: a reload could take away an import, a shot or a selection. */
let touched = false;
const applyUpdate = () => {
  if (state.needRefresh && !touched && !window.location.hash.startsWith('#/edit') && !onlyInMemory()) window.location.reload();
};

/** Called once from main.tsx: catches the install event early and registers the service worker. */
export function initPwa() {
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    set({ install: e as InstallEvent });
  });
  window.addEventListener('appinstalled', () => set({ install: null }));
  if ('serviceWorker' in navigator && import.meta.env.PROD) {
    for (const e of ['pointerdown', 'keydown', 'drop']) window.addEventListener(e, () => (touched = true), true);
    window.addEventListener('hashchange', () => {
      touched = false;
      setTimeout(applyUpdate, 1500); // the editor saves its last change first
    });
    let first = !navigator.serviceWorker.controller; // the very first visit is not an update
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (first) return void (first = false);
      set({ needRefresh: true });
      applyUpdate();
    });
    registerSW({
      immediate: true,
      onNeedReload: () => {}, // handled above
      // A page on a phone can stay open for days: look for a new version each time the user comes back.
      onRegisteredSW: (_, r) => document.addEventListener('visibilitychange', () => document.visibilityState === 'visible' && void r?.update().catch(() => null)),
    });
  }
}

const isStandalone = () =>
  window.matchMedia('(display-mode: standalone)').matches || (navigator as { standalone?: boolean }).standalone === true;
const isIosSafari = () => {
  const ua = navigator.userAgent;
  const iPadOs = /Macintosh/.test(ua) && navigator.maxTouchPoints > 1; // iPadOS 13+ reports a Mac UA
  return (/iphone|ipad|ipod/i.test(ua) || iPadOs) && !/crios|fxios|edgios/i.test(ua);
};

function readDismissed() {
  try {
    return localStorage.getItem(DISMISS_KEY) === '1';
  } catch {
    return false;
  }
}

export function PwaPrompt() {
  const t = useStrings(S);
  const { install, needRefresh } = useSyncExternalStore(subscribe, getState, getState);
  const [dismissed, setDismissed] = useState(readDismissed);
  const [ios, setIos] = useState(false);

  useEffect(() => setIos(isIosSafari() && !isStandalone()), []);

  const dismiss = () => {
    setDismissed(true);
    try {
      localStorage.setItem(DISMISS_KEY, '1');
    } catch {
      /* private mode: dismiss for this session only */
    }
  };

  const onInstall = async () => {
    if (!install) return;
    await install.prompt();
    await install.userChoice.catch(() => null);
    set({ install: null });
  };

  if (needRefresh) {
    return (
      <Toast onClose={() => set({ needRefresh: false })} closeLabel={t.close}>
        <RefreshCw className="h-5 w-5 shrink-0 text-amber-400 max-[359px]:hidden" aria-hidden />
        <p className="flex-1 text-sm text-zinc-200">{t.updateText}</p>
        <Button variant="primary" onClick={() => window.location.reload()}>
          {t.update}
        </Button>
      </Toast>
    );
  }

  if (dismissed || (!install && !ios)) return null;

  return (
    <Toast onClose={dismiss} closeLabel={t.close}>
      {install ? (
        <Download className="h-5 w-5 shrink-0 text-amber-400 max-[359px]:hidden" aria-hidden />
      ) : (
        <Share className="h-5 w-5 shrink-0 text-amber-400 max-[359px]:hidden" aria-hidden />
      )}
      <div className="min-w-0 flex-1">
        <p className="text-sm font-semibold text-white">{t.installTitle}</p>
        <p className="text-xs text-zinc-400">{install ? t.installText : t.iosText}</p>
      </div>
      {install && (
        <Button variant="primary" onClick={onInstall}>
          {t.install}
        </Button>
      )}
    </Toast>
  );
}

function Toast({ children, onClose, closeLabel }: { children: ReactNode; onClose: () => void; closeLabel: string }) {
  return (
    <div
      role="status"
      className="mx-3 flex shrink-0 items-center gap-3 rounded-xl border border-zinc-800 bg-zinc-900 p-3 pl-4 sm:mx-auto sm:w-full sm:max-w-md"
    >
      {children}
      <button
        type="button"
        onClick={onClose}
        aria-label={closeLabel}
        title={closeLabel}
        className="-mr-1 inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-zinc-400 hover:bg-white/10 hover:text-white"
      >
        <X className="h-5 w-5" aria-hidden />
      </button>
    </div>
  );
}
