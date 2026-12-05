// Apple Wallet pass for a guest's visit: issues the pass and is the PassKit web service Wallet
// calls to register a device and to refresh the pass. Anon-reachable (verify_jwt is off in
// config.toml; Wallet sends no Supabase key), so the guest's visit token is the only gate and every
// answer for a bad token is the same. An Edge Function because only it holds the Pass Type ID key
// and, for W3, the APNs client certificate (technical-design.md 3.5, rule 3).
//
// POST /issue                 form field or JSON `token`  -> 200 application/vnd.apple.pkpass
// POST /v1/devices/{device}/registrations/{passType}/{serial}   {pushToken}, Authorization: ApplePass <token>
//                                                              -> 201 (200 if already known), 401
// DELETE the same URL                                          -> 200, 401
// GET  /v1/devices/{device}/registrations/{passType}?passesUpdatedSince=tag
//                                                              -> 200 {serialNumbers, lastUpdated} or 204
// GET  /v1/passes/{passType}/{serial}  Authorization: ApplePass <token>    -> 200 pkpass, 401
// POST /v1/log                                                 -> 200 (device log lines, truncated)
// Anything else, a wrong pass type, or any other method: 404/405 with no detail. The token is never
// logged, and never appears in a URL: issue takes it in the body, Wallet in a header.
import { buildGuestPass, type PassConfig, type PassStatus } from './pass.ts';
import type { PassSigner } from '@qm/providers';

export interface WalletDeps {
  config: PassConfig;
  signer: PassSigner;
  /** api.wallet_pass_serial; null for an unknown or expired token. */
  serial(token: string): Promise<string | null>;
  /** api.get_visit_status; null for an unknown or expired token. */
  status(token: string): Promise<PassStatus | null>;
  /** api.wallet_register; false for an unknown token. */
  register(token: string, device: string, pushToken: string): Promise<boolean>;
  /** api.wallet_unregister; false for an unknown token. */
  unregister(token: string, device: string): Promise<boolean>;
  /** api.wallet_updated_serials. */
  updated(device: string, since: string | null): Promise<{ serial: string; updated_at: string }[]>;
  now?(): number;
  log?(line: string): void;
  error?(line: string, cause: unknown): void;
}

const TOKEN = /^[A-Za-z0-9_-]{43}$/;
const DEVICE = /^[A-Za-z0-9._-]{8,128}$/;
const SERIAL = /^[0-9a-f-]{36}$/;
const PUSH_TOKEN = /^[0-9a-f]{32,200}$/;
const LIMIT_PER_MINUTE = 30;
// Per client address, all routes: a device refreshing a few passes stays far below it.
const IP_LIMIT_PER_MINUTE = 120;
const PKPASS = 'application/vnd.apple.pkpass';

const HEADERS = { 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' };

function plain(status: number): Response {
  const text = status === 404 ? 'not found' : status === 401 ? 'unauthorized' : status === 429 ? 'slow down' : 'method not allowed';
  return new Response(status === 204 || status === 201 || status === 200 ? null : text, {
    status,
    headers: { ...HEADERS, 'Content-Type': 'text/plain' },
  });
}

function json(body: unknown): Response {
  return new Response(JSON.stringify(body), { status: 200, headers: { ...HEADERS, 'Content-Type': 'application/json' } });
}

function pass(bytes: Uint8Array): Response {
  return new Response(bytes as BodyInit, { status: 200, headers: { ...HEADERS, 'Content-Type': PKPASS } });
}

/** The token in `Authorization: ApplePass <token>`, or null. */
function applePassToken(req: Request): string | null {
  const m = /^ApplePass ([A-Za-z0-9_-]{43})$/.exec(req.headers.get('authorization') ?? '');
  return m?.[1] ?? null;
}

export function createWalletHandler(deps: WalletDeps): (req: Request) => Promise<Response> {
  const now = deps.now ?? Date.now;
  const error = deps.error ?? (() => {});
  const hits = new Map<string, number[]>();

  /** True when `key` has used up its requests this minute (`max` per minute). Least recently used keys go first. */
  function limited(key: string, max = LIMIT_PER_MINUTE): boolean {
    const recent = (hits.get(key) ?? []).filter((t) => t > now() - 60_000);
    if (recent.length >= max) return true;
    recent.push(now());
    hits.delete(key); // re-insert so Map order is recency: a busy key is never the first evicted
    hits.set(key, recent);
    if (hits.size > 5000) {
      // a flood of random keys must not grow memory; evict the least recently used, never reset every budget
      for (const k of hits.keys()) {
        hits.delete(k);
        if (hits.size <= 4000) break;
      }
    }
    return false;
  }

  /** One budget per client address across every route, so fresh random tokens or device ids buy nothing. */
  function ipLimited(req: Request): boolean {
    const ip = (req.headers.get('x-forwarded-for') ?? req.headers.get('cf-connecting-ip') ?? '').split(',')[0]!.trim();
    return limited(`ip:${ip || 'unknown'}`, IP_LIMIT_PER_MINUTE);
  }

  async function fresh(token: string, serial: string | null): Promise<Response> {
    const [actual, status] = await Promise.all([deps.serial(token), deps.status(token)]);
    if (actual === null || status === null || (serial !== null && serial !== actual)) return plain(401);
    return pass(await buildGuestPass(status, actual, token, deps.config, deps.signer));
  }

  return async (req) => {
    try {
      if (ipLimited(req)) return plain(429);
      const segments = new URL(req.url).pathname.split('/').filter(Boolean);
      const at = segments.indexOf('wallet-pass');
      const path = at >= 0 ? segments.slice(at + 1) : segments;

      if (path[0] === 'issue' && path.length === 1) {
        if (req.method !== 'POST') return plain(405);
        const type = req.headers.get('content-type') ?? '';
        const body = type.includes('json')
          ? await req.json().catch(() => null)
          : Object.fromEntries(await req.formData().then((f) => [...f.entries()]).catch(() => []));
        const token = typeof body?.token === 'string' ? body.token : '';
        if (!TOKEN.test(token)) return plain(404);
        if (limited(`issue:${token}`)) return plain(429);
        const response = await fresh(token, null);
        return response.status === 401 ? plain(404) : response;
      }

      if (path[0] !== 'v1') return plain(404);

      if (path[1] === 'log' && path.length === 2) {
        if (req.method !== 'POST') return plain(405);
        const body = await req.json().catch(() => null);
        const lines = Array.isArray(body?.logs) ? body.logs.slice(0, 5) : [];
        // Device logs are free text from the guest's phone: truncated, one line each, no token.
        for (const line of lines) deps.log?.(`wallet device log: ${String(line).slice(0, 300).replace(/\s+/g, ' ')}`);
        return new Response(null, { status: 200, headers: HEADERS });
      }

      // /v1/passes/{passType}/{serial}
      if (path[1] === 'passes' && path.length === 4) {
        if (req.method !== 'GET') return plain(405);
        const [, , passType, serial] = path;
        if (passType !== deps.config.passTypeId || !SERIAL.test(serial!)) return plain(404);
        const token = applePassToken(req);
        if (!token) return plain(401);
        if (limited(`pass:${token}`)) return plain(429);
        return await fresh(token, serial!);
      }

      if (path[1] === 'devices' && path[3] === 'registrations') {
        const device = path[2]!;
        if (!DEVICE.test(device) || path[4] !== deps.config.passTypeId) return plain(404);

        // /v1/devices/{device}/registrations/{passType}  : which serials changed
        if (path.length === 5) {
          if (req.method !== 'GET') return plain(405);
          if (limited(`device:${device}`)) return plain(429);
          const since = new URL(req.url).searchParams.get('passesUpdatedSince');
          const sinceDate = since && /^\d{1,17}$/.test(since) ? new Date(Number(since)).toISOString() : null;
          const rows = await deps.updated(device, sinceDate);
          if (rows.length === 0) return plain(204);
          const last = Math.max(...rows.map((r) => new Date(r.updated_at).getTime()));
          return json({ serialNumbers: rows.map((r) => r.serial), lastUpdated: String(last) });
        }

        // /v1/devices/{device}/registrations/{passType}/{serial}
        if (path.length === 6) {
          const serial = path[5]!;
          if (!SERIAL.test(serial)) return plain(404);
          const token = applePassToken(req);
          if (!token) return plain(401);
          if (limited(`reg:${token}`)) return plain(429);
          if ((await deps.serial(token)) !== serial) return plain(401);
          if (req.method === 'POST') {
            const body = await req.json().catch(() => null);
            const pushToken = typeof body?.pushToken === 'string' ? body.pushToken : '';
            if (!PUSH_TOKEN.test(pushToken)) return plain(404);
            return (await deps.register(token, device, pushToken)) ? plain(201) : plain(401);
          }
          if (req.method === 'DELETE') {
            return (await deps.unregister(token, device)) ? plain(200) : plain(401);
          }
          return plain(405);
        }
      }
      return plain(404);
    } catch (failure) {
      error('wallet-pass failed', failure);
      return plain(404);
    }
  };
}
