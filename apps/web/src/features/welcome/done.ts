// "I've seen the welcome" is a per-person, per-browser convenience, not account data: the screen
// is skippable and can always be reopened from Help, so losing it costs one extra click.
const key = (userId: string) => `qm.welcome.done:${userId}`;

export function welcomeDone(userId: string): boolean {
  try {
    return window.localStorage.getItem(key(userId)) === '1';
  } catch {
    return false;
  }
}

export function markWelcomeDone(userId: string) {
  try {
    window.localStorage.setItem(key(userId), '1');
  } catch {
    // Private mode: the welcome simply won't be remembered.
  }
}
