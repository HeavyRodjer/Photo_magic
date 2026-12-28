// Edit parameters: plain JSON, so history (undo/redo), presets, copy/paste and storage are trivial.

import type { Far } from './smear';

/** Coordinates are normalised to the image: x / width, y / height. Radii and widths: fraction of the long side. */
export type EraseOp =
  | { kind: 'line'; a: [number, number]; b: [number, number]; w: number; /** found by the one-touch cleaning, goes away with it */ auto?: boolean; /** a rest of another streak, right behind or beside it */ thin?: boolean; /** over a bright wall, a ceiling or a day sky: only clipped light is left alone there */ lit?: boolean; /** its width at both ends, in shares of `w` */ fan?: [number, number]; /** the same streak as a plain line, for when the sky beside it is not even enough */ plain?: { a: [number, number]; b: [number, number]; w: number } }
  | { kind: 'ray'; a: [number, number]; b: [number, number]; w: number; auto: true; /** where it starts; without it the sun is outside the photo */ sun?: { at: [number, number]; r: number } }
  | { kind: 'brush'; pts: number[]; r: number }
  | { kind: 'haze'; /** the thin veil that the found streaks leave around themselves */ auto: true; /** only the noise, for a search in between */ quick?: boolean }
  | { kind: 'spot'; at: [number, number]; r: number; /** mirror copy of a lamp, found by the one-touch cleaning */ auto: true; /** proven by its place alone, any colour: brought down to the picture around it */ plain?: true }
  | { kind: 'smear'; /** directions the viewfinder has proven, radians: the shot loses the same light that was gone there */ th: number[]; /** how sure the rays of strong lamps are light of the lens, 0..1 */ star?: number; /** streaks of lamps outside the zoomed part */ far?: Far[]; auto: true }
  | { kind: 'ai'; id: string; /** what the one-touch cleaning redrew */ auto?: boolean };

export interface MaskOp {
  mode: 'add' | 'erase';
  pts: number[];
  r: number;
}

export interface FlareParams {
  on: boolean;
  /** 0..100 */
  ray: number;
  halo: number;
  /** null = automatic, otherwise degrees 0..180 */
  angle: number | null;
  /** Encoded brightness, percent */
  threshold: number;
  /** Broad smear streaks of this photo were already looked for */
  wide?: boolean;
  /** Which search it was, see SEARCH */
  rev?: number;
  /** Directions of the streaks the viewfinder took away */
  smear?: number[];
  star?: number;
  far?: Far[];
  /** Light the viewfinder held back because of lamps: before and after */
  held?: [Partial<Grade>, Partial<Grade>];
  /** Light and colour the one-touch cleaning set as well: they go away with it unless they were changed */
  tuned?: Partial<Grade>;
}

export const GRADE_KEYS = [
  'exposure', 'contrast', 'highlights', 'shadows', 'whites', 'blacks',
  'dehaze', 'clarity', 'denoise', 'sharp',
  'temp', 'tint', 'vibrance', 'saturation',
  'hold', // no slider: the glow around lamps held back, set by the viewfinder
] as const;
export type GradeKey = (typeof GRADE_KEYS)[number];
/** Every value is -100..100 (denoise / sharp: 0..100). Exposure: 100 = +3 EV. */
export type Grade = Record<GradeKey, number>;

export interface Edits {
  v: 1;
  flare: FlareParams;
  lock: boolean;
  erase: EraseOp[];
  mask: MaskOp[];
  grade: Grade;
  look: { id: string | null; amount: number };
}

export const ZERO_GRADE: Grade = Object.fromEntries(GRADE_KEYS.map((k) => [k, 0])) as Grade;
export const DEFAULT_FLARE: FlareParams = { on: false, ray: 85, halo: 0, angle: null, threshold: 88 };

export const defaultEdits = (): Edits => ({
  v: 1,
  flare: { ...DEFAULT_FLARE },
  lock: true,
  erase: [],
  mask: [],
  grade: { ...ZERO_GRADE },
  look: { id: null, amount: 80 },
});

/** The part of the edits that makes sense on another photo (no strokes: those are tied to the frame). */
export type Recipe = Pick<Edits, 'flare' | 'grade' | 'look'>;
export const recipeOf = (e: Edits): Recipe => structuredClone({ flare: { ...e.flare, wide: undefined, rev: undefined, smear: undefined, star: undefined, far: undefined, held: undefined }, grade: swap(e.grade, e.flare.held?.[1], e.flare.held?.[0]), look: e.look });
/** One set of values for another; what the user has moved since then stays */
export const swap = (g: Grade, from: Partial<Grade> = {}, to: Partial<Grade> = {}): Grade => {
  const n = { ...g };
  for (const k of GRADE_KEYS) if (from[k] !== undefined && n[k] === from[k]) n[k] = to[k] ?? 0;
  return n;
};
export const withoutAuto = (e: Edits) => e.erase.filter((o) => !('auto' in o));
/** The search looks at the photo without it and puts it back at the end */
export const withoutSmear = (l: EraseOp[]) => l.filter((o) => o.kind !== 'smear');
export const applyRecipe = (e: Edits, r: Recipe): Edits => {
  const n = { ...e, ...structuredClone(r), grade: { ...ZERO_GRADE, ...r.grade } }; // older presets lack the newer values
  n.flare = { ...n.flare, smear: e.flare.smear, star: e.flare.star, far: e.flare.far, held: e.flare.held }; // what the viewfinder saw belongs to the photo
  // Light and colour come from the recipe, also when it has none. The streaks of this photo stay found when the cleaning stays on, and come back when it goes off
  return n.flare.on ? { ...n, flare: { ...n.flare, wide: e.flare.on && e.flare.wide, rev: e.flare.rev, tuned: n.flare.tuned ?? {} } } : { ...n, erase: withoutAuto(e) };
};

/** Raised when the search has learned to find more: a photo it once found nothing in is searched again */
export const SEARCH = 6;
/** The cleaning is wanted but this photo was not searched yet: a fresh shot, or a pasted recipe */
export const unclean = (e: Edits) => e.flare.on && (!e.flare.wide || ((e.flare.rev ?? 1) < SEARCH && !e.erase.some((o) => 'auto' in o)));

export const isPristine = (e: Edits) =>
  !e.flare.on && !e.erase.length && !e.look.id && GRADE_KEYS.every((k) => e.grade[k] === 0);

/** Linear-light RGB gain of exposure + white balance (shared by the live preview and the editor). */
export function gradeGain(g: Pick<Grade, 'exposure' | 'temp' | 'tint'>): [number, number, number] {
  const ev = Math.pow(2, (g.exposure / 100) * 3);
  const t = g.temp / 100;
  const n = g.tint / 100;
  const r = Math.pow(2, t * 0.55 + n * 0.12);
  const gr = Math.pow(2, -n * 0.28);
  const b = Math.pow(2, -t * 0.75 + n * 0.12);
  const y = 0.2126 * r + 0.7152 * gr + 0.0722 * b; // keep luminance
  return [(ev * r) / y, (ev * gr) / y, (ev * b) / y];
}
