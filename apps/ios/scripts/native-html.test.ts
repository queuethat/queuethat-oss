import { describe, expect, it } from 'vitest';
import { apiOrigin, nativeCsp, nativeIndexHtml } from './native-html.ts';

const cloud = { VITE_SUPABASE_URL: 'https://abc.supabase.co', VITE_SUPABASE_ANON_KEY: 'anon' };

describe('apiOrigin', () => {
  it('needs the URL and the anon key', () => {
    expect(() => apiOrigin({ VITE_SUPABASE_URL: 'https://abc.supabase.co' })).toThrow(
      /must be set/,
    );
  });

  it('refuses plain http off loopback', () => {
    expect(() => apiOrigin({ ...cloud, VITE_SUPABASE_URL: 'http://api.example.com' })).toThrow(
      /https/,
    );
  });

  it('allows the local stack for simulator work', () => {
    expect(apiOrigin({ ...cloud, VITE_SUPABASE_URL: 'http://127.0.0.1:55321' }).origin).toBe(
      'http://127.0.0.1:55321',
    );
  });
});

describe('nativeCsp', () => {
  it('connects to the API, its Realtime socket and Sentry only', () => {
    const csp = nativeCsp({ ...cloud, VITE_SENTRY_DSN: 'https://key@o1.ingest.sentry.io/2' });
    expect(csp).toContain(
      "connect-src 'self' https://abc.supabase.co wss://abc.supabase.co https://o1.ingest.sentry.io",
    );
    expect(csp).toContain("script-src 'self';");
    expect(csp).not.toContain('frame-src');
    expect(csp).not.toContain('stripe');
  });

  it('lets the update check read the public site', () => {
    const csp = nativeCsp({ ...cloud, VITE_PUBLIC_URL: 'https://queue.example.com/' });
    expect(csp).toMatch(/connect-src [^;]* https:\/\/queue\.example\.com;/);
  });

  it('allows Turnstile when sign-in needs a CAPTCHA', () => {
    const csp = nativeCsp({ ...cloud, VITE_AUTH_TURNSTILE_SITE_KEY: 'site' });
    expect(csp).toContain("script-src 'self' https://challenges.cloudflare.com");
    expect(csp).toContain('frame-src https://challenges.cloudflare.com');
  });
});

describe('nativeIndexHtml', () => {
  const html = `<head>\n    <meta charset="UTF-8" />\n  </head><body>\n    <script src="/config.js"></script>\n    <script type="module" src="/assets/index.js"></script></body>`;

  it('removes the runtime config script and adds the CSP after the charset', () => {
    const out = nativeIndexHtml(html, "default-src 'self'");
    expect(out).not.toContain('config.js');
    expect(out).toContain(
      `<meta charset="UTF-8" />\n    <meta http-equiv="Content-Security-Policy" content="default-src 'self'" />`,
    );
    expect(out).toContain('/assets/index.js');
  });

  it('fails loudly when the web page changes shape', () => {
    expect(() => nativeIndexHtml('<head></head>', '')).toThrow(/config\.js/);
  });
});
