/** Pull distance (after resistance) that reveals the search field and keeps it. */
export const SEARCH_AT = 56;
/** Pull distance that arms a refresh; releasing past it refetches the lists. */
export const REFRESH_AT = 112;
/** Finger travel before the gesture commits to a direction. */
const LOCK = 10;
/** The furthest the content follows the finger. */
const MAX = 160;

/**
 * One pull gesture. `tracking` waits for the finger to choose a direction; `pulling` follows a
 * downward drag; `ignored` is anything else (scrolled down, sideways, upward) until the finger lifts.
 */
export type PullState =
  | { kind: 'idle' }
  | { kind: 'tracking'; x: number; y: number }
  | { kind: 'pulling'; y: number; distance: number }
  | { kind: 'ignored' };

export type PullEvent =
  | { type: 'start'; x: number; y: number; atTop: boolean }
  | { type: 'move'; x: number; y: number }
  | { type: 'end' }
  | { type: 'cancel' };

export const IDLE: PullState = { kind: 'idle' };

/** Finger travel to on-screen distance: one to one at first, then heavier, never past MAX. */
export function resist(travel: number): number {
  if (travel <= 0) return 0;
  const easy = travel * 0.6;
  if (easy <= REFRESH_AT) return easy;
  return Math.min(MAX, REFRESH_AT + (easy - REFRESH_AT) * 0.4);
}

/** What a release at this distance would do. */
export function phaseOf(distance: number): 'none' | 'search' | 'refresh' {
  return distance >= REFRESH_AT ? 'refresh' : distance >= SEARCH_AT ? 'search' : 'none';
}

/**
 * The pull gesture as a pure step: state and event in, next state out. It only starts when the
 * page is at the top, and only becomes a pull when the first 10px of travel are mostly downward,
 * so ordinary scrolling and sideways row swipes never trigger it.
 */
export function pullStep(state: PullState, event: PullEvent): PullState {
  switch (event.type) {
    case 'start':
      return event.atTop ? { kind: 'tracking', x: event.x, y: event.y } : { kind: 'ignored' };
    case 'end':
    case 'cancel':
      return IDLE;
    case 'move': {
      if (state.kind === 'tracking') {
        const dx = event.x - state.x;
        const dy = event.y - state.y;
        if (Math.max(Math.abs(dx), Math.abs(dy)) < LOCK) return state;
        return dy > Math.abs(dx)
          ? { kind: 'pulling', y: state.y, distance: resist(dy) }
          : { kind: 'ignored' };
      }
      if (state.kind === 'pulling') return { ...state, distance: resist(event.y - state.y) };
      return state;
    }
  }
}

/** What lifting the finger in this state does: reveal search, refresh (which also reveals), or nothing. */
export function releaseOf(state: PullState): 'none' | 'search' | 'refresh' {
  return state.kind === 'pulling' ? phaseOf(state.distance) : 'none';
}
