import type { ConsoleQueue, ConsoleVisit } from '../api.ts';

type Line = Pick<ConsoleQueue, 'id' | 'kind' | 'pullsFrom'>;

/** Whether the location runs per-person lines (M4): any provider or "Anyone available" line. */
export function hasLines(queues: readonly Line[]): boolean {
  return queues.some((q) => q.kind !== 'general');
}

/**
 * The lines a member works by default: the provider lines assigned to them (`queue_ids`) plus the
 * pool each pulls from. Empty when they have no provider line of their own (front desk).
 */
export function myLineIds(queues: readonly Line[], queueIds: readonly string[] | null): string[] {
  if (!queueIds) return [];
  const own = queues.filter((q) => q.kind === 'provider' && queueIds.includes(q.id));
  const ids = new Set(own.map((q) => q.id));
  for (const q of own) if (q.pullsFrom) ids.add(q.pullsFrom);
  return queues.filter((q) => ids.has(q.id)).map((q) => q.id);
}

/**
 * Guests Call next on `queue` can reach: its own waiting guests plus, for a provider line, the
 * pool's (`api.call_next` falls back to the pool once the line is empty). Only enables the
 * button; the database still picks who is called.
 */
export function callableCount(
  queue: Line,
  visits: readonly Pick<ConsoleVisit, 'queueId' | 'status'>[],
): number {
  return visits.filter(
    (v) => v.status === 'waiting' && (v.queueId === queue.id || v.queueId === queue.pullsFrom),
  ).length;
}

/**
 * The visits a line's tab lists: its own, plus, for a provider line, its pool's (#80). Call next
 * on a provider line reaches the pool once the line is empty, and the guest it calls stays in the
 * pool, so without them the tab would read "No one is waiting" while guests wait and hide who was
 * just called. Order is the location's `sort_key` order; the database still picks who is called.
 */
export function lineVisits<V extends Pick<ConsoleVisit, 'queueId'>>(
  queue: Pick<Line, 'id' | 'pullsFrom'> | undefined,
  visits: readonly V[],
): V[] {
  if (!queue) return [];
  return visits.filter(
    (v) => v.queueId === queue.id || (!!queue.pullsFrom && v.queueId === queue.pullsFrom),
  );
}

/**
 * Puts the waiting guests the database ranked first, in Call next's order, and leaves everyone else
 * where they were (called, serving and guests Call next would skip keep the database's order). The
 * ranks come from `api.get_call_order`; this never decides who is next.
 */
export function inCallOrder<V extends { id: string; status: string }>(
  visits: readonly V[],
  ranks: ReadonlyMap<string, number> | undefined,
): V[] {
  if (!ranks || ranks.size === 0) return [...visits];
  const ranked = visits
    .filter((v) => v.status === 'waiting' && ranks.has(v.id))
    .sort((a, b) => ranks.get(a.id)! - ranks.get(b.id)!);
  const rest = visits.filter((v) => !(v.status === 'waiting' && ranks.has(v.id)));
  // Waiting guests lead their section, so ranked ones go first among the waiting.
  const firstWaiting = rest.findIndex((v) => v.status === 'waiting');
  if (firstWaiting === -1) return [...rest, ...ranked];
  return [...rest.slice(0, firstWaiting), ...ranked, ...rest.slice(firstWaiting)];
}
