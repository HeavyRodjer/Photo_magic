// EXIF travels as a binary string "Exif\0\0<TIFF>". The original block is kept byte for byte (camera, lens, GPS, time zone,
// maker notes) and only what is no longer true is patched in place. Pixels are never touched, so a 48 MP file does not have
// to become a base64 string (that is what kills Safari tabs).

const binary = (b: Uint8Array) => {
  let s = '';
  for (let i = 0; i < b.length; i += 8192) s += String.fromCharCode(...b.subarray(i, i + 8192));
  return s;
};
const bytes = (s: string) => Uint8Array.from(s, (c) => c.charCodeAt(0) & 255);

const SIZE = [0, 1, 1, 2, 4, 8, 1, 1, 2, 4, 8, 4, 8, 4];
const EXIF_IFD = 0x8769, GPS_IFD = 0x8825, INTEROP_IFD = 0xa005;
interface Entry { tag: number; type: number; count: number; /** where the value is, from the TIFF start */ at: number; field: number }

/** Minimal TIFF reader: every entry of the main directories. Throws on a damaged structure. */
function tiff(exif: string) {
  const b = bytes(exif.slice(6)), v = new DataView(b.buffer), le = b[0] === 0x49;
  if ((!le && b[0] !== 0x4d) || v.getUint16(2, le) !== 42) throw new Error('TIFF');
  const u32 = (o: number) => v.getUint32(o, le);
  const read = (off: number) => {
    const n = v.getUint16(off, le), list: Entry[] = [];
    if (off + 6 + n * 12 > b.length) throw new Error('TIFF');
    for (let i = 0; i < n; i++) {
      const o = off + 2 + i * 12, type = v.getUint16(o + 2, le), count = u32(o + 4);
      list.push({ tag: v.getUint16(o, le), type, count, field: o + 8, at: (SIZE[type] ?? 1) * count > 4 ? u32(o + 8) : o + 8 });
    }
    return { list, next: off + 2 + n * 12 };
  };
  const main = read(u32(4)), sub = (tag: number, from: Entry[]) => {
    const e = from.find((x) => x.tag === tag);
    return e ? read(u32(e.field)).list : [];
  };
  const ex = sub(EXIF_IFD, main.list), gps = sub(GPS_IFD, main.list), io = sub(INTEROP_IFD, ex);
  const all = [...main.list, ...ex, ...gps, ...io];
  const num = (e?: Entry) => {
    if (!e) return NaN;
    if (e.type === 3) return v.getUint16(e.at, le);
    if (e.type === 4) return u32(e.at);
    if (e.type === 5) return u32(e.at) / u32(e.at + 4);
    return NaN;
  };
  return {
    b, v, le, main, ex, num,
    text: (e?: Entry) => (e ? binary(b.subarray(e.at, e.at + e.count)).replace(/\0[\s\S]*$/, '').trim() : ''),
    end: Math.max(main.next + 4, ...all.map((e) => Math.max(e.field + 4, e.at + (SIZE[e.type] ?? 1) * e.count))),
  };
}
const find = (list: Entry[], tag: number) => list.find((e) => e.tag === tag);

export async function readExif(file: Blob): Promise<string | undefined> {
  const head = new Uint8Array(await file.slice(0, 256 * 1024).arrayBuffer());
  if (head[0] === 0xff && head[1] === 0xd8) {
    for (let i = 2; i + 4 < head.length && head[i] === 0xff; ) {
      const len = (head[i + 2] << 8) | head[i + 3];
      if (head[i + 1] === 0xe1 && binary(head.subarray(i + 4, i + 10)) === 'Exif\0\0') return binary(head.subarray(i + 4, i + 2 + len));
      if (head[i + 1] === 0xda) break;
      i += 2 + len;
    }
    return undefined;
  }
  if (binary(head.subarray(4, 8)) !== 'ftyp') return undefined;
  // HEIC: the Exif item is stored as-is somewhere in the container; its length follows from the TIFF structure
  const all = new Uint8Array(await file.arrayBuffer());
  for (let i = 0; i < all.length - 14; i++)
    if (all[i] === 0x45 && all[i + 1] === 0x78 && all[i + 2] === 0x69 && all[i + 3] === 0x66 && !all[i + 4] && !all[i + 5]) {
      const t = binary(all.subarray(i + 6, i + 10));
      if (t !== 'MM\0*' && t !== 'II*\0') continue;
      const s = binary(all.subarray(i, Math.min(all.length, i + 65500)));
      try {
        return s.slice(0, 6 + tiff(s).end);
      } catch {
        return undefined;
      }
    }
  return undefined;
}

const stamp = (t: number) => {
  const d = new Date(t), p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}:${p(d.getMonth() + 1)}:${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
};

/** The old thumbnail shows the unedited photo: its pixels are wiped and it is unlinked. */
function dropThumbnail(b: Uint8Array, v: DataView, le: boolean, next: number) {
  const off = v.getUint32(next, le);
  v.setUint32(next, 0, le);
  if (!off || off + 2 > b.length) return;
  let at = 0, len = 0;
  for (let o = off + 2, n = v.getUint16(off, le); n > 0 && o + 12 <= b.length; n--, o += 12) {
    const tag = v.getUint16(o, le);
    if (tag === 0x0201) at = v.getUint32(o + 8, le);
    if (tag === 0x0202) len = v.getUint32(o + 8, le);
  }
  if (at && len) b.fill(0, at, at + len);
}

/** The original block with orientation and size corrected, or null when it is damaged. */
function patched(exif: string, w: number, h: number): Uint8Array | null {
  try {
    const { b, v, le, main, ex } = tiff(exif);
    const set = (e: Entry | undefined, n: number) => {
      if (e?.type === 3) v.setUint16(e.field, n, le);
      else if (e?.type === 4) v.setUint32(e.field, n, le);
    };
    set(find(main.list, 0x0112), 1); // pixels are already upright
    set(find(main.list, 0x0100), w);
    set(find(main.list, 0x0101), h);
    set(find(ex, 0xa002), w);
    set(find(ex, 0xa003), h);
    dropThumbnail(b, v, le, main.next);
    return b;
  } catch {
    return null;
  }
}

/** Smallest valid block: orientation and the date. */
function fresh(takenAt: number): Uint8Array {
  const b = new Uint8Array(112), v = new DataView(b.buffer), date = `${stamp(takenAt)}\0`;
  b.set([0x4d, 0x4d, 0, 42, 0, 0, 0, 8]);
  const entry = (o: number, tag: number, type: number, count: number, val: number) => {
    v.setUint16(o, tag);
    v.setUint16(o + 2, type);
    v.setUint32(o + 4, count);
    if (type === 3) v.setUint16(o + 8, val);
    else v.setUint32(o + 8, val);
  };
  v.setUint16(8, 2);
  entry(10, 0x0112, 3, 1, 1);
  entry(22, EXIF_IFD, 4, 1, 38);
  v.setUint16(38, 2);
  entry(40, 0x9003, 2, 20, 68);
  entry(52, 0x9004, 2, 20, 88);
  for (const o of [68, 88]) b.set(bytes(date), o);
  return b;
}

/** `kept` is true only when the original data really is in the file. */
export function withExif(jpeg: Blob, exif: string | undefined, w: number, h: number, takenAt: number): { blob: Blob; kept: boolean } {
  const old = exif ? patched(exif, w, h) : null, body = old ?? fresh(takenAt), n = body.length + 8;
  if (n > 65535) return { blob: jpeg, kept: false };
  const seg = new Uint8Array(n + 2);
  seg.set([0xff, 0xe1, n >> 8, n & 255, 0x45, 0x78, 0x69, 0x66, 0, 0]);
  seg.set(body, 10);
  return { blob: new Blob([jpeg.slice(0, 2), seg, jpeg.slice(2)], { type: 'image/jpeg' }), kept: !!old };
}

/** Short "camera · lens settings" line for the UI. */
export function exifSummary(exif?: string): string {
  if (!exif) return '';
  try {
    const { main, ex, num, text } = tiff(exif), t = num(find(ex, 0x829a)), iso = num(find(ex, 0x8827)), f = num(find(ex, 0x829d));
    return [
      text(find(main.list, 0x0110)),
      iso ? `ISO ${iso}` : '',
      f ? `f/${f.toFixed(1)}` : '',
      t > 0 ? (t < 1 ? `1/${Math.round(1 / t)}` : `${t.toFixed(1)}s`) : '',
    ].filter(Boolean).join(' · ');
  } catch {
    return '';
  }
}
