// SPDX-License-Identifier: LicenseRef-QueueThat-EE
// The only outbound HTTP the sso-oidc function does: provider discovery, keys and the token request. The
// provider URL is typed by an org owner, so it is treated as untrusted: https only (plain http solely to a
// local mock provider when SSO_ALLOW_INSECURE_LOCAL=true), the host's addresses must all be public, redirects
// are never followed, the body is capped. Residual: fetch() resolves the host again, so a hostile DNS server
// could answer differently the second time (DNS rebinding, see #106); the answer is never shown to anyone and
// is parsed as JSON only, which limits this to a blind request.
import { isBlockedAddress } from '../../../../supabase/functions/_shared/blocked-address.ts';

const MAX_BYTES = 262_144;
const TIMEOUT_MS = 8_000;
const LOCAL = /^(localhost|127\.0\.0\.1)$/;

export interface SafeFetchOptions {
  allowInsecureLocal: boolean;
  resolve(host: string): Promise<string[]>;
  fetch?: typeof fetch;
}

async function vet(raw: string, o: SafeFetchOptions): Promise<URL> {
  const url = new URL(raw);
  if (url.username || url.password || url.hash) throw new Error('bad_url');
  const local = LOCAL.test(url.hostname);
  if (local && o.allowInsecureLocal) return url;
  if (url.protocol !== 'https:') throw new Error('not_https');
  const host = url.hostname.replace(/^\[|\]$/g, '');
  const addresses = /^[\d.]+$/.test(host) || host.includes(':') ? [host] : await o.resolve(host);
  if (addresses.length === 0 || addresses.some(isBlockedAddress)) throw new Error('blocked_address');
  return url;
}

async function send(raw: string, init: RequestInit, o: SafeFetchOptions): Promise<{ status: number; body: unknown }> {
  const url = await vet(raw, o);
  const res = await (o.fetch ?? fetch)(url, { ...init, redirect: 'manual', signal: AbortSignal.timeout(TIMEOUT_MS) });
  const reader = res.body?.getReader();
  let text = '';
  const decoder = new TextDecoder();
  let seen = 0;
  while (reader) {
    const { done, value } = await reader.read();
    if (done) break;
    seen += value.length;
    if (seen > MAX_BYTES) { await reader.cancel(); throw new Error('too_large'); }
    text += decoder.decode(value, { stream: true });
  }
  let body: unknown = null;
  try { body = JSON.parse(text); } catch { /* not JSON: the caller treats null as a failure */ }
  return { status: res.status, body };
}

export function createSafeFetch(o: SafeFetchOptions) {
  return {
    async getJson(url: string): Promise<unknown> {
      const r = await send(url, { method: 'GET', headers: { Accept: 'application/json' } }, o);
      if (r.status !== 200 || r.body === null) throw new Error(`http_${r.status}`);
      return r.body;
    },
    postForm: (url: string, form: URLSearchParams, headers: Record<string, string>) =>
      send(url, { method: 'POST', body: form, headers: { ...headers, 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' } }, o),
  };
}
