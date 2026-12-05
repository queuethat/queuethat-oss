// Builds a signed .pkpass: files, a SHA-1 manifest, a detached signature, all zipped.
import { signDetached, type PassSigner } from './pkcs7.ts';
import { zipStore } from './zip.ts';

export type { PassSigner } from './pkcs7.ts';

const enc = new TextEncoder();

async function sha1Hex(bytes: Uint8Array): Promise<string> {
  const d = new Uint8Array(await crypto.subtle.digest('SHA-1', bytes as BufferSource));
  return Array.from(d, (b) => b.toString(16).padStart(2, '0')).join('');
}

/**
 * Zips `pass.json` (a JSON-serialisable pass definition) and `images` (file name to bytes, e.g.
 * icon.png) with the manifest and signature Wallet requires. Throws if the signer is unusable.
 */
export async function buildPkpass(
  pass: unknown,
  images: Record<string, Uint8Array>,
  signer: PassSigner,
  now = new Date(),
): Promise<Uint8Array> {
  const files: Record<string, Uint8Array> = {
    'pass.json': enc.encode(JSON.stringify(pass)),
    ...images,
  };
  const manifest: Record<string, string> = {};
  for (const [name, bytes] of Object.entries(files)) manifest[name] = await sha1Hex(bytes);
  const manifestBytes = enc.encode(JSON.stringify(manifest));
  const signature = await signDetached(manifestBytes, signer, now);
  return zipStore({ ...files, 'manifest.json': manifestBytes, signature });
}
