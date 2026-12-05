// Minimal DER encoding and X.509 reading, only what a detached PKCS#7 signature needs. WebCrypto
// signs; nothing else here touches key material.

export const concat = (...parts: Uint8Array[]): Uint8Array => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
};

function lengthBytes(n: number): Uint8Array {
  if (n < 0x80) return Uint8Array.of(n);
  const bytes: number[] = [];
  for (let v = n; v > 0; v = Math.floor(v / 256)) bytes.unshift(v & 0xff);
  return Uint8Array.of(0x80 | bytes.length, ...bytes);
}

/** One DER element: tag, length, content. */
export const tlv = (tag: number, ...content: Uint8Array[]): Uint8Array => {
  const body = concat(...content);
  return concat(Uint8Array.of(tag), lengthBytes(body.length), body);
};

export const seq = (...c: Uint8Array[]) => tlv(0x30, ...c);
/** SET OF: members sorted by encoding, as DER requires. */
export const setOf = (...c: Uint8Array[]) => tlv(0x31, ...[...c].sort(compare));
export const octets = (b: Uint8Array) => tlv(0x04, b);
export const integer = (n: number) => tlv(0x02, Uint8Array.of(n));
export const nul = () => Uint8Array.of(0x05, 0x00);

function compare(a: Uint8Array, b: Uint8Array): number {
  for (let i = 0; i < Math.min(a.length, b.length); i++) if (a[i] !== b[i]) return a[i]! - b[i]!;
  return a.length - b.length;
}

/** OBJECT IDENTIFIER from dotted form. */
export function oid(dotted: string): Uint8Array {
  const parts = dotted.split('.').map(Number);
  const out: number[] = [parts[0]! * 40 + parts[1]!];
  for (const part of parts.slice(2)) {
    const chunk = [part & 0x7f];
    for (let v = part >>> 7; v > 0; v >>>= 7) chunk.unshift((v & 0x7f) | 0x80);
    out.push(...chunk);
  }
  return tlv(0x06, Uint8Array.from(out));
}

export function utcTime(date: Date): Uint8Array {
  const p = (n: number) => String(n).padStart(2, '0');
  const text =
    `${p(date.getUTCFullYear() % 100)}${p(date.getUTCMonth() + 1)}${p(date.getUTCDate())}` +
    `${p(date.getUTCHours())}${p(date.getUTCMinutes())}${p(date.getUTCSeconds())}Z`;
  return tlv(0x17, new TextEncoder().encode(text));
}

interface Element {
  tag: number;
  /** The whole element, header included. */
  raw: Uint8Array;
  content: Uint8Array;
}

function readElement(bytes: Uint8Array, at: number): Element {
  const tag = bytes[at]!;
  let length = bytes[at + 1]!;
  let header = 2;
  if (length & 0x80) {
    const n = length & 0x7f;
    length = 0;
    for (let i = 0; i < n; i++) length = length * 256 + bytes[at + 2 + i]!;
    header += n;
  }
  const end = at + header + length;
  if (end > bytes.length) throw new Error('malformed DER');
  return { tag, raw: bytes.subarray(at, end), content: bytes.subarray(at + header, end) };
}

function children(e: Element): Element[] {
  const out: Element[] = [];
  for (let at = 0; at < e.content.length;) {
    const child = readElement(e.content, at);
    out.push(child);
    at += child.raw.length;
  }
  return out;
}

/** The issuer name and serial number of a DER certificate, both as they appear in it. */
export function issuerAndSerial(certDer: Uint8Array): { issuer: Uint8Array; serial: Uint8Array } {
  const tbs = children(readElement(certDer, 0))[0]!;
  const fields = children(tbs);
  const at = fields[0]!.tag === 0xa0 ? 1 : 0; // skip the optional [0] version
  return { serial: fields[at]!.raw, issuer: fields[at + 2]!.raw };
}

/** DER bytes of the first PEM block with the given label. */
export function pemBlock(pem: string, label: string): Uint8Array {
  const m = new RegExp(`-----BEGIN ${label}-----([^-]+)-----END ${label}-----`).exec(pem);
  if (!m?.[1]) throw new Error(`no ${label} in PEM`);
  return Uint8Array.from(atob(m[1].replace(/\s+/g, '')), (c) => c.charCodeAt(0));
}
