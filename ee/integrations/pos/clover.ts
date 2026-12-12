// SPDX-License-Identifier: LicenseRef-QueueThat-EE
// Clover adapter (#333) over the REST API with fetch, modelled on the Square adapter. Each org brings its own
// Clover app (app id in config, app secret in Vault). A served visit finds or creates the Clover customer by
// phone or email and appends a visit line to the customer's note. North America hosts only.
import {
  cleanText,
  type IntegrationAdapter,
  type IntegrationJob,
  type RefreshedTokens,
  type SyncResult,
} from '../integration.ts';

const HOSTS = {
  production: { auth: 'https://www.clover.com', api: 'https://api.clover.com' },
  sandbox: { auth: 'https://sandbox.dev.clover.com', api: 'https://apisandbox.dev.clover.com' },
} as const;
/** Refresh when fewer than this many ms of the access token remain. Refresh tokens are single use. */
const REFRESH_WINDOW_MS = 24 * 60 * 60 * 1000;
const NOTE_MAX = 1000;
const FETCH_TIMEOUT_MS = 10_000;
/** Clover merchant ids are short alphanumerics; reject anything that could change the request path. */

/** What the filter may carry: Clover's filter grammar has its own operators, so refuse anything unusual. */
const PHONE = /^\+[1-9]\d{6,14}$/;
const EMAIL = /^[^\s@,%&=<>]+@[^\s@,%&=<>]+$/;
const MERCHANT_ID = /^[A-Za-z0-9]{6,32}$/;

const hosts = (config: Record<string, unknown>) =>
  HOSTS[config.environment === 'sandbox' ? 'sandbox' : 'production'];

export interface CloverOptions {
  fetch?: typeof fetch;
  now?: () => number;
}

/** The URL an admin is sent to; `state` comes from api.begin_integration_connect. */
export function cloverAuthorizeUrl(config: Record<string, unknown>, state: string): string {
  const q = new URLSearchParams({ client_id: String(config.application_id ?? ''), state });
  return `${hosts(config).auth}/oauth/v2/authorize?${q}`;
}

interface TokenResponse {
  access_token?: string;
  refresh_token?: string;
  /** Unix seconds. */
  access_token_expiration?: number;
}

async function token(
  f: typeof fetch,
  config: Record<string, unknown>,
  path: string,
  body: Record<string, string>,
  merchantId: string | undefined,
): Promise<RefreshedTokens | null> {
  let out: TokenResponse;
  try {
    const res = await f(`${hosts(config).api}${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ client_id: config.application_id, ...body }),
      redirect: 'manual',
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
    if (!res.ok) return null;
    out = (await res.json()) as TokenResponse;
  } catch {
    return null;
  }
  if (!out.access_token || !out.refresh_token) return null;
  return {
    secrets: { access_token: out.access_token, refresh_token: out.refresh_token },
    config: {
      ...(merchantId ? { merchant_id: merchantId } : {}),
      ...(out.access_token_expiration
        ? { expires_at: new Date(out.access_token_expiration * 1000).toISOString() }
        : {}),
    },
  };
}

/**
 * Trades the one-time code from the redirect for tokens; null when Clover refuses it or the merchant id
 * Clover sent back is not a plain id.
 */
export function cloverExchangeCode(
  config: Record<string, unknown>,
  secrets: Record<string, string>,
  code: string,
  merchantId: string | undefined,
  opts: CloverOptions = {},
): Promise<RefreshedTokens | null> {
  if (!merchantId || !MERCHANT_ID.test(merchantId)) return Promise.resolve(null);
  return token(
    opts.fetch ?? fetch,
    config,
    '/oauth/v2/token',
    { client_secret: secrets.application_secret ?? '', code },
    merchantId,
  );
}

interface Customer {
  id: string;
  metadata?: { note?: string };
}

function visitNote(job: IntegrationJob): string {
  const day = (job.visit.finished_at ?? '').slice(0, 10);
  return `Served from ${cleanText(job.visit.queue, 60)} (${cleanText(job.visit.ticket, 12)}) ${day} [qt:${job.id.slice(0, 8)}]`;
}

export function cloverAdapter(opts: CloverOptions = {}): IntegrationAdapter {
  const f = opts.fetch ?? fetch;
  const now = opts.now ?? (() => Date.now());

  return {
    provider: 'clover',
    async sync(job): Promise<SyncResult> {
      let refreshed: RefreshedTokens | undefined;
      let access = job.secrets.access_token;
      const merchant = String(job.config.merchant_id ?? '');
      if (!access || !MERCHANT_ID.test(merchant))
        return { status: 'failed', error: 'not_connected', retryable: false };

      const expires = Date.parse(String(job.config.expires_at ?? ''));
      if (
        Number.isFinite(expires) &&
        expires - now() < REFRESH_WINDOW_MS &&
        job.secrets.refresh_token
      ) {
        const next = await token(
          f,
          job.config,
          '/oauth/v2/refresh',
          { refresh_token: job.secrets.refresh_token },
          undefined,
        );
        if (!next) return { status: 'failed', error: 'refresh_failed', retryable: true };
        refreshed = next;
        access = next.secrets.access_token;
      }

      const base = `${hosts(job.config).api}/v3/merchants/${merchant}/customers`;
      const call = async (
        method: string,
        url: string,
        body?: unknown,
      ): Promise<{ status: number; json: unknown }> => {
        // A network error or unreadable body is status 0: the caller still returns any refreshed tokens, because
        // Clover refresh tokens are single use and the spent one must not be what stays stored.
        try {
          const res = await f(url, {
            method,
            headers: { Authorization: `Bearer ${access}`, 'Content-Type': 'application/json' },
            body: body === undefined ? undefined : JSON.stringify(body),
            redirect: 'manual',
            signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
          });
          return { status: res.status, json: res.ok ? await res.json() : null };
        } catch {
          return { status: 0, json: null };
        }
      };
      const fail = (status: number): SyncResult => ({
        status: 'failed',
        error:
          status === 0
            ? 'network'
            : status === 401 || status === 403
              ? 'unauthorized'
              : `http_${status}`,
        retryable: !(status === 400 || status === 401 || status === 403 || status === 404),
        refreshed,
      });

      if (!(job.contact.channel === 'phone' ? PHONE : EMAIL).test(job.contact.value))
        return { status: 'failed', error: 'invalid_contact', retryable: false, refreshed };

      const key = job.contact.channel === 'phone' ? 'phoneNumber' : 'emailAddress';
      const q = new URLSearchParams({
        filter: `${key}=${job.contact.value}`,
        expand: 'metadata',
        limit: '1',
      });
      const found = await call('GET', `${base}?${q}`);
      if (found.status !== 200) return fail(found.status);
      const customer = ((found.json as { elements?: Customer[] }).elements ?? [])[0];

      const note = visitNote(job);
      if (!customer) {
        const created = await call('POST', base, {
          firstName: cleanText(job.contact.name, 60) || undefined,
          marketingAllowed: true,
          ...(job.contact.channel === 'phone'
            ? { phoneNumbers: [{ phoneNumber: job.contact.value }] }
            : { emailAddresses: [{ emailAddress: job.contact.value }] }),
          metadata: { note },
        });
        return created.status === 200 ? { status: 'delivered', refreshed } : fail(created.status);
      }

      const existing = customer.metadata?.note ?? '';
      // A retry after a lost response must not add the same line twice.
      if (existing.includes(`[qt:${job.id.slice(0, 8)}]`))
        return { status: 'delivered', refreshed };
      const merged = `${existing}${existing ? '\n' : ''}${note}`;
      // Keep the newest lines when the note would overflow.
      const trimmed =
        merged.length > NOTE_MAX
          ? merged.slice(merged.length - NOTE_MAX).replace(/^[^\n]*\n/, '')
          : merged;
      const updated = await call('POST', `${base}/${encodeURIComponent(customer.id)}`, {
        metadata: { note: trimmed },
      });
      return updated.status === 200 ? { status: 'delivered', refreshed } : fail(updated.status);
    },
  };
}
