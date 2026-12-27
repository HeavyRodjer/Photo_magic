import { useSyncExternalStore } from 'react';
import { settingsStore } from './settings';
import type { Lang } from '../types';

// Tiny i18n: every module keeps its own `{ uk: {...}, en: {...} }` strings next to its code and reads
// them with `useStrings(STRINGS)`. `defineStrings` makes the compiler check that EN has every UK key.

export type { Lang };

export function defineStrings<T extends Record<string, unknown>>(s: { uk: T; en: { [K in keyof T]: T[K] } }) {
  return s;
}

const getLang = () => settingsStore.get().uiLang;

/** Current interface language (re-renders on change; works in any React root, incl. PiP). */
export function useLang(): Lang {
  return useSyncExternalStore(settingsStore.subscribe, getLang, getLang);
}

export function useStrings<T>(strings: { uk: T; en: T }): T {
  return strings[useLang()];
}

/** For non-React code (storage, io): the language right now. */
export const currentLang = getLang;

/** Locale for Intl / toLocaleString. */
export const intlLocale = (lang: Lang) => (lang === 'uk' ? 'uk-UA' : 'en-US');
