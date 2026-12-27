import { useSyncExternalStore } from 'react';
import type { AiConfig } from '../engine/ai';
import type { ExportFormat } from '../engine/session';
import type { Lang } from '../types';

export type Ratio = '4:3' | '3:2' | '16:9' | '1:1' | '9:16';
export type Grid = 'off' | 'thirds' | 'golden' | 'cross';

export interface Settings {
  uiLang: Lang;
  hist: boolean;
  zebra: 0 | 85 | 95 | 100;
  peaking: boolean;
  level: boolean;
  grid: Grid;
  ratio: Ratio;
  timer: 0 | 3 | 10;
  video: boolean;
  stab: boolean;
  look: string | null;
  lookAmount: number;
  /** After the shutter: streak removal + the chosen look are applied automatically (the original is always kept) */
  autoDeflare: boolean;
  cameraOk: boolean;
  /** 1: the camera starts without a look */
  rev?: number;
  format: ExportFormat;
  quality: number;
  ai: AiConfig;
}

const defaults = (): Settings => ({
  uiLang: /^(uk|ru)/i.test(navigator.language) ? 'uk' : 'en',
  hist: true, zebra: 0, peaking: false, level: false, grid: 'thirds', ratio: '4:3', timer: 0, video: false, stab: true,
  look: null, lookAmount: 80, autoDeflare: true, cameraOk: false, rev: 1,
  format: 'image/jpeg', quality: 0.97,
  ai: { provider: 'openai', key: '', keys: {}, model: '', url: '' },
});

const KEY = 'opticlab.settings.v1';
function read(): Settings {
  const d = defaults();
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? '{}') as Partial<Settings>;
    if (!v.rev && v.look === 'g7x-daylight' && v.lookAmount === 80) v.look = null; // the old default: its contrast and glow made every lamp bigger
    return { ...d, ...v, ai: { ...d.ai, ...v.ai } };
  } catch {
    return d;
  }
}

let state = read();
const listeners = new Set<() => void>();
export const settingsStore = {
  get: () => state,
  subscribe(fn: () => void) {
    listeners.add(fn);
    return () => void listeners.delete(fn);
  },
  set(patch: Partial<Settings>) {
    state = { ...state, ...patch };
    try {
      localStorage.setItem(KEY, JSON.stringify(state));
    } catch {
      /* storage blocked: settings live for this session only */
    }
    listeners.forEach((l) => l());
  },
};
// Another tab changed the settings: take them over, or a removed AI key would be written back from here
window.addEventListener('storage', (e) => {
  if (e.key !== KEY) return;
  state = read();
  listeners.forEach((l) => l());
});
export function useSettings() {
  return [useSyncExternalStore(settingsStore.subscribe, settingsStore.get), settingsStore.set] as const;
}
