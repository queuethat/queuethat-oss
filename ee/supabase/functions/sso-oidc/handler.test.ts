// SPDX-License-Identifier: LicenseRef-QueueThat-EE
import { assert, assertEquals, assertRejects } from 'jsr:@std/assert@1';
import { SignJWT, exportJWK, generateKeyPair } from 'jose';
import { DbError, createSsoHandler, pkce, type Completion, type SsoDeps } from './handler.ts';
import { createSafeFetch } from './safe-fetch.ts';

const ISSUER = 'https://idp.example.test';
const CLIENT = 'client-1';
const ORG = '11111111-1111-4111-8111-111111111111';
const APP = 'https://app.example.test';
const REDIRECT = 'https://api.example.test/functions/v1/sso-oidc/callback';

const { privateKey, publicKey } = await generateKeyPair('RS256');
const other = await generateKeyPair('RS256');
const jwk = { ...(await exportJWK(publicKey)), kid: 'k1', alg: 'RS256', use: 'sig' };

interface World {
  deps: SsoDeps;
  calls: { txt: string[]; createUser: string[]; complete: unknown[]; token: { form: URLSearchParams; headers: Record<string, string> }[] };
  claims: Record<string, unknown>;
  sign(over?: { key?: CryptoKey; kid?: string; alg?: string; exp?: string | number }): Promise<string>;
  discovery: Record<string, unknown>;
  tokenStatus: { value: number };
  complete: { fn: () => Promise<Completion> };
  limited: { value: boolean };
  txt: { values: string[] };
}

function world(): World {
  const states = new Map<string, { org_id: string; nonce: string; binding: string }>();
  const bindings = new Map<string, boolean>();
  let lastBinding = '';
  const claims: Record<string, unknown> = { sub: 'sub-1', email: 'Ann@Uni.Test', email_verified: true };
  const txt = { values: ['queuethat-sso=tok'] };
  const calls: World['calls'] = { txt: [], createUser: [], complete: [], token: [] };
  const discovery: Record<string, unknown> = {
    issuer: ISSUER, authorization_endpoint: `${ISSUER}/authorize`, token_endpoint: `${ISSUER}/token`, jwks_uri: `${ISSUER}/jwks`,
    code_challenge_methods_supported: ['S256'],
  };
  const tokenStatus = { value: 200 };
  const limited = { value: false };
  const complete = { fn: async (): Promise<Completion> => ({ status: 'ok', user_id: 'u1', email: 'ann@uni.test', role: 'staff', created_membership: false }) };
  let lastNonce = '';
  const w = {
    calls, claims, discovery, txt, tokenStatus, limited, complete,
    async sign(over: { key?: CryptoKey; kid?: string; alg?: string; exp?: string | number } = {}) {
      return await new SignJWT({ ...claims, nonce: (claims.nonce as string | undefined) ?? lastNonce })
        .setProtectedHeader({ alg: over.alg ?? 'RS256', kid: over.kid ?? 'k1' })
        .setIssuer((claims.iss as string | undefined) ?? ISSUER).setAudience((claims.aud as string | undefined) ?? CLIENT)
        .setIssuedAt().setExpirationTime(over.exp ?? '5m').sign(over.key ?? privateKey);
    },
  } as unknown as World;
  w.deps = {
    appUrl: APP, redirectUri: REDIRECT, pkceKey: 'pkce-key', cookieName: '__Host-sso',
    async getJson(url) {
      if (url === `${ISSUER}/.well-known/openid-configuration`) return discovery;
      if (url === `${ISSUER}/jwks`) return { keys: [jwk] };
      throw new Error('unexpected ' + url);
    },
    async postForm(_url, form, headers) {
      calls.token.push({ form, headers });
      return { status: tokenStatus.value, body: { id_token: await w.sign() } };
    },
    async find(domain, orgId) {
      if (domain === 'uni.test' || orgId === ORG) return { org_id: ORG, issuer: ISSUER, client_id: CLIENT, client_secret: 's e/c' };
      return null;
    },
    async begin(orgId, binding) {
      bindings.set(lastBinding = binding, true);
      const state = crypto.randomUUID().replaceAll('-', '') + crypto.randomUUID().replaceAll('-', '').slice(0, 16);
      lastNonce = 'nonce-' + state.slice(0, 8);
      states.set(state, { org_id: orgId, nonce: lastNonce, binding });
      return { state, nonce: lastNonce };
    },
    async takeState(state, binding) {
      const s = states.get(state) ?? null;
      states.delete(state);
      return s ? { org_id: s.org_id, nonce: s.binding === binding ? s.nonce : null } : null;
    },
    async complete(a) { calls.complete.push(a); return await complete.fn(); },
    async createUser(email) { calls.createUser.push(email); return 'new-user'; },
    async magicToken(email) { return 'hash-for-' + email; },
    async ownerClaims(jwt, orgId) {
      if (jwt !== 'owner-jwt') throw new DbError('P0001 permission_denied');
      if (orgId !== ORG) throw new DbError('P0001 not_found');
    },
    async lookupTxt(name) { calls.txt.push(name); return txt.values; },
    async verifyDomain(_o, _d, values) { return values.includes('queuethat-sso=tok'); },
    async hit() { return !limited.value; },
    async clientKey() { return 'net'; },
  };
  return w;
}

const jar = { value: '' };
const get = (h: (r: Request) => Promise<Response>, path: string) =>
  h(new Request(`https://api.example.test/functions/v1/sso-oidc/${path}`, { headers: jar.value ? { cookie: `__Host-sso=${jar.value}` } : {} }));
const loc = (r: Response) => r.headers.get('location') ?? '';

async function begin(w: World, h: (r: Request) => Promise<Response>) {
  jar.value = '';
  const res = await get(h, 'start?email=ann%40uni.test');
  assertEquals(res.status, 302);
  jar.value = /__Host-sso=([0-9a-f]+)/.exec(res.headers.get('set-cookie') ?? '')?.[1] ?? '';
  const url = new URL(loc(res));
  return { url, state: url.searchParams.get('state')! };
}

Deno.test('start redirects to the provider with PKCE, state, nonce and the login hint', async () => {
  const w = world();
  const { url, state } = await begin(w, createSsoHandler(w.deps));
  assertEquals(url.origin + url.pathname, `${ISSUER}/authorize`);
  assertEquals(url.searchParams.get('response_type'), 'code');
  assertEquals(url.searchParams.get('client_id'), CLIENT);
  assertEquals(url.searchParams.get('redirect_uri'), REDIRECT);
  assertEquals(url.searchParams.get('code_challenge_method'), 'S256');
  assertEquals(url.searchParams.get('code_challenge'), (await pkce('pkce-key', state)).challenge);
  assert(url.searchParams.get('nonce'));
});

Deno.test('callback happy path: code exchange with PKCE and a basic auth header, then a fragment hand-off', async () => {
  const w = world();
  const h = createSsoHandler(w.deps);
  const { url, state } = await begin(w, h);
  const res = await get(h, `callback?code=abc&state=${state}`);
  assertEquals(res.status, 302);
  assertEquals(loc(res), `${APP}/auth/sso#token_hash=hash-for-ann%40uni.test&type=magiclink`);
  assertEquals(res.headers.get('cache-control'), 'no-store');
  assertEquals(res.headers.get('referrer-policy'), 'no-referrer');
  const t = w.calls.token[0]!;
  assertEquals(t.form.get('grant_type'), 'authorization_code');
  assertEquals(t.form.get('code'), 'abc');
  assertEquals(t.form.get('code_verifier'), (await pkce('pkce-key', state)).verifier);
  assertEquals(t.form.get('client_secret'), null);
  assertEquals(t.headers.Authorization, `Basic ${btoa(`${CLIENT}:${encodeURIComponent('s e/c')}`)}`);
  assertEquals((w.calls.complete[0] as { subject: string; email: string }).subject, 'sub-1');
  assert(url.searchParams.get('state'));
});

Deno.test('a provider that only supports client_secret_post gets the secret in the form', async () => {
  const w = world();
  w.discovery.token_endpoint_auth_methods_supported = ['client_secret_post'];
  const h = createSsoHandler(w.deps);
  const { state } = await begin(w, h);
  await get(h, `callback?code=abc&state=${state}`);
  assertEquals(w.calls.token[0]!.form.get('client_secret'), 's e/c');
  assertEquals(w.calls.token[0]!.headers.Authorization, undefined);
});

Deno.test('a state works once, and a malformed or unknown state is refused', async () => {
  const w = world();
  const h = createSsoHandler(w.deps);
  const { state } = await begin(w, h);
  assert(loc(await get(h, `callback?code=abc&state=${state}`)).includes('#token_hash='));
  assertEquals(loc(await get(h, `callback?code=abc&state=${state}`)), `${APP}/auth/sso?error=invalid_state`);
  assertEquals(loc(await get(h, 'callback?code=abc&state=zzz')), `${APP}/auth/sso?error=invalid_state`);
  assertEquals(loc(await get(h, 'callback?code=abc')), `${APP}/auth/sso?error=invalid_state`);
});

Deno.test('a provider error consumes the state and is not echoed', async () => {
  const w = world();
  const h = createSsoHandler(w.deps);
  const { state } = await begin(w, h);
  assertEquals(loc(await get(h, `callback?error=access_denied&error_description=secret&state=${state}`)), `${APP}/auth/sso?error=provider_denied`);
  assertEquals(loc(await get(h, `callback?code=abc&state=${state}`)), `${APP}/auth/sso?error=invalid_state`);
});

async function refused(mutate: (w: World) => void | Promise<void>, expected = 'token_invalid') {
  const w = world();
  const h = createSsoHandler(w.deps);
  const { state } = await begin(w, h);
  await mutate(w);
  const to = loc(await get(h, `callback?code=abc&state=${state}`));
  assertEquals(to, `${APP}/auth/sso?error=${expected}`);
  assertEquals(w.calls.complete.length, 0, 'the database is never asked');
  assertEquals(w.calls.createUser.length, 0, 'no user is created');
}

Deno.test('ID tokens that must be refused', async (t) => {
  await t.step('wrong nonce', () => refused((w) => { w.claims.nonce = 'other'; }));
  await t.step('wrong audience', () => refused((w) => { w.claims.aud = 'someone-else'; }));
  await t.step('wrong issuer', () => refused((w) => { w.claims.iss = 'https://evil.example.test'; }));
  await t.step('expired', () => refused((w) => {
    const sign = w.sign.bind(w);
    w.sign = () => sign({ exp: Math.floor(Date.now() / 1000) - 3600 });
  }));
  await t.step('signed by a key that is not in the key set', () => refused((w) => {
    const sign = w.sign.bind(w);
    w.sign = () => sign({ key: other.privateKey });
  }));
  await t.step('unknown kid', () => refused((w) => {
    const sign = w.sign.bind(w);
    w.sign = () => sign({ kid: 'nope' });
  }));
  await t.step('alg none', () => refused((w) => {
    const b = (o: unknown) => btoa(JSON.stringify(o)).replace(/=+$/, '');
    w.sign = async () => `${b({ alg: 'none', kid: 'k1' })}.${b({ iss: ISSUER, aud: CLIENT, sub: 's', nonce: 'x', exp: 9999999999, iat: 1, email: 'ann@uni.test' })}.`;
  }));
  await t.step('HS256 with the public key as secret', () => refused((w) => {
    w.sign = async () => await new SignJWT({ sub: 's', email: 'ann@uni.test' }).setProtectedHeader({ alg: 'HS256', kid: 'k1' })
      .setIssuer(ISSUER).setAudience(CLIENT).setIssuedAt().setExpirationTime('5m').sign(new TextEncoder().encode(JSON.stringify(jwk)));
  }));
  await t.step('a token endpoint error (a reused code)', () => refused((w) => { w.tokenStatus.value = 400; }));
  await t.step('several audiences without our azp', () => refused((w) => { w.claims.aud = [CLIENT, 'other']; }, 'token_invalid'));
});

Deno.test('claims and database refusals map to the closed error list', async (t) => {
  await t.step('no email', () => refused((w) => { delete w.claims.email; }, 'email_missing'));
  await t.step('a malformed email', () => refused((w) => { w.claims.email = 'not-an-email'; }, 'email_missing'));
  for (const [sql, code] of [['domain_not_verified', 'domain_not_verified'], ['email_not_verified', 'email_not_verified'], ['not_a_member', 'not_a_member'],
    ['operator_forbidden', 'not_allowed'], ['identity_mismatch', 'identity_mismatch'], ['org_suspended', 'org_suspended'], ['sso_not_available', 'no_sso']]) {
    await t.step(sql, async () => {
      const w = world();
      w.complete.fn = async () => { throw new DbError(`P0001 ${sql}`); };
      const h = createSsoHandler(w.deps);
      const { state } = await begin(w, h);
      assertEquals(loc(await get(h, `callback?code=abc&state=${state}`)), `${APP}/auth/sso?error=${code}`);
      assertEquals(w.calls.createUser.length, 0);
    });
  }
});

Deno.test('an unknown account is created only after the database accepted the address, then asked again', async () => {
  const w = world();
  const answers: Completion[] = [{ status: 'create_user' }, { status: 'ok', user_id: 'new-user', email: 'ann@uni.test', role: 'staff', created_membership: true }];
  w.complete.fn = async () => answers.shift()!;
  const h = createSsoHandler(w.deps);
  const { state } = await begin(w, h);
  assert(loc(await get(h, `callback?code=abc&state=${state}`)).includes('#token_hash='));
  assertEquals(w.calls.createUser, ['ann@uni.test']);
  assertEquals((w.calls.complete[1] as { newUserId: string }).newUserId, 'new-user');
});

Deno.test('email_verified false is passed on; strings are understood', async () => {
  const w = world();
  w.claims.email_verified = 'false';
  const h = createSsoHandler(w.deps);
  const { state } = await begin(w, h);
  await get(h, `callback?code=abc&state=${state}`);
  assertEquals((w.calls.complete[0] as { emailVerified: boolean | null }).emailVerified, false);
});

Deno.test('unknown domain, unknown org and a bad address all look the same; a broken provider is reported', async () => {
  const w = world();
  const h = createSsoHandler(w.deps);
  const same = `${APP}/auth/sso?error=no_sso`;
  assertEquals(loc(await get(h, 'start?email=x%40nowhere.test')), same);
  assertEquals(loc(await get(h, 'start?org=22222222-2222-4222-8222-222222222222')), same);
  assertEquals(loc(await get(h, 'start?org=not-a-uuid')), same);
  assertEquals(loc(await get(h, 'start?email=nonsense')), same);
  assertEquals(loc(await get(h, 'start')), same);
  w.discovery.issuer = 'https://evil.example.test';
  assertEquals(loc(await get(h, 'start?email=ann%40uni.test')), `${APP}/auth/sso?error=provider_unavailable`);
  w.discovery.issuer = ISSUER;
  w.discovery.code_challenge_methods_supported = ['plain'];
  assertEquals(loc(await get(h, 'start?email=ann%40uni.test')), `${APP}/auth/sso?error=provider_unavailable`);
});

Deno.test('rate limiting, methods and paths', async () => {
  const w = world();
  const h = createSsoHandler(w.deps);
  w.limited.value = true;
  assertEquals(loc(await get(h, 'start?email=ann%40uni.test')), `${APP}/auth/sso?error=rate_limited`);
  assertEquals(loc(await get(h, 'callback?code=a&state=b')), `${APP}/auth/sso?error=rate_limited`);
  assertEquals((await h(new Request('https://x.test/sso-oidc/start', { method: 'POST' }))).status, 405);
  assertEquals((await get(h, 'elsewhere')).status, 404);
});

Deno.test('no error redirect carries an email, a code or a secret', async () => {
  const w = world();
  w.complete.fn = async () => { throw new DbError('domain_not_verified ann@uni.test'); };
  const h = createSsoHandler(w.deps);
  const { state } = await begin(w, h);
  const to = loc(await get(h, `callback?code=SECRETCODE&state=${state}`));
  assert(!/ann|SECRETCODE|s%20e/.test(to));
});

Deno.test('safe fetch: https only, public addresses only, no redirects, capped bodies', async () => {
  const resolve = async (host: string) => (host === 'private.test' ? ['10.0.0.5'] : ['93.184.216.34']);
  const fake = (res: () => Response) => (() => Promise.resolve(res())) as unknown as typeof fetch;
  const ok = createSafeFetch({ allowInsecureLocal: false, resolve, fetch: fake(() => Response.json({ a: 1 })) });
  assertEquals(await ok.getJson('https://idp.example.test/x'), { a: 1 });
  await assertRejects(() => ok.getJson('http://idp.example.test/x'), Error, 'not_https');
  await assertRejects(() => ok.getJson('https://private.test/x'), Error, 'blocked_address');
  await assertRejects(() => ok.getJson('https://127.0.0.1/x'), Error, 'blocked_address');
  await assertRejects(() => ok.getJson('https://[::1]/x'), Error, 'blocked_address');
  await assertRejects(() => ok.getJson('https://u:p@idp.example.test/x'), Error, 'bad_url');
  await assertRejects(() => ok.getJson('http://localhost:9/x'), Error, 'not_https');
  const redirect = createSafeFetch({ allowInsecureLocal: false, resolve, fetch: fake(() => new Response(null, { status: 302, headers: { Location: 'http://10.0.0.1/' } })) });
  await assertRejects(() => redirect.getJson('https://idp.example.test/x'), Error, 'http_302');
  const big = createSafeFetch({ allowInsecureLocal: false, resolve, fetch: fake(() => new Response('x'.repeat(300_000))) });
  await assertRejects(() => big.getJson('https://idp.example.test/x'), Error, 'too_large');
  const local = createSafeFetch({ allowInsecureLocal: true, resolve, fetch: fake(() => Response.json({ ok: true })) });
  assertEquals(await local.getJson('http://localhost:54999/x'), { ok: true });
});

Deno.test('the sign-in is bound to the browser that started it', async () => {
  const w = world();
  const h = createSsoHandler(w.deps);
  const start = await get(h, 'start?email=ann%40uni.test');
  const cookie = start.headers.get('set-cookie') ?? '';
  assert(/^__Host-sso=[0-9a-f]{64}; Path=\/; Max-Age=600; HttpOnly; SameSite=Lax; Secure$/.test(cookie), cookie);
  const state = new URL(loc(start)).searchParams.get('state')!;
  jar.value = 'cookie-of-another-browser';
  assertEquals(loc(await get(h, `callback?code=abc&state=${state}`)), `${APP}/auth/sso?error=invalid_state`);
  jar.value = '';
  assertEquals(loc(await get(h, `callback?code=abc&state=${state}`)), `${APP}/auth/sso?error=invalid_state`);
  assertEquals(w.calls.complete.length, 0);
});

Deno.test('an authorization endpoint on another domain is never redirected to', async () => {
  const w = world();
  w.discovery.authorization_endpoint = 'https://phish.example/login';
  assertEquals(loc(await get(createSsoHandler(w.deps), 'start?org=' + ORG)), `${APP}/auth/sso?error=provider_unavailable`);
  w.discovery.authorization_endpoint = 'http://idp.example.test/authorize';
  assertEquals(loc(await get(createSsoHandler(w.deps), 'start?org=' + ORG)), `${APP}/auth/sso?error=provider_unavailable`);
  w.discovery.authorization_endpoint = 'https://login.idp.example.test/authorize';
  assert(loc(await get(createSsoHandler(w.deps), 'start?org=' + ORG)).startsWith('https://login.idp.example.test/authorize'));
});

Deno.test('only the email claim names the user, ASCII only', async (t) => {
  await t.step('preferred_username is not used', () => refused((w) => { delete w.claims.email; w.claims.preferred_username = 'ann@uni.test'; }, 'email_missing'));
  await t.step('a lookalike letter is refused', () => refused((w) => { w.claims.email = 'ann@K\u212Aouni.test'; }, 'email_missing'));
});

const post = (h: (r: Request) => Promise<Response>, body: unknown, auth = 'Bearer owner-jwt') =>
  h(new Request('https://api.example.test/functions/v1/sso-oidc/verify-domain', { method: 'POST', headers: { Authorization: auth }, body: JSON.stringify(body) }));

Deno.test('verify-domain: the owner triggers a DNS check; the database decides', async () => {
  const w = world();
  const h = createSsoHandler(w.deps);
  const ok = await post(h, { org_id: ORG, domain: 'Uni.Test' });
  assertEquals(await ok.json(), { verified: true });
  assertEquals(w.calls.txt, ['_queuethat-sso.uni.test']);
  w.txt.values = ['something else'];
  assertEquals(await (await post(h, { org_id: ORG, domain: 'uni.test' })).json(), { verified: false });
  w.txt.values = [];
  assertEquals(await (await post(h, { org_id: ORG, domain: 'uni.test' })).json(), { verified: false });
});

Deno.test('verify-domain: refusals', async () => {
  const w = world();
  const h = createSsoHandler(w.deps);
  assertEquals((await post(h, { org_id: ORG, domain: 'uni.test' }, 'x')).status, 401);
  assertEquals((await post(h, { org_id: ORG, domain: 'uni.test' }, 'Bearer not-owner')).status, 403);
  assertEquals((await post(h, { org_id: '22222222-2222-4222-8222-222222222222', domain: 'uni.test' })).status, 404);
  assertEquals((await post(h, { org_id: ORG, domain: 'not a domain' })).status, 400);
  assertEquals((await post(h, { org_id: 'x', domain: 'uni.test' })).status, 400);
  assertEquals(w.calls.txt.length, 0, 'DNS is only asked after the owner check');
  w.limited.value = true;
  assertEquals((await post(h, { org_id: ORG, domain: 'uni.test' })).status, 429);
  assertEquals((await h(new Request('https://x.test/sso-oidc/verify-domain', { method: 'OPTIONS' }))).status, 204);
});
