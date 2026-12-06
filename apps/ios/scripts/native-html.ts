export interface NativeEnv {
  VITE_SUPABASE_URL?: string | undefined;
  VITE_SUPABASE_ANON_KEY?: string | undefined;
  VITE_SENTRY_DSN?: string | undefined;
  VITE_AUTH_TURNSTILE_SITE_KEY?: string | undefined;
  VITE_PUBLIC_URL?: string | undefined;
}

const LOOPBACK = ['127.0.0.1', 'localhost', '[::1]'];
const TURNSTILE = 'https://challenges.cloudflare.com';

/** The API origin the app is built for: https, or plain http on loopback for a local stack. */
export function apiOrigin(env: NativeEnv): URL {
  if (!env.VITE_SUPABASE_URL || !env.VITE_SUPABASE_ANON_KEY) {
    throw new Error('VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY must be set for the iOS bundle.');
  }
  const url = new URL(env.VITE_SUPABASE_URL);
  const local = url.protocol === 'http:' && LOOPBACK.includes(url.hostname);
  if (url.protocol !== 'https:' && !local) {
    throw new Error(`VITE_SUPABASE_URL must be https (got ${url.origin}).`);
  }
  return url;
}

/** The bundled page's CSP: the API over https and wss, Sentry, the public site, and Turnstile when sign-in uses it. */
export function nativeCsp(env: NativeEnv): string {
  const api = apiOrigin(env);
  const ws = api.origin.replace(/^http/, 'ws');
  const sentry = env.VITE_SENTRY_DSN ? [new URL(env.VITE_SENTRY_DSN).origin] : [];
  const captcha = env.VITE_AUTH_TURNSTILE_SITE_KEY ? [TURNSTILE] : [];
  // The update-required check reads the public site's /version.json.
  const site = env.VITE_PUBLIC_URL ? [new URL(env.VITE_PUBLIC_URL).origin] : [];
  const list = (...sources: string[]) => sources.join(' ');
  return [
    "default-src 'self'",
    `script-src ${list("'self'", ...captcha)}`,
    ...(captcha.length ? [`frame-src ${list(...captcha)}`] : []),
    "style-src 'self'",
    `img-src ${list("'self'", 'data:', 'blob:', api.origin)}`,
    "font-src 'self'",
    `connect-src ${list("'self'", api.origin, ws, ...sentry, ...site)}`,
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
  ].join('; ');
}

/** Drops the self-host `/config.js` hook and pins the CSP in a meta tag, since no server sends headers. */
export function nativeIndexHtml(html: string, csp: string): string {
  const withoutConfig = html.replace(/\s*<script src="\/config\.js"><\/script>/, '');
  if (withoutConfig === html)
    throw new Error('index.html no longer loads /config.js; update this script.');
  const meta = `<meta http-equiv="Content-Security-Policy" content="${csp.replaceAll('"', '&quot;')}" />`;
  return withoutConfig.replace(
    /<meta charset="UTF-8" \/>/i,
    (charset) => `${charset}\n    ${meta}`,
  );
}
