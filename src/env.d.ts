/** Package version, injected by Vite `define` (vite.config.ts). */
declare const __APP_VERSION__: string;
/** When this build was made (ms), so a phone can show which version it runs. */
declare const __BUILD_TIME__: number;

declare module 'piexifjs' {
  type Ifd = Record<number, unknown>;
  export interface ExifObj {
    '0th': Ifd;
    Exif: Ifd;
    GPS: Ifd;
    Interop?: Ifd;
    '1st'?: Ifd;
    thumbnail?: string | null;
  }
  const piexif: {
    load(data: string): ExifObj;
    dump(o: ExifObj): string;
    insert(exif: string, jpeg: string): string;
    ImageIFD: Record<string, number>;
    ExifIFD: Record<string, number>;
    GPSIFD: Record<string, number>;
  };
  export default piexif;
}
