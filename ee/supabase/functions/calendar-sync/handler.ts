// SPDX-License-Identifier: LicenseRef-QueueThat-EE
// calendar-sync (#282, ADR 0014): the only code that reads busy time from, or writes bookings to, a
// member's Google or Microsoft calendar. Kicked by pg_net after a booking change or a push, and by
// pg_cron every minute while work is due (busy time every 15 minutes, channels expiring within a
// day, pending write-backs). The database decides what is due and what an event says; this function
// holds the tokens for one invocation and reports short outcome codes, never provider bodies.
//
// POST (Authorization: Bearer <DISPATCH_SECRET>) -> 200 { syncs, events }
import {
  CalendarError,
  ReauthError,
  type BusyRange,
  type CalendarClient,
  type CalendarEventData,
  type CalendarProviderName,
} from '../../../integrations/index.ts';
import { constantTimeEqual } from '../../../../supabase/functions/_shared/hmac.ts';
import type { CalendarClients } from '../_shared/calendar-clients.ts';

export interface SyncWork {
  id: string;
  /** Echoed in the report; a report whose lease a later booking change or claim replaced is ignored. */
  lease: string;
  provider: CalendarProviderName;
  busy_calendar_ids: string[];
  refresh_token: string;
  watches: { calendar_id: string; channel_id: string; resource_id: string | null; expires_at: string }[];
}

export interface EventWork {
  id: string;
  lease: string;
  connection_id: string;
  provider: CalendarProviderName;
  refresh_token: string;
  appointment_id: string;
  external_id: string | null;
  /** null: remove the booking's event from the calendar */
  event: CalendarEventData | null;
}

export type SyncReport =
  | { status: 'ok'; busy: BusyRange[]; refresh_token?: string }
  | { status: 'reauth' | 'error'; error: string; refresh_token?: string };
export type EventReport = { status: 'ok'; external_id: string | null } | { status: 'failed'; error: string; retryable: boolean };

export interface CalendarSyncDeps {
  secret: string;
  clients: CalendarClients;
  /** Where providers send push notifications; unset: no push channels, the 15-minute sync still runs. */
  pushUrl: string | null;
  claim(limit: number, leaseSeconds: number): Promise<{ syncs: SyncWork[]; events: EventWork[] }>;
  reportSync(id: string, lease: string, r: SyncReport): Promise<void>;
  reportEvent(id: string, lease: string, r: EventReport): Promise<void>;
  saveWatch(connectionId: string, calendarId: string, channelId: string, resourceId: string | null, token: string, expiresAt: string): Promise<void>;
  newId(): string;
  /** At least 32 random characters. */
  newToken(): string;
  now(): Date;
  log?(line: string): void;
}

const BATCH = 20;
/** Longer than a round of 20 syncs against slow providers, so a live run's reports are not voided. */
const LEASE_SECONDS = 300;
const ROUNDS = 5;
const DAY = 86_400_000;
/** Busy time is read from a day back to 60 days ahead (the longest booking horizon kept in sync). */
const AHEAD_DAYS = 60;

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

const code = (e: unknown) => (e instanceof ReauthError || e instanceof CalendarError ? e.code : 'unknown');

/** One access token per refresh token per invocation; a rotated refresh token is remembered for the report. */
class Tokens {
  private cache = new Map<string, Promise<{ accessToken: string; refreshToken?: string }>>();
  get(client: CalendarClient, refreshToken: string) {
    let p = this.cache.get(refreshToken);
    if (!p) {
      p = client.refresh(refreshToken);
      this.cache.set(refreshToken, p);
    }
    return p;
  }
}

async function runSync(w: SyncWork, deps: CalendarSyncDeps, tokens: Tokens): Promise<string> {
  const client = deps.clients[w.provider];
  if (!client) {
    await deps.reportSync(w.id, w.lease, { status: 'error', error: 'provider_not_configured' });
    return 'error';
  }
  let rotated: string | undefined;
  try {
    const t = await tokens.get(client, w.refresh_token);
    rotated = t.refreshToken;
    const now = deps.now();
    const busy = await client.busy(t.accessToken, w.busy_calendar_ids, new Date(now.getTime() - DAY), new Date(now.getTime() + AHEAD_DAYS * DAY));
    if (deps.pushUrl) {
      for (const cal of w.busy_calendar_ids) {
        const old = w.watches.find((x) => x.calendar_id === cal);
        if (old && Date.parse(old.expires_at) > now.getTime() + DAY) continue;
        try {
          const token = deps.newToken();
          const ch = await client.watch(t.accessToken, cal, deps.newId(), token, deps.pushUrl);
          await deps.saveWatch(w.id, cal, ch.channelId, ch.resourceId, token, ch.expiresAt);
          if (old) await client.unwatch(t.accessToken, old.channel_id, old.resource_id).catch(() => undefined);
        } catch (e) {
          // a calendar that cannot be watched still syncs every 15 minutes
          deps.log?.(`calendar ${w.id} watch: ${code(e)}`);
        }
      }
    }
    await deps.reportSync(w.id, w.lease, { status: 'ok', busy, refresh_token: rotated });
    return 'ok';
  } catch (e) {
    const status = e instanceof ReauthError ? 'reauth' : 'error';
    await deps.reportSync(w.id, w.lease, { status, error: code(e), refresh_token: rotated });
    return status;
  }
}

async function runEvent(w: EventWork, deps: CalendarSyncDeps, tokens: Tokens): Promise<string> {
  const client = deps.clients[w.provider];
  let report: EventReport;
  if (!client) {
    report = { status: 'failed', error: 'provider_not_configured', retryable: true };
  } else {
    try {
      const { accessToken } = await tokens.get(client, w.refresh_token);
      if (w.event) {
        report = { status: 'ok', external_id: await client.upsertEvent(accessToken, w.appointment_id, w.external_id, w.event) };
      } else {
        if (w.external_id) await client.deleteEvent(accessToken, w.external_id);
        report = { status: 'ok', external_id: null };
      }
    } catch (e) {
      // a dead token is the connection's problem (the next busy sync marks it); keep the write pending
      report = { status: 'failed', error: code(e), retryable: e instanceof ReauthError || !(e instanceof CalendarError) || e.retryable };
    }
  }
  await deps.reportEvent(w.id, w.lease, report);
  return report.status;
}

export function createCalendarSyncHandler(deps: CalendarSyncDeps): (req: Request) => Promise<Response> {
  return async (req) => {
    if (req.method !== 'POST') return json(405, { error: 'method_not_allowed' });
    const given = (req.headers.get('authorization') ?? '').replace(/^Bearer /i, '');
    if (!constantTimeEqual(given, deps.secret)) return json(401, { error: 'unauthorized' });
    const tally = { syncs: 0, events: 0 };
    const tokens = new Tokens();
    for (let round = 0; round < ROUNDS; round++) {
      const work = await deps.claim(BATCH, LEASE_SECONDS);
      if (work.syncs.length === 0 && work.events.length === 0) break;
      for (const w of work.syncs) {
        const outcome = await runSync(w, deps, tokens);
        deps.log?.(`calendar sync ${w.id}: ${outcome}`);
        tally.syncs++;
      }
      for (const w of work.events) {
        const outcome = await runEvent(w, deps, tokens);
        deps.log?.(`calendar event ${w.id}: ${outcome}`);
        tally.events++;
      }
    }
    return json(200, tally);
  };
}
