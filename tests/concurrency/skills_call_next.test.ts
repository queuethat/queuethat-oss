// #280 AC4: two staff calling "for me" across two lines at the same time never get the same guest,
// and a repeated key never calls a second one.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { callNext, connect, createWorld, join, type Sql } from './db';

let admin: Sql;

beforeAll(() => {
  admin = connect(2);
});

afterAll(async () => {
  await admin.end();
});

describe('call_next for_me', () => {
  it('two staff racing across two lines never double-call and every guest is called once', async () => {
    const world = await createWorld(admin);
    const [loc] = await admin<{ location_id: string }[]>`
      select location_id from app.queues where id = ${world.queueId}`;
    const second = randomUUID();
    await admin`insert into app.queues (id, org_id, location_id, name, ticket_prefix, join_rate_per_min)
                values (${second}, ${world.orgId}, ${loc!.location_id}, 'Second line', 'S', 10000)`;

    const guests = connect(20);
    try {
      await Promise.all([
        ...Array.from({ length: 15 }, () => join(guests, world.queueId)),
        ...Array.from({ length: 15 }, () => join(guests, second)),
      ]);
    } finally {
      await guests.end();
    }

    const callers = connect(12);
    try {
      const keys = Array.from({ length: 50 }, () => randomUUID());
      const calls = await Promise.all(
        // Each key is sent twice, by the same caller: the replay must return the same guest.
        [...keys, ...keys].map((key, i) => {
          const who = (i % keys.length) % 2;
          return callNext(
            callers,
            world.staff[who]!,
            world.queueId,
            world.counters[who]!,
            key,
            'for_me',
          );
        }),
      );
      const first = calls.slice(0, keys.length);
      const replay = calls.slice(keys.length);
      expect(replay).toEqual(first);
      const called = first.filter((id): id is string => id !== null);
      expect(new Set(called).size).toBe(called.length);

      const rows = await admin<{ call_count: number }[]>`
        select call_count from app.visits where org_id = ${world.orgId} and status = 'called'`;
      expect(rows).toHaveLength(30);
      expect(rows.every((r) => r.call_count === 1)).toBe(true);
    } finally {
      await callers.end();
    }
  });
});
