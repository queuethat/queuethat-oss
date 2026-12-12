// SPDX-License-Identifier: LicenseRef-QueueThat-EE
// Contract shared by the Google and Microsoft calendar clients (#282, ADR 0014). A client only talks
// to its provider: which calendars count as busy, when a booking is written and what its title says
// all come from the database (api.claim_calendar_work), so a client never decides what leaves QueueThat.

export type CalendarProviderName = 'google' | 'microsoft';

/** [start, end) as ISO instants. Only start and end are ever read from a provider. */
export type BusyRange = [string, string];

/** The only data written into a member's calendar (private.calendar_event_title builds `title`). */
export interface CalendarEventData {
  title: string;
  starts_at: string;
  ends_at: string;
}

export interface CalendarSummary {
  id: string;
  name: string;
  primary: boolean;
}

export interface WatchChannel {
  /** Google: the id we chose; Microsoft: the subscription id the provider assigned. */
  channelId: string;
  resourceId: string | null;
  expiresAt: string;
}

/** The deployment's OAuth app for one provider (Edge Function secrets, never in the database). */
export interface OAuthApp {
  clientId: string;
  clientSecret: string;
}

/** The refresh token no longer works (revoked, expired, password changed): the member must reconnect. */
export class ReauthError extends Error {
  constructor(public readonly code: string) {
    super(code);
  }
}

/** A provider call failed. `code` is short (http_503, timeout), never a response body. */
export class CalendarError extends Error {
  constructor(
    public readonly code: string,
    public readonly retryable: boolean,
  ) {
    super(code);
  }
}

export interface CalendarClient {
  provider: CalendarProviderName;
  /** `codeChallenge`: the PKCE S256 challenge of the verifier later given to exchangeCode. */
  authorizeUrl(state: string, redirectUri: string, codeChallenge: string): string;
  /** Trades the authorization code (and its PKCE verifier) for a refresh token. */
  exchangeCode(code: string, redirectUri: string, codeVerifier: string): Promise<string>;
  /** A fresh access token; Microsoft also rotates the refresh token. Throws ReauthError. */
  refresh(refreshToken: string): Promise<{ accessToken: string; refreshToken?: string }>;
  listCalendars(accessToken: string): Promise<CalendarSummary[]>;
  busy(accessToken: string, calendarIds: string[], from: Date, to: Date): Promise<BusyRange[]>;
  /** Creates or moves the booking's event; returns the provider's event id. Retrying never duplicates. */
  upsertEvent(
    accessToken: string,
    appointmentId: string,
    externalId: string | null,
    event: CalendarEventData,
  ): Promise<string>;
  /** Removes the event; one already gone is not an error. */
  deleteEvent(accessToken: string, externalId: string): Promise<void>;
  watch(
    accessToken: string,
    calendarId: string,
    channelId: string,
    token: string,
    address: string,
  ): Promise<WatchChannel>;
  unwatch(accessToken: string, channelId: string, resourceId: string | null): Promise<void>;
  /** Best effort: revokes the grant at the provider where it offers an endpoint. */
  revoke(refreshToken: string): Promise<void>;
}

export type Fetch = typeof fetch;

const TIMEOUT_MS = 10_000;

/** One provider request with a timeout. Answers JSON (or null for an empty body) and the status. */
export async function call(
  fetchFn: Fetch,
  url: string,
  init: RequestInit,
): Promise<{ status: number; body: Record<string, unknown> | null }> {
  let res: Response;
  try {
    res = await fetchFn(url, {
      ...init,
      redirect: 'error',
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch {
    throw new CalendarError('network', true);
  }
  const text = await res.text();
  let body: Record<string, unknown> | null = null;
  try {
    body = text ? (JSON.parse(text) as Record<string, unknown>) : null;
  } catch {
    body = null;
  }
  return { status: res.status, body };
}

/** Throws a CalendarError for a non-2xx status (429 and 5xx retry, other 4xx do not). */
export function ensureOk(status: number): void {
  if (status >= 200 && status < 300) return;
  throw new CalendarError(`http_${status}`, status === 429 || status >= 500 || status === 401);
}

/** The token endpoint's answer: a ReauthError for invalid_grant, a CalendarError otherwise. */
export function tokenFailure(status: number, body: Record<string, unknown> | null): Error {
  if (body?.error === 'invalid_grant') return new ReauthError('invalid_grant');
  return new CalendarError(`token_${status}`, status === 429 || status >= 500);
}

/** Splits [from, to) into windows of at most `days` days. */
export function windows(from: Date, to: Date, days: number): [Date, Date][] {
  const out: [Date, Date][] = [];
  const step = days * 86_400_000;
  for (let t = from.getTime(); t < to.getTime(); t += step) {
    out.push([new Date(t), new Date(Math.min(t + step, to.getTime()))]);
  }
  return out;
}
