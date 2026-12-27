import type { AiLayer } from './engine/erase';
import type { Edits, Recipe } from './engine/params';

export type Lang = 'uk' | 'en';

export interface Shot {
  id: string;
  name: string;
  createdAt: number;
  updatedAt: number;
  w: number;
  h: number;
  source: 'camera' | 'import';
  edits: Edits;
  thumb?: Blob;
  /** The thumbnail is older than the edits */
  stale?: boolean;
  exif?: string;
}
export interface ShotFiles {
  /** What the editor opens */
  original: Blob;
  /** The untouched HEIC when this browser cannot read it and `original` had to be converted */
  heic?: Blob;
  ai?: Record<string, AiLayer>;
}
export interface UserPreset {
  id: string;
  name: string;
  recipe: Recipe;
}
