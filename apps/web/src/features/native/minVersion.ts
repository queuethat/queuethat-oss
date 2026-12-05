/** True when dotted version `have` is older than `min` ("1.2" is older than "1.10"). Unparsable: false. */
export function isOlder(have: string, min: string): boolean {
  const a = have.split('.').map(Number);
  const b = min.split('.').map(Number);
  if ([...a, ...b].some((n) => !Number.isInteger(n))) return false;
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const x = a[i] ?? 0;
    const y = b[i] ?? 0;
    if (x !== y) return x < y;
  }
  return false;
}
