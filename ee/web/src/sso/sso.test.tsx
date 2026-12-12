// SPDX-License-Identifier: LicenseRef-QueueThat-EE
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import i18next from '@app/lib/i18n.ts';
import sso from '../locales/en/sso.json';
import { SsoCallback } from './SsoCallback.tsx';
import { SsoPage } from './SsoPage.tsx';
import { SsoSignIn } from './SsoSignIn.tsx';

const rpc = vi.fn();
const invoke = vi.fn();
const verifyOtp = vi.fn();
const navigate = vi.fn();
vi.mock('@app/lib/supabase.ts', () => ({
  supabase: {
    rpc: (...a: unknown[]) => rpc(...a),
    functions: { invoke: (...a: unknown[]) => invoke(...a) },
    auth: { verifyOtp: (...a: unknown[]) => verifyOtp(...a) },
  },
}));
vi.mock('@app/lib/config.ts', () => ({
  appConfig: () => ({ supabaseUrl: 'https://api.example.test' }),
}));
vi.mock('@tanstack/react-router', () => ({
  useNavigate: () => navigate,
  Link: ({ children }: { children: React.ReactNode }) => <a href="/auth/sign-in">{children}</a>,
}));
vi.mock('@app/features/auth/AuthForm.tsx', () => ({
  AuthCard: ({
    title,
    error,
    children,
  }: {
    title: string;
    error?: string;
    children: React.ReactNode;
  }) => (
    <main>
      <h1>{title}</h1>
      <p role="alert">{error}</p>
      {children}
    </main>
  ),
}));
let role = 'owner';
vi.mock('@app/features/auth/current.ts', () => ({
  useCurrentOrg: () => ({ id: 'org-1', name: 'Uni', role }),
}));

const wrap = (node: React.ReactNode) =>
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      {node}
    </QueryClientProvider>,
  );
const settings = (over: Record<string, unknown> = {}) => ({
  connection: {
    issuer: 'https://idp.example.test',
    client_id: 'cid',
    has_secret: true,
    status: 'active',
    jit_enabled: true,
    default_role: 'staff',
    enforced: false,
    tested_at: null,
    allow_unverified_email: false,
  },
  domains: [
    {
      domain: 'uni.test',
      verified: false,
      txt_name: '_queuethat-sso.uni.test',
      txt_value: 'queuethat-sso=tok',
    },
  ],
  ...over,
});

beforeAll(() => {
  i18next.addResourceBundle('en', 'sso', sso, true, true);
});
beforeEach(() => {
  rpc.mockReset().mockImplementation(async (name: string) => ({
    data: name === 'sso_settings' ? settings() : settings(),
    error: null,
  }));
  invoke.mockReset();
  verifyOtp.mockReset().mockResolvedValue({ error: null });
  navigate.mockReset();
  role = 'owner';
});
afterEach(() => {
  cleanup();
  window.history.replaceState(null, '', '/');
});

describe('sign-in button', () => {
  it('starts the sign-in for the typed address', async () => {
    const assign = vi.fn();
    vi.spyOn(window, 'location', 'get').mockReturnValue({
      ...window.location,
      assign,
    } as unknown as Location);
    render(<SsoSignIn getEmail={() => 'ann@uni.test'} />);
    await userEvent.click(await screen.findByRole('button', { name: sso.signIn.button }));
    expect(assign).toHaveBeenCalledWith(
      'https://api.example.test/functions/v1/sso-oidc/start?email=ann%40uni.test',
    );
    vi.restoreAllMocks();
  });
  it('does nothing without a valid address', async () => {
    const assign = vi.fn();
    vi.spyOn(window, 'location', 'get').mockReturnValue({
      ...window.location,
      assign,
    } as unknown as Location);
    render(<SsoSignIn getEmail={() => null} />);
    await userEvent.click(await screen.findByRole('button', { name: sso.signIn.button }));
    expect(assign).not.toHaveBeenCalled();
    vi.restoreAllMocks();
  });
});

describe('callback', () => {
  it('exchanges the token, clears it from the address bar and continues', async () => {
    window.history.replaceState(null, '', '/auth/sso#token_hash=abc123&type=magiclink');
    render(<SsoCallback next="/staff" />);
    await waitFor(() => expect(navigate).toHaveBeenCalledWith({ to: '/staff', replace: true }));
    expect(verifyOtp).toHaveBeenCalledWith({ token_hash: 'abc123', type: 'magiclink' });
    expect(window.location.hash).toBe('');
  });
  it('says what went wrong for a code from the closed list', async () => {
    window.history.replaceState(null, '', '/auth/sso?error=domain_not_verified');
    render(<SsoCallback next="/staff" />);
    expect(await screen.findByText(sso.errors.domain_not_verified)).toBeTruthy();
    expect(verifyOtp).not.toHaveBeenCalled();
  });
  it('treats an unknown code or a missing token as a plain failure', async () => {
    window.history.replaceState(null, '', '/auth/sso?error=<script>');
    const view = render(<SsoCallback next="/staff" />);
    expect(await screen.findByText(sso.errors.failed)).toBeTruthy();
    view.unmount();
    window.history.replaceState(null, '', '/auth/sso');
    render(<SsoCallback next="/staff" />);
    expect(await screen.findByText(sso.errors.failed)).toBeTruthy();
    expect(verifyOtp).not.toHaveBeenCalled();
  });
  it('reports a token the server refuses', async () => {
    verifyOtp.mockResolvedValue({ error: new Error('expired') });
    window.history.replaceState(null, '', '/auth/sso#token_hash=abc&type=magiclink');
    render(<SsoCallback next="/staff" />);
    expect(await screen.findByText(sso.errors.token_invalid)).toBeTruthy();
    expect(navigate).not.toHaveBeenCalled();
  });
});

describe('setup page', () => {
  it('shows the connection and the TXT record, and never the secret', async () => {
    wrap(<SsoPage />);
    expect(await screen.findByDisplayValue('https://idp.example.test')).toBeTruthy();
    expect(screen.getByText(/_queuethat-sso.uni.test TXT queuethat-sso=tok/)).toBeTruthy();
    expect(screen.getByTestId('sso-redirect').textContent).toBe(
      'https://api.example.test/functions/v1/sso-oidc/callback',
    );
    expect(screen.getByLabelText(sso.connection.clientSecret)).toHaveProperty('value', '');
  });
  it('lets an owner add a domain and check it', async () => {
    invoke.mockResolvedValue({ data: { verified: false }, error: null });
    wrap(<SsoPage />);
    await userEvent.type(await screen.findByLabelText(sso.domains.add), 'other.test');
    await userEvent.click(screen.getByRole('button', { name: sso.domains.addButton }));
    await waitFor(() =>
      expect(rpc).toHaveBeenCalledWith('add_sso_domain', {
        p_org_id: 'org-1',
        p_domain: 'other.test',
      }),
    );
    await userEvent.click(screen.getAllByRole('button', { name: sso.domains.check })[0]!);
    await waitFor(() =>
      expect(invoke).toHaveBeenCalledWith('sso-oidc/verify-domain', {
        body: { org_id: 'org-1', domain: 'uni.test' },
      }),
    );
    expect(await screen.findByText(sso.errors.not_verified_yet)).toBeTruthy();
  });
  it('keeps enforcement off until a test sign-in and a verified domain exist', async () => {
    wrap(<SsoPage />);
    const toggle = await screen.findByLabelText(sso.enforce.label);
    expect(toggle).toHaveProperty('disabled', true);
    expect(screen.getByText(sso.enforce.notReady)).toBeTruthy();
  });
  it('lets an owner require single sign-on once it is tested', async () => {
    const ready = settings({
      domains: [{ domain: 'uni.test', verified: true, txt_name: 'x', txt_value: 'y' }],
    });
    (ready.connection as { tested_at: string | null }).tested_at = '2026-12-12T10:00:00Z';
    rpc.mockImplementation(async () => ({ data: ready, error: null }));
    wrap(<SsoPage />);
    await userEvent.click(await screen.findByLabelText(sso.enforce.label));
    await waitFor(() =>
      expect(rpc).toHaveBeenCalledWith('set_sso_enforced', { p_org_id: 'org-1', p_enforced: true }),
    );
  });
  it('is read-only for an admin', async () => {
    role = 'admin';
    wrap(<SsoPage />);
    await screen.findByDisplayValue('https://idp.example.test');
    expect(screen.queryByRole('button', { name: sso.connection.save })).toBeNull();
    expect(screen.queryByRole('button', { name: sso.domains.addButton })).toBeNull();
  });
});
