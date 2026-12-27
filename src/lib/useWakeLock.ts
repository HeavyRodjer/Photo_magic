import { useEffect } from 'react';

/** Keep the screen awake while `active` (Screen Wake Lock API); silently ignored if unsupported. */
export function useWakeLock(active: boolean) {
  useEffect(() => {
    if (!active || typeof navigator === 'undefined' || !('wakeLock' in navigator)) return;
    let sentinel: WakeLockSentinel | null = null;
    let disposed = false;

    const acquire = () => {
      if (disposed || document.visibilityState !== 'visible' || (sentinel && !sentinel.released)) return;
      navigator.wakeLock
        .request('screen')
        .then((s) => {
          if (disposed) void s.release().catch(() => {});
          else sentinel = s;
        })
        .catch(() => {
          /* denied (battery saver, not visible…) — not critical */
        });
    };
    // The browser drops the lock when the tab is hidden; take it again when we come back.
    const onVisibility = () => {
      if (document.visibilityState === 'visible') acquire();
    };

    acquire();
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      disposed = true;
      document.removeEventListener('visibilitychange', onVisibility);
      if (sentinel && !sentinel.released) void sentinel.release().catch(() => {});
      sentinel = null;
    };
  }, [active]);
}
