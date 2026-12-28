import { useSyncExternalStore } from 'react';
import { createStore, del, entries, get, keys, set, update, type UseStore } from 'idb-keyval';
import { defaultEdits, SEARCH, unclean, withoutSmear, type Edits, type Recipe } from '../engine/params';
import { settingsStore } from './settings';
import { readExif } from '../engine/exif';
import { PhotoSession, readable, sniff } from '../engine/session';
import type { Shot, ShotFiles, UserPreset } from '../types';

// Photos live in IndexedDB: light records (list, thumbnails, edits) apart from heavy files, so the library
// opens instantly even with hundreds of originals.

type Name = 'shots' | 'files' | 'presets';
const stores: Partial<Record<Name, UseStore>> = {};
/** Runs a database call; phones sometimes drop the connection, so a failed call gets one more try on a new one. */
async function db<T>(n: Name, f: (s: UseStore) => Promise<T>): Promise<T> {
  try {
    return await f((stores[n] ??= createStore(`opticlab-${n}`, 'v')));
  } catch {
    return f((stores[n] = createStore(`opticlab-${n}`, 'v')));
  }
}
/** What the device refused to store (no space, private mode): lives until the tab is closed, and the user is told so. */
const memory = new Map<`${Name}:${string}`, unknown>();
/** Tells other open tabs which record changed, so they never write an old copy over it. */
const bus = typeof BroadcastChannel === 'undefined' ? null : new BroadcastChannel('opticlab');

// Safari's private mode refuses Blobs in IndexedDB but takes raw bytes, so a Blob is stored as { bytes, type } there.
interface Packed { bytes: ArrayBuffer; type: string }
async function pack(v: unknown): Promise<unknown> {
  if (v instanceof Blob) return { bytes: await v.arrayBuffer(), type: v.type } satisfies Packed;
  if (v && Object.getPrototypeOf(v) === Object.prototype) return Object.fromEntries(await Promise.all(Object.entries(v).map(async ([k, x]) => [k, await pack(x)] as const)));
  return v;
}
function unpack<T extends object>(v: T): T {
  return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, (x as Packed | undefined)?.bytes instanceof ArrayBuffer ? new Blob([(x as Packed).bytes], { type: (x as Packed).type }) : x])) as T;
}
async function put(n: Name, k: string, v: unknown): Promise<boolean> {
  try {
    await db(n, (s) => set(k, v, s)).catch(async () => db(n, async (s) => set(k, await pack(v), s)));
    memory.delete(`${n}:${k}`);
    bus?.postMessage({ n, k });
    return true;
  } catch {
    memory.set(`${n}:${k}`, v);
    return false;
  }
}
/** A record without its file would be a ghost after a reload, so it waits until the file is stored. */
async function putShot(s: Shot) {
  if (memory.has(`files:${s.id}`)) memory.set(`shots:${s.id}`, s);
  else await put('shots', s.id, s);
}
/** Space may have been freed since: try again what did not fit. */
async function retryUnsaved() {
  if (!memory.size) return;
  for (const n of ['files', 'shots', 'presets'] as const)
    for (const [key, v] of [...memory]) {
      const k = key.slice(n.length + 1);
      if (key.startsWith(`${n}:`) && !(n === 'shots' && memory.has(`files:${k}`))) await put(n, k, v);
    }
  emit();
}
document.addEventListener('visibilitychange', () => document.visibilityState === 'visible' && void retryUnsaved());

let shots: Shot[] = [];
let presets: UserPreset[] = [];
let ready = false;
/** Photos that did not fit on the device and will be gone with the tab. */
let unsaved = 0;
/** Some records could not be read; nothing was deleted. */
let unreadable = false;
let snap = { shots, presets, ready, unsaved, unreadable };
const listeners = new Set<() => void>();
const emit = () => {
  unsaved = new Set([...memory.keys()].filter((k) => !k.startsWith('presets:')).map((k) => k.slice(k.indexOf(':')))).size;
  snap = { shots, presets, ready, unsaved, unreadable };
  listeners.forEach((l) => l());
};

/** One damaged record must not hide all the others. */
async function readAll<T extends object>(n: Name): Promise<T[]> {
  try {
    return (await db(n, (s) => entries<string, T>(s))).map(([, v]) => v);
  } catch {
    unreadable = true;
    const ids = await db(n, (s) => keys<string>(s)).catch(() => []);
    return (await Promise.all(ids.map((k) => db(n, (s) => get<T>(k, s)).catch(() => undefined)))).filter((v) => !!v);
  }
}
/** Records of older versions, or damaged ones, get what they lack. */
function shotFrom(v: Shot): Shot {
  const d = defaultEdits(), e: Partial<Edits> = v.edits ?? {};
  return { ...unpack(v), edits: { ...d, ...e, flare: { ...d.flare, ...e.flare }, look: { ...d.look, ...e.look }, grade: { ...d.grade, ...e.grade } } };
}
const byDate = (list: Shot[]) => list.sort((a, b) => b.createdAt - a.createdAt);

export async function initStorage() {
  shots = byDate((await readAll<Shot>('shots')).filter((v) => v?.id).map(shotFrom));
  presets = (await readAll<UserPreset>('presets')).filter((v) => v?.id);
  await restorePending();
  ready = true;
  emit();
  for (const s of shots) if (!s.thumb) queueThumb(s.id); // the app was closed before these were drawn
  for (const s of shots.filter((s) => (s.stale || unclean(s.edits)) && !waiting.has(s.id)).slice(0, 12).reverse()) toClean.add(s.id); // or before these were cleaned
  if (!working && toClean.size) void work();
}
bus?.addEventListener('message', async ({ data: { n, k } }: MessageEvent<{ n: Name; k: string }>) => {
  if (!ready || n === 'files' || memory.has(`${n}:${k}`)) return;
  if (n === 'shots') {
    const v = await db(n, (s) => get<Shot>(k, s)).catch(() => getShot(k));
    const old = getShot(k), s = v && shotFrom(v);
    if (s && old && JSON.stringify(s.edits) === JSON.stringify(old.edits)) s.edits = old.edits; // same edits: an open editor has nothing to do
    shots = byDate([...shots.filter((x) => x.id !== k), ...(s ? [s] : [])]);
  } else {
    const v = await db(n, (s) => get<UserPreset>(k, s)).catch(() => undefined);
    presets = v ? [...presets.filter((p) => p.id !== k), v] : presets.filter((p) => p.id !== k);
  }
  emit();
});
export const useLibrary = () => useSyncExternalStore((l) => (listeners.add(l), () => void listeners.delete(l)), () => snap);

export const isUnsaved = (id: string) => memory.has(`files:${id}`) || memory.has(`shots:${id}`);
export const getShot = (id: string) => shots.find((s) => s.id === id);
export async function getFiles(id: string): Promise<ShotFiles | undefined> {
  const kept = memory.get(`files:${id}`) as ShotFiles | undefined;
  if (kept) return kept;
  const f = await db('files', (s) => get<ShotFiles>(id, s));
  return f && unpack(f);
}

const uid = () => (crypto.randomUUID ? crypto.randomUUID() : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`);

export async function addShot(o: { blob: Blob; heic?: Blob; name: string; source: Shot['source']; edits?: Edits; /** What the viewfinder showed: the real one is drawn when the camera is closed */ thumb?: Blob; w: number; h: number; exif?: string; createdAt?: number }): Promise<Shot> {
  const now = Date.now();
  const s: Shot = { id: uid(), name: o.name, createdAt: o.createdAt ?? now, updatedAt: now, w: o.w, h: o.h, source: o.source, edits: o.edits ?? defaultEdits(), exif: o.exif, ...(o.thumb && { thumb: o.thumb, stale: true }) };
  await put('files', s.id, { original: o.blob, ...(o.heic && { heic: o.heic }) } satisfies ShotFiles);
  await putShot(s);
  shots = [s, ...shots];
  lastShot = now;
  emit();
  void navigator.storage?.persist?.().catch(() => false); // ask the browser not to evict the photos
  if (!s.thumb) queueThumb(s.id);
  else {
    toClean.add(s.id);
    if (!working) void work();
  }
  return s;
}

export async function updateShot(id: string, patch: Partial<Pick<Shot, 'edits' | 'thumb' | 'stale'>>) {
  const s = getShot(id);
  if (!s) return;
  const n: Shot = { ...s, ...(patch.edits && { stale: true }), ...patch, updatedAt: Date.now() };
  shots = shots.map((x) => (x.id === id ? n : x));
  emit();
  await putShot(n);
  if (isUnsaved(id)) emit();
}
/** Edits made in the last moment before the page goes away: a database write would be cut short, localStorage is instant. */
const PENDING = 'opticlab.pending.v1';
export function saveBeforeExit(id: string, edits: Edits) {
  try {
    localStorage.setItem(PENDING, JSON.stringify({ id, edits }));
  } catch {
    /* storage blocked: the normal write below is the only chance */
  }
  void updateShot(id, { edits }).then(() => localStorage.removeItem(PENDING)).catch(() => null);
}
async function restorePending() {
  try {
    const p = JSON.parse(localStorage.getItem(PENDING) ?? 'null') as { id: string; edits: Edits } | null;
    if (p && getShot(p.id)) {
      await updateShot(p.id, { edits: p.edits });
      queueThumb(p.id);
    }
    localStorage.removeItem(PENDING);
  } catch {
    /* nothing to restore */
  }
}

/** Adds AI answers to a photo, or (with `keep`) drops the ones no edit uses any more: each takes about 5 MB. */
export async function saveAiLayers(id: string, add: NonNullable<ShotFiles['ai']>, keep?: string[]) {
  const f = await getFiles(id);
  if (!f) return;
  const merge = (v: ShotFiles): ShotFiles => ({ ...v, ai: Object.fromEntries(Object.entries({ ...v.ai, ...add }).filter(([k]) => !keep || keep.includes(k))) });
  try {
    if (memory.has(`files:${id}`)) throw new Error('not on disk');
    await db('files', (s) => update<ShotFiles>(id, (v) => merge(v ?? f), s)); // atomic: another tab may be adding too
  } catch {
    memory.set(`files:${id}`, merge(f));
    emit();
  }
}

export async function removeShots(ids: string[]) {
  shots = shots.filter((s) => !ids.includes(s.id));
  for (const id of ids) {
    memory.delete(`shots:${id}`);
    memory.delete(`files:${id}`);
  }
  emit();
  for (const id of ids) {
    await db('shots', (s) => del(id, s)).catch(() => null);
    await db('files', (s) => del(id, s)).catch(() => null);
    bus?.postMessage({ n: 'shots', k: id });
  }
  await retryUnsaved();
}

/** Imports gallery files (HEIC / JPEG / PNG / WebP). Returns what could not be read. */
export async function importFiles(files: File[]): Promise<{ added: Shot[]; failed: string[] }> {
  busy++;
  const added: Shot[] = [], failed: string[] = [];
  for (const f of files) {
    try {
      const exif = await readExif(f).catch(() => undefined);
      const src = await sniff(f), blob = await readable(src);
      const b = await createImageBitmap(blob);
      const { width: w, height: h } = b, edits = defaultEdits();
      edits.flare.on = settingsStore.get().autoDeflare;
      b.close();
      added.push(await addShot({ blob, heic: blob === src ? undefined : src, name: f.name.replace(/\.\w+$/, ''), source: 'import', edits, w, h, exif, createdAt: Date.now() }));
    } catch {
      failed.push(f.name);
    }
  }
  busy--;
  return { added, failed };
}

// Thumbnails are rendered one at a time in the background with the full pipeline (people mask included). A fresh shot is
// cleaned here as well, so it is ready without being opened.
const waiting = new Set<string>(), toClean = new Set<string>();
const cleaning = new Map<string, Promise<void>>();
/** The background cleaning of this photo, if it runs right now */
export const cleaningOf = (id: string) => cleaning.get(id);
let lastShot = 0, working = false;
/** The camera is on the screen: no photo is cleaned meanwhile, or the viewfinder of a phone stands still for seconds */
const shooting = () => !/^#\/(library|edit\/)/.test(window.location.hash);
/** The next shot, the first thumbnails and an open editor go first */
const calm = () => !shooting() && !waiting.size && Date.now() - lastShot > 1500 && !window.location.hash.startsWith('#/edit/');
export function queueThumb(id: string) {
  waiting.add(id);
  if (!working) void work();
}
async function work() {
  working = true;
  while (waiting.size || toClean.size) {
    const id: string = waiting.values().next().value ?? [...toClean].at(-1)!;
    if (waiting.has(id) || calm()) await develop(id);
    else await new Promise((r) => setTimeout(r, 500));
  }
  working = false;
}
async function develop(id: string) {
  const draw = waiting.delete(id);
  toClean.delete(id);
  let ses: PhotoSession | null = null, done = () => {}, stopped = false;
  const stop = () => {
    if (!shooting()) return;
    stopped = true;
    ses?.stop();
  };
  window.addEventListener('hashchange', stop);
  try {
    let s = getShot(id);
    if (!s || (!draw && !s.stale && !unclean(s.edits))) return;
    const f = await getFiles(id);
    if (!f) throw new Error('missing');
    ses = await PhotoSession.open(f.original, f.ai);
    if (draw || !unclean(s.edits)) {
      const thumb = await ses.thumbnail(s.edits);
      await updateShot(id, { thumb, stale: getShot(id)?.edits !== s.edits });
      noThumb.delete(id);
      if (!(s = getShot(id)) || !unclean(s.edits)) return;
      if (!calm()) return void toClean.add(id);
    }
    cleaning.set(id, new Promise((r) => (done = r)));
    emit();
    const was = s.edits, found = await ses.streaks(was).catch(() => was.erase.filter((o) => o.kind === 'smear'));
    if (stopped) return void toClean.add(id); // later, from the start
    const tuned = ses.finish(was, s.source === 'camera');
    if (getShot(id)?.edits !== was) return; // the user was faster
    const edits: Edits = { ...was, flare: { ...was.flare, wide: true, rev: SEARCH, tuned: tuned ?? was.flare.tuned }, erase: [...withoutSmear(was.erase), ...found], grade: { ...was.grade, ...tuned } };
    const thumb = await ses.thumbnail(edits);
    if (getShot(id)?.edits === was) await updateShot(id, { edits, thumb, stale: false });
  } catch {
    if (draw) noThumb.add(id); // no thumbnail is better than a crash
  } finally {
    window.removeEventListener('hashchange', stop);
    cleaning.delete(id);
    done();
    emit();
    ses?.dispose();
  }
}
const noThumb = new Set<string>();
export const thumbFailed = (id: string) => noThumb.has(id);

export async function addPreset(name: string, recipe: Recipe) {
  const p = { id: uid(), name, recipe };
  presets = [...presets, p];
  emit();
  await put('presets', p.id, p);
}
export async function removePreset(id: string) {
  presets = presets.filter((p) => p.id !== id);
  emit();
  memory.delete(`presets:${id}`);
  await db('presets', (s) => del(id, s)).catch(() => null);
  bus?.postMessage({ n: 'presets', k: id });
}

/** Copied settings ("Copy" in the editor -> "Paste" on other photos). */
let clip: Recipe | null = null;
/** Imports that are still running */
let busy = 0;
/** Something lives only in this tab and would be gone after a reload. */
export const onlyInMemory = () => memory.size > 0 || !!clip || busy > 0;
export const clipboard = { get: () => clip, set: (r: Recipe) => (clip = r) };
