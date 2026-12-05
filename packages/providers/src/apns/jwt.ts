// The provider authentication token APNs wants with a .p8 key: an ES256 JWT (kid = key id,
// iss = team id, iat), valid for under an hour and not renewed more often than every 20 minutes.
// WebCrypto only, so it runs in Deno and in Node tests.

const b64url = (bytes: Uint8Array): string =>
  btoa(String.fromCharCode(...bytes))
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replace(/=+$/, '');
const text = (s: string): Uint8Array<ArrayBuffer> =>
  new TextEncoder().encode(s) as Uint8Array<ArrayBuffer>;

/** Imports the PKCS#8 PEM Apple gives for an APNs auth key (AuthKey_<id>.p8). */
export async function importApnsKey(pem: string): Promise<CryptoKey> {
  const binary = atob(pem.replace(/-----(BEGIN|END) PRIVATE KEY-----/g, '').replace(/\s+/g, ''));
  const der = new Uint8Array(new ArrayBuffer(binary.length));
  for (let i = 0; i < binary.length; i++) der[i] = binary.charCodeAt(i);
  return crypto.subtle.importKey('pkcs8', der, { name: 'ECDSA', namedCurve: 'P-256' }, false, [
    'sign',
  ]);
}

/** Signs the token. WebCrypto returns r||s, which is the JWS form ES256 wants. */
export async function apnsJwt(
  key: CryptoKey,
  keyId: string,
  teamId: string,
  nowSeconds: number,
): Promise<string> {
  const signingInput = `${b64url(text(JSON.stringify({ alg: 'ES256', kid: keyId })))}.${b64url(
    text(JSON.stringify({ iss: teamId, iat: nowSeconds })),
  )}`;
  const sig = new Uint8Array(
    await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, text(signingInput)),
  );
  return `${signingInput}.${b64url(sig)}`;
}

/** Keeps one token and renews it after 40 minutes (Apple: no more than hourly, no less than 20 min). */
export function apnsTokenSource(
  key: CryptoKey,
  keyId: string,
  teamId: string,
  now: () => number = Date.now,
): () => Promise<string> {
  let cached: { token: string; at: number } | undefined;
  return async () => {
    const seconds = Math.floor(now() / 1000);
    if (!cached || seconds - cached.at > 40 * 60) {
      cached = { token: await apnsJwt(key, keyId, teamId, seconds), at: seconds };
    }
    return cached.token;
  };
}
