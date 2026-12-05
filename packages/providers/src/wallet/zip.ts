// A stored (uncompressed) zip writer. A .pkpass is a zip; Wallet doesn't need compression and
// not compressing keeps this a few lines with no dependency.
import { concat } from './der.ts';

const TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

export function crc32(data: Uint8Array): number {
  let c = 0xffffffff;
  for (const b of data) c = TABLE[(c ^ b) & 0xff]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function u16(n: number): Uint8Array {
  return Uint8Array.of(n & 0xff, (n >>> 8) & 0xff);
}
function u32(n: number): Uint8Array {
  return Uint8Array.of(n & 0xff, (n >>> 8) & 0xff, (n >>> 16) & 0xff, (n >>> 24) & 0xff);
}

/** Zips `files` (name to bytes) without compression. Names must be plain ASCII file names. */
export function zipStore(files: Record<string, Uint8Array>): Uint8Array {
  const enc = new TextEncoder();
  const locals: Uint8Array[] = [];
  const central: Uint8Array[] = [];
  let offset = 0;
  // 1980-01-01 00:00: a fixed stamp keeps the output reproducible.
  const time = u16(0);
  const date = u16(0x21);
  for (const [name, data] of Object.entries(files)) {
    const n = enc.encode(name);
    const crc = u32(crc32(data));
    const local = concat(
      u32(0x04034b50),
      u16(20),
      u16(0x0800),
      u16(0),
      time,
      date,
      crc,
      u32(data.length),
      u32(data.length),
      u16(n.length),
      u16(0),
      n,
      data,
    );
    central.push(
      concat(
        u32(0x02014b50),
        u16(20),
        u16(20),
        u16(0x0800),
        u16(0),
        time,
        date,
        crc,
        u32(data.length),
        u32(data.length),
        u16(n.length),
        u16(0),
        u16(0),
        u16(0),
        u16(0),
        u32(0),
        u32(offset),
        n,
      ),
    );
    locals.push(local);
    offset += local.length;
  }
  const dir = concat(...central);
  return concat(
    ...locals,
    dir,
    u32(0x06054b50),
    u16(0),
    u16(0),
    u16(central.length),
    u16(central.length),
    u32(dir.length),
    u32(offset),
    u16(0),
  );
}
