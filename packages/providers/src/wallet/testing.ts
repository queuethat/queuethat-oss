// Test helpers for code that signs passes: a throwaway signer (no openssl, no files, so it runs
// under Deno's restricted test permissions) and a reader for the stored zips zip.ts writes.
// Not exported from the package index; tests import it by path.
import { seq, setOf, tlv, oid, nul, integer, utcTime } from './der.ts';
import type { PassSigner } from './pkcs7.ts';

const OID_SHA256_RSA = '1.2.840.113549.1.1.11';

function pem(label: string, der: Uint8Array): string {
  const b64 = btoa(String.fromCharCode(...der));
  return `-----BEGIN ${label}-----\n${b64.match(/.{1,64}/g)!.join('\n')}\n-----END ${label}-----\n`;
}

/** A self-signed certificate and its key, generated on the spot. Valid for signing tests only. */
export async function testSigner(commonName = 'Test Pass'): Promise<PassSigner> {
  const keys = await crypto.subtle.generateKey(
    {
      name: 'RSASSA-PKCS1-v1_5',
      modulusLength: 2048,
      publicExponent: Uint8Array.of(1, 0, 1),
      hash: 'SHA-256',
    },
    true,
    ['sign', 'verify'],
  );
  const spki = new Uint8Array(await crypto.subtle.exportKey('spki', keys.publicKey));
  const pkcs8 = new Uint8Array(await crypto.subtle.exportKey('pkcs8', keys.privateKey));
  const name = seq(setOf(seq(oid('2.5.4.3'), tlv(0x0c, new TextEncoder().encode(commonName)))));
  const algorithm = seq(oid(OID_SHA256_RSA), nul());
  const tbs = seq(
    tlv(0xa0, integer(2)),
    integer(1),
    algorithm,
    name,
    seq(utcTime(new Date('2026-01-01T00:00:00Z')), utcTime(new Date('2046-01-01T00:00:00Z'))),
    name,
    spki,
  );
  const signature = new Uint8Array(
    await crypto.subtle.sign('RSASSA-PKCS1-v1_5', keys.privateKey, tbs as BufferSource),
  );
  const cert = seq(tbs, algorithm, tlv(0x03, Uint8Array.of(0), signature));
  return {
    certificate: pem('CERTIFICATE', cert),
    privateKey: pem('PRIVATE KEY', pkcs8),
    intermediates: [pem('CERTIFICATE', cert)],
  };
}

/** The files of a stored zip, by name. */
export function unzipStore(zip: Uint8Array): Record<string, Uint8Array> {
  const view = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
  const files: Record<string, Uint8Array> = {};
  for (let at = 0; view.getUint32(at, true) === 0x04034b50;) {
    const size = view.getUint32(at + 18, true);
    const nameLength = view.getUint16(at + 26, true);
    const extra = view.getUint16(at + 28, true);
    const start = at + 30;
    const name = new TextDecoder().decode(zip.subarray(start, start + nameLength));
    files[name] = zip.subarray(start + nameLength + extra, start + nameLength + extra + size);
    at = start + nameLength + extra + size;
  }
  return files;
}
