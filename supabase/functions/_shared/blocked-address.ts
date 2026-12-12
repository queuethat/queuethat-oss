// Addresses a server must never call on behalf of a tenant (webhook targets, single sign-on providers).

/** True for loopback, private, link-local, unique-local, multicast, reserved and metadata addresses. */
export function isBlockedAddress(ip: string): boolean {
  const v4 = ip.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (v4) {
    const [a, b] = [Number(v4[1]), Number(v4[2])];
    return a === 0 || a === 10 || a === 127 || a >= 224 || (a === 100 && b >= 64 && b <= 127) ||
      (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) ||
      (a === 192 && b === 0) || (a === 198 && (b === 18 || b === 19)) ||
      (a === 198 && b === 51 && Number(v4[3]) === 100) || (a === 203 && b === 0 && Number(v4[3]) === 113);
  }
  const v6 = ip.toLowerCase();
  const mapped = v6.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
  if (mapped) return isBlockedAddress(mapped[1]!);
  const hexMapped = v6.match(/^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
  if (hexMapped) {
    const hi = parseInt(hexMapped[1]!, 16);
    const lo = parseInt(hexMapped[2]!, 16);
    return isBlockedAddress(`${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`);
  }
  // 6to4 (2002:AABB:CCDD::) and IPv4-compatible (::AABB:CCDD) carry an IPv4 address: test it.
  const sixToFour = v6.match(/^2002:([0-9a-f]{1,4}):([0-9a-f]{1,4})(:|$)/);
  if (sixToFour) {
    const hi = parseInt(sixToFour[1]!, 16);
    const lo = parseInt(sixToFour[2]!, 16);
    return isBlockedAddress(`${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`);
  }
  const compat = v6.match(/^::([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
  if (compat) return true;
  if (!v6.includes(':')) return true; // not an address we understand
  return v6 === '::' || v6 === '::1' || /^f[cd]/.test(v6) || /^fe[89abcdef]/.test(v6) || /^ff/.test(v6) ||
    v6.startsWith('2001:db8') || /^2001:0{0,3}:/.test(v6) || v6.startsWith('64:ff9b:1:') || v6.startsWith('64:ff9b') || v6.startsWith('::ffff:0:');
}
