import { useSyncExternalStore } from 'react';
// The settings sheet can be opened from every screen.
let open = false;
const listeners = new Set<() => void>();
const set = (v: boolean) => {
  open = v;
  listeners.forEach((l) => l());
};
/** A message for the next screen: the one that wrote it is already gone. */
let notice: string | null = null;
export const uiStore = {
  openSettings: () => set(true),
  closeSettings: () => set(false),
  leaveNotice: (m: string) => void (notice = m),
  takeNotice() {
    const m = notice;
    notice = null;
    return m;
  },
};
export const useSettingsOpen = () => useSyncExternalStore((l) => (listeners.add(l), () => void listeners.delete(l)), () => open);
