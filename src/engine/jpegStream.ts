// Baseline JPEG encoder (4:4:4) that takes the picture strip by strip. Needed on iPhone: Safari refuses canvases
// above ~16.7 MP, so a 48 MP photo cannot go through canvas.toBlob without losing resolution.

const ZZ = [0, 1, 8, 16, 9, 2, 3, 10, 17, 24, 32, 25, 18, 11, 4, 5, 12, 19, 26, 33, 40, 48, 41, 34, 27, 20, 13, 6, 7, 14, 21, 28, 35, 42, 49, 56, 57, 50, 43, 36, 29, 22, 15, 23, 30, 37, 44, 51, 58, 59, 52, 45, 38, 31, 39, 46, 53, 60, 61, 54, 47, 55, 62, 63];
const QL = [16, 11, 10, 16, 24, 40, 51, 61, 12, 12, 14, 19, 26, 58, 60, 55, 14, 13, 16, 24, 40, 57, 69, 56, 14, 17, 22, 29, 51, 87, 80, 62, 18, 22, 37, 56, 68, 109, 103, 77, 24, 35, 55, 64, 81, 104, 113, 92, 49, 64, 78, 87, 103, 121, 120, 101, 72, 92, 95, 98, 112, 100, 103, 99];
const QC = [17, 18, 24, 47, 99, 99, 99, 99, 18, 21, 26, 66, 99, 99, 99, 99, 24, 26, 56, 99, 99, 99, 99, 99, 47, 66, 99, 99, 99, 99, 99, 99, ...Array<number>(32).fill(99)];
const DC_L = { n: [0, 1, 5, 1, 1, 1, 1, 1, 1, 0, 0, 0, 0, 0, 0, 0], v: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11] };
const DC_C = { n: [0, 3, 1, 1, 1, 1, 1, 1, 1, 1, 1, 0, 0, 0, 0, 0], v: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11] };
const hex = (s: string) => s.match(/../g)!.map((x) => parseInt(x, 16));
const AC_L = { n: [0, 2, 1, 3, 3, 2, 4, 3, 5, 5, 4, 4, 0, 0, 1, 125], v: hex('01020300041105122131410613516107227114328191a1082342b1c11552d1f02433627282090a161718191a25262728292a3435363738393a434445464748494a535455565758595a636465666768696a737475767778797a838485868788898a92939495969798999aa2a3a4a5a6a7a8a9aab2b3b4b5b6b7b8b9bac2c3c4c5c6c7c8c9cad2d3d4d5d6d7d8d9dae1e2e3e4e5e6e7e8e9eaf1f2f3f4f5f6f7f8f9fa') };
const AC_C = { n: [0, 2, 1, 2, 4, 4, 3, 4, 7, 5, 4, 4, 0, 1, 2, 119], v: hex('0001020311040521310612415107617113223281081442'+'91a1b1c109233352f0156272d10a162434e125f11718191a262728292a35363738393a434445464748494a535455565758595a636465666768696a737475767778797a82838485868788898a92939495969798999aa2a3a4a5a6a7a8a9aab2b3b4b5b6b7b8b9bac2c3c4c5c6c7c8c9cad2d3d4d5d6d7d8d9dae2e3e4e5e6e7e8e9eaf2f3f4f5f6f7f8f9fa') };

type Huff = { code: Uint16Array; size: Uint8Array };
function huff(t: { n: number[]; v: number[] }): Huff {
  const code = new Uint16Array(256), size = new Uint8Array(256);
  let c = 0, k = 0;
  for (let l = 1; l <= 16; l++) {
    for (let i = 0; i < t.n[l - 1]; i++) {
      code[t.v[k]] = c++;
      size[t.v[k++]] = l;
    }
    c <<= 1;
  }
  return { code, size };
}

// Orthonormal 8-point DCT-II matrix
const DCT = Float32Array.from({ length: 64 }, (_, i) => {
  const u = i >> 3, x = i & 7;
  return (u ? 0.5 : Math.SQRT1_2 / 2) * Math.cos(((2 * x + 1) * u * Math.PI) / 16);
});

export class JpegStream {
  private parts: Uint8Array<ArrayBuffer>[] = [];
  private buf = new Uint8Array(1 << 16);
  private pos = 0;
  private acc = 0;
  private bits = 0;
  private dc = [0, 0, 0];
  private q: Float32Array[];
  private ht = [huff(DC_L), huff(AC_L), huff(DC_C), huff(AC_C)];

  constructor(private w: number, h: number, quality: number) {
    const s = quality < 50 ? 5000 / quality : 200 - quality * 2;
    const tables = [QL, QC].map((t) => t.map((v) => Math.min(255, Math.max(1, Math.floor((v * s + 50) / 100)))));
    this.q = tables.map((t) => Float32Array.from(t, (v) => 1 / v));
    const seg = (m: number, body: number[]) => [0xff, m, (body.length + 2) >> 8, (body.length + 2) & 255, ...body];
    const head = [
      0xff, 0xd8, ...seg(0xe0, [0x4a, 0x46, 0x49, 0x46, 0, 1, 1, 0, 0, 1, 0, 1, 0, 0]),
      ...seg(0xdb, [0, ...ZZ.map((z) => tables[0][z]), 1, ...ZZ.map((z) => tables[1][z])]),
      ...seg(0xc0, [8, h >> 8, h & 255, w >> 8, w & 255, 3, 1, 0x11, 0, 2, 0x11, 1, 3, 0x11, 1]),
      ...seg(0xc4, [0x00, ...DC_L.n, ...DC_L.v, 0x10, ...AC_L.n, ...AC_L.v, 0x01, ...DC_C.n, ...DC_C.v, 0x11, ...AC_C.n, ...AC_C.v]),
      ...seg(0xda, [3, 1, 0, 2, 0x11, 3, 0x11, 0, 63, 0]),
    ];
    this.parts.push(Uint8Array.from(head));
  }

  private byte(b: number) {
    if (this.pos === this.buf.length) {
      this.parts.push(this.buf.slice());
      this.pos = 0;
    }
    this.buf[this.pos++] = b;
  }
  private put(code: number, size: number) {
    this.acc = (this.acc << size) | code;
    this.bits += size;
    while (this.bits >= 8) {
      const b = (this.acc >> (this.bits - 8)) & 255;
      this.byte(b);
      if (b === 255) this.byte(0);
      this.bits -= 8;
    }
    this.acc &= (1 << this.bits) - 1;
  }

  /** `rows` must be a multiple of 8 except for the last strip. */
  add(rgba: Uint8Array, rows: number) {
    const { w } = this;
    const f = [new Float32Array(64), new Float32Array(64), new Float32Array(64)];
    const tmp = new Float32Array(64), z = new Int32Array(64);
    for (let by = 0; by < rows; by += 8)
      for (let bx = 0; bx < w; bx += 8) {
        for (let y = 0; y < 8; y++) {
          const row = Math.min(rows - 1, by + y) * w;
          for (let x = 0; x < 8; x++) {
            const i = (row + Math.min(w - 1, bx + x)) * 4, r = rgba[i], g = rgba[i + 1], b = rgba[i + 2], o = y * 8 + x;
            f[0][o] = 0.299 * r + 0.587 * g + 0.114 * b - 128;
            f[1][o] = -0.168736 * r - 0.331264 * g + 0.5 * b;
            f[2][o] = 0.5 * r - 0.418688 * g - 0.081312 * b;
          }
        }
        for (let c = 0; c < 3; c++) this.block(f[c], tmp, z, c);
      }
  }

  private block(s: Float32Array, tmp: Float32Array, z: Int32Array, c: number) {
    for (let y = 0; y < 8; y++) for (let u = 0; u < 8; u++) {
      let a = 0;
      for (let x = 0; x < 8; x++) a += s[y * 8 + x] * DCT[u * 8 + x];
      tmp[y * 8 + u] = a;
    }
    const q = this.q[c ? 1 : 0];
    for (let i = 0; i < 64; i++) {
      const p = ZZ[i], v = p >> 3, u = p & 7;
      let a = 0;
      for (let y = 0; y < 8; y++) a += tmp[y * 8 + u] * DCT[v * 8 + y];
      z[i] = Math.round(a * q[p]);
    }
    const [dc, ac] = c ? [this.ht[2], this.ht[3]] : [this.ht[0], this.ht[1]];
    const emit = (h: Huff, run: number, val: number) => {
      const a = Math.abs(val), n = a ? 32 - Math.clz32(a) : 0, sym = (run << 4) | n;
      this.put(h.code[sym], h.size[sym]);
      if (n) this.put(val < 0 ? val + (1 << n) - 1 : val, n);
    };
    emit(dc, 0, z[0] - this.dc[c]);
    this.dc[c] = z[0];
    let run = 0;
    for (let i = 1; i < 64; i++) {
      if (!z[i]) {
        run++;
        continue;
      }
      for (; run > 15; run -= 16) this.put(ac.code[0xf0], ac.size[0xf0]);
      emit(ac, run, z[i]);
      run = 0;
    }
    if (run) this.put(ac.code[0], ac.size[0]);
  }

  finish(): Blob {
    if (this.bits) this.put((1 << (8 - this.bits)) - 1, 8 - this.bits);
    this.parts.push(this.buf.slice(0, this.pos), Uint8Array.from([0xff, 0xd9]));
    return new Blob(this.parts, { type: 'image/jpeg' });
  }
}
