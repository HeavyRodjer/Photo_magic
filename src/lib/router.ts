import { useSyncExternalStore } from 'react';

// Minimal hash router (works offline, from the PWA start_url and on any static host).
//   #/ -> camera    #/library -> library    #/edit/<id> -> editor
export type Route = { name: 'camera' } | { name: 'library' } | { name: 'edit'; id: string };

function parse(hash: string): Route {
  const p = hash.replace(/^#/, '');
  const m = /^\/edit\/([\w-]+)$/.exec(p);
  if (m) return { name: 'edit', id: m[1] };
  return { name: p === '/library' ? 'library' : 'camera' };
}
const subscribe = (fn: () => void) => {
  window.addEventListener('hashchange', fn);
  return () => window.removeEventListener('hashchange', fn);
};
export const useRoute = (): Route => parse(useSyncExternalStore(subscribe, () => window.location.hash));
export const navigate = (path: '/' | '/library' | `/edit/${string}`) => void (window.location.hash = path);
