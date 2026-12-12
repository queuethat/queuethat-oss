// SPDX-License-Identifier: LicenseRef-QueueThat-EE
// calendar-push (#282, ADR 0014): where Google (events.watch channels) and Microsoft Graph
// (subscriptions) say a watched calendar changed. Public by necessity, so it trusts nothing in the
// request: each notification names a channel and carries the random token we gave that channel, and
// api.calendar_push accepts it only when the token's sha256 matches. A match makes that one connection
// sync now (AC1). The answer never says whether a channel exists. No calendar data arrives here:
// providers send ids only.
//
// Google:    POST with X-Goog-Channel-ID and X-Goog-Channel-Token headers -> 200
// Microsoft: POST ?validationToken=... (subscription handshake)          -> 200 text/plain, the token
//            POST { value: [{ subscriptionId, clientState }, ...] }      -> 202
export interface CalendarPushDeps {
  /** api.calendar_push: true when the channel's token matches. */
  push(channelId: string, token: string): Promise<boolean>;
  log?(line: string): void;
}

const MAX_BODY = 64 * 1024;
const MAX_NOTES = 50;
/** Distinct subscriptions checked per request: bounds the database work one anonymous POST can cause.
 *  A legitimate notification beyond it is only late: the 15-minute sync still picks the change up. */
const MAX_PUSHES = 10;
const ok = (status = 200) => new Response(null, { status });
/** Reads at most `max` bytes; null when the body is longer (declared or actual). */
async function readCapped(req: Request, max: number): Promise<string | null> {
  if (Number(req.headers.get('content-length') ?? 0) > max) return null;
  if (!req.body) return '';
  const reader = req.body.getReader();
  const parts: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) {
      await reader.cancel().catch(() => undefined);
      return null;
    }
    parts.push(value);
  }
  const all = new Uint8Array(size);
  let at = 0;
  for (const p of parts) {
    all.set(p, at);
    at += p.byteLength;
  }
  return new TextDecoder().decode(all);
}

const str = (v: unknown, max: number): v is string => typeof v === 'string' && v.length >= 1 && v.length <= max;

export function createCalendarPushHandler(deps: CalendarPushDeps): (req: Request) => Promise<Response> {
  return async (req) => {
    if (req.method !== 'POST') return new Response(null, { status: 405 });
    const url = new URL(req.url);
    const validation = url.searchParams.get('validationToken');
    if (validation !== null) {
      // Graph's handshake: echo the token as plain text within 10 seconds.
      if (!str(validation, 1024)) return new Response(null, { status: 400 });
      return new Response(validation, { status: 200, headers: { 'Content-Type': 'text/plain', 'X-Content-Type-Options': 'nosniff' } });
    }

    const channel = req.headers.get('x-goog-channel-id');
    if (channel !== null) {
      const token = req.headers.get('x-goog-channel-token') ?? '';
      // 'sync' is the handshake after creating a channel: nothing changed yet
      if (req.headers.get('x-goog-resource-state') !== 'sync' && str(channel, 256) && str(token, 256)) {
        await deps.push(channel, token).catch(() => deps.log?.('calendar-push: google push failed'));
      }
      return ok();
    }

    const text = await readCapped(req, MAX_BODY);
    if (text === null) return ok(202);
    let notes: unknown[] = [];
    try {
      const body = JSON.parse(text) as { value?: unknown };
      if (Array.isArray(body.value)) notes = body.value.slice(0, MAX_NOTES);
    } catch { /* not a notification: same answer */ }
    const seen = new Set<string>();
    for (const n of notes as { subscriptionId?: unknown; clientState?: unknown }[]) {
      if (seen.size >= MAX_PUSHES) break;
      if (!str(n?.subscriptionId, 256) || !str(n?.clientState, 256) || seen.has(n.subscriptionId)) continue;
      seen.add(n.subscriptionId);
      await deps.push(n.subscriptionId, n.clientState).catch(() => deps.log?.('calendar-push: graph push failed'));
    }
    return ok(202);
  };
}
