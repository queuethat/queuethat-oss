/**
 * The only routes the native staff app opens (U5, #206). Guest links (I-10) stay in the browser;
 * setup and billing live on the web, so App Review never sees a price.
 */
const NATIVE_PREFIXES = ['/staff', '/auth'];

export function nativeAllows(pathname: string): boolean {
  return NATIVE_PREFIXES.some((p) => pathname === p || pathname.startsWith(`${p}/`));
}
