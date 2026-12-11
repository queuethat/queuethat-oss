import { expect, type Locator, type Page } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import postgres from 'postgres';
import { LIVE_TIMEOUT_MS } from '../fixtures.ts';
import { demo } from '../../fixtures/demo.ts';
import { supabaseEnv } from './env.ts';

/** The local database as its superuser, for fixtures the product cannot make. */
const ADMIN_DATABASE_URL =
  process.env.E2E_ADMIN_DATABASE_URL ??
  'postgresql://supabase_admin:postgres@127.0.0.1:55322/postgres';

/** A guest joins `queueId` the way the join page does (anon `join_queue`, its own device key). */
export async function guestJoins(
  name: string,
  queueId: string,
  serviceId: string | null = null,
): Promise<{ token: string }> {
  const { url, anonKey } = supabaseEnv();
  const response = await fetch(`${url}/rest/v1/rpc/join_queue`, {
    method: 'POST',
    headers: {
      apikey: anonKey,
      authorization: `Bearer ${anonKey}`,
      'content-type': 'application/json',
      'content-profile': 'api',
    },
    body: JSON.stringify({
      p_queue_id: queueId,
      p_service_id: serviceId,
      p_name: name,
      p_phone_e164: null,
      p_email: null,
      p_party_size: 1,
      p_locale: 'en',
      p_idempotency_key: randomUUID(),
      p_device_key: randomUUID().replaceAll('-', ''),
    }),
  });
  expect(response.ok, await response.clone().text()).toBe(true);
  return (await response.json()) as { token: string };
}

/** A staff tablet showing `queueId`, subscribed so changes can arrive live. */
export async function openQueue(page: Page, queueId: string) {
  // WebKit aborts a goto that lands while the app's own post-sign-in navigation to /staff is still
  // settling ("interrupted by another navigation"); let that one finish and go again.
  for (let attempt = 1; ; attempt++) {
    try {
      await page.goto(`/staff?queue=${queueId}`);
      break;
    } catch (error) {
      if (attempt === 3 || !/interrupted/.test((error as Error).message)) throw error;
      await page.waitForLoadState('load');
    }
  }
  await expect(page.getByTestId('section-waiting')).toBeVisible();
  await expect(page.locator('[data-state="live"]')).toBeVisible({ timeout: LIVE_TIMEOUT_MS });
}

/** Pages whose device has a touch screen; the `devices` fixture adds them. */
export const touchPages = new WeakSet<Page>();

/**
 * True on the touch app layout, where lines live in the header's title menu: a phone (under 640px)
 * or a touch screen at landscape-tablet width (1024px and up). Call it inside a test.
 */
export function isPhoneApp(page: Page): boolean {
  if ((page.viewportSize()?.width ?? Number.POSITIVE_INFINITY) < 640) return true;
  return (page.viewportSize()?.width ?? 0) >= 1024 && touchPages.has(page);
}

/**
 * The console's line switcher whatever the layout: the line tabs on wide screens, and on a phone
 * the radio items of the header's title menu (opened here if it is closed). `selected` matches
 * `aria-selected` on a tab and `aria-checked` on a menu item. Call `closeLineSwitcher` after a
 * read-only check so the open menu does not cover the screen.
 */
export async function lineSwitcher(
  page: Page,
  name?: string | RegExp,
  options: { selected?: boolean } = {},
): Promise<Locator> {
  if (!isPhoneApp(page)) {
    return page.getByRole('tab', { name, selected: options.selected });
  }
  const items = page.getByRole('menuitemradio');
  if ((await items.count()) === 0) {
    await page.getByRole('button', { name: /: switch line or view$/ }).click();
    await expect(items.first()).toBeVisible();
  }
  return page.getByRole('menuitemradio', { name, checked: options.selected });
}

/** Opens `name` from the line switcher (a tab click, or a pick from the phone's title menu). */
export async function selectLine(page: Page, name: string | RegExp): Promise<void> {
  await (await lineSwitcher(page, name)).click();
}

/** Opens the Timeline view: a button on wide screens, a part of the Today tab on a phone. */
export async function openTimeline(page: Page): Promise<void> {
  if (isPhoneApp(page)) {
    // On a phone the Timeline is a part of the Today tab.
    await page
      .getByRole('navigation', { name: 'Sections' })
      .getByRole('button', { name: 'Today' })
      .click();
    await page.getByRole('radio', { name: 'Timeline' }).check({ force: true });
  } else {
    await page.getByRole('button', { name: 'Timeline' }).click();
  }
}

/** Closes the phone's title menu if it is open; does nothing on wide screens. */
export async function closeLineSwitcher(page: Page): Promise<void> {
  if (isPhoneApp(page) && (await page.getByRole('menuitemradio').count()) > 0) {
    await page.keyboard.press('Escape');
    await expect(page.getByRole('menuitemradio')).toHaveCount(0);
  }
}

/**
 * Moves a visit's timestamps back by `hours`, as if the day had happened earlier. Goes around the
 * visit triggers (replica role) because nothing in the product can write the past.
 */
export async function backdateVisit(queueId: string, hours: number): Promise<void> {
  const sql = postgres(ADMIN_DATABASE_URL, { max: 1, onnotice: () => {} });
  try {
    await sql.begin(async (tx) => {
      await tx`set local session_replication_role = replica`;
      await tx`update app.visits set joined_at = joined_at - make_interval(secs => ${hours * 3600}),
                 called_at = called_at - make_interval(secs => ${hours * 3600}),
                 serving_at = serving_at - make_interval(secs => ${hours * 3600}),
                 finished_at = finished_at - make_interval(secs => ${hours * 3600})
               where queue_id = ${queueId}`;
    });
  } finally {
    await sql.end();
  }
}

/** Makes a queue's serving visits look `minutes` older, as if service began earlier. */
export async function backdateServing(queueId: string, minutes: number): Promise<void> {
  const sql = postgres(ADMIN_DATABASE_URL, { max: 1, onnotice: () => {} });
  try {
    await sql.begin(async (tx) => {
      await tx`set local session_replication_role = replica`;
      await tx`update app.visits set serving_at = now() - make_interval(mins => ${minutes})
               where queue_id = ${queueId} and status = 'serving'`;
    });
  } finally {
    await sql.end();
  }
}

/**
 * An expected visit for an appointment due `minutes` from now (negative = already due). Returns its id, which is also its guest link token. The time is
 * kept inside the location's current calendar day (unless `clampToToday` is false), because the timeline only shows today: an hour
 * ahead at 23:30 local would otherwise land after midnight and drop off it.
 */
export async function expectedVisit(
  queueId: string,
  name: string,
  minutes: number,
  { clampToToday = true }: { clampToToday?: boolean } = {},
): Promise<string> {
  const id = randomUUID();
  const sql = postgres(ADMIN_DATABASE_URL, { max: 1, onnotice: () => {} });
  try {
    await sql.begin(async (tx) => {
      await tx`select private.set_actor('system', null)`;
      const [q] = await tx<{ ticket_prefix: string }[]>`
        select ticket_prefix from app.queues where id = ${queueId}`;
      const [loc] = await tx<
        { tz: string }[]
      >`select tz from app.locations where id = ${demo.locationId}`;
      const tz = loc!.tz;
      const [n] = await tx<{ next: number }[]>`
        select private.next_ticket(${queueId}, ${q!.ticket_prefix}, private.service_day(${demo.locationId})) as next`;
      await tx`insert into app.visits (id, org_id, location_id, queue_id, service_day, ticket_prefix, ticket_number,
                                       display_ticket, status, sort_key, guest_name, guest_token_hash, source,
                                       idempotency_key, scheduled_at)
               values (${id}, ${demo.orgId}, ${demo.locationId}, ${queueId},
                       private.service_day(${demo.locationId}), ${q!.ticket_prefix}, ${n!.next},
                       ${q!.ticket_prefix + String(n!.next).padStart(3, '0')}, 'expected', ${n!.next * 1024},
                       ${name}, private.token_hash(${id}), 'appointment', ${randomUUID()},
                       case when ${clampToToday} then
                         least(
                           greatest(
                             now() + ${minutes} * interval '1 minute',
                             date_trunc('day', now() at time zone ${tz}) at time zone ${tz}
                           ),
                           (date_trunc('day', now() at time zone ${tz}) + interval '1 day' - interval '1 second') at time zone ${tz}
                         )
                       else now() + ${minutes} * interval '1 minute' end)`;
    });
    return id;
  } finally {
    await sql.end();
  }
}

/**
 * Brings the due time of a queue's join-later visits forward and runs the activation tick, as if
 * the clock had reached it (the pg_cron job runs the same function every minute).
 */
export async function activateLaterVisits(queueId: string): Promise<void> {
  const sql = postgres(ADMIN_DATABASE_URL, { max: 1, onnotice: () => {} });
  try {
    await sql.begin(async (tx) => {
      await tx`set local session_replication_role = replica`;
      await tx`update app.visits set arrive_after = now() - interval '1 minute'
               where queue_id = ${queueId} and status = 'expected' and arrive_after is not null`;
    });
    await sql`select ops.activate_later_tick()`;
  } finally {
    await sql.end();
  }
}

/**
 * Runs a console row's overflow-menu item ("More actions for A-042" > "No-show"). Every row action
 * except the one main button lives there. `scope` is a page or one row; pass `ticket` when it
 * holds several rows.
 */
export async function pickRowAction(scope: Page | Locator, item: string, ticket?: string) {
  await scope
    .getByRole('button', { name: ticket ? `More actions for ${ticket}` : /^More actions for / })
    .click();
  await scope.getByRole('menuitem', { name: item, exact: true }).click();
}
