import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { loadNamespaces } from '../../../lib/i18n.ts';
import { FinderPage } from './FinderPage.tsx';
import { isPublicSlug, slugErrorCode, suggestSlug } from './api.ts';

const m = vi.hoisted(() => ({
  role: 'owner',
  publicSlug: null as string | null,
  updates: [] as Array<{ table: string; values: Record<string, unknown> }>,
  updateError: null as { code: string; message: string } | null,
}));

const LOCATIONS = [
  {
    id: 'l1',
    name: 'Downtown',
    slug: 'downtown',
    city: 'Springfield',
    postal_code: '62701',
    lat: 1,
    lng: 2,
    listed: true,
  },
  {
    id: 'l2',
    name: 'Back office',
    slug: 'back',
    city: null,
    postal_code: null,
    lat: null,
    lng: null,
    listed: false,
  },
];

/** A thenable stand-in for the supabase query builder, enough for this page's calls. */
function builder(table: string) {
  const result = () =>
    table === 'organizations'
      ? { data: { public_slug: m.publicSlug }, error: null }
      : { data: LOCATIONS, error: null };
  const chain: Record<string, unknown> = {};
  let pendingUpdate: Record<string, unknown> | null = null;
  chain.select = () => chain;
  chain.eq = () => chain;
  chain.order = () => chain;
  chain.single = () => chain;
  chain.update = (values: Record<string, unknown>) => {
    pendingUpdate = values;
    return chain;
  };
  chain.then = (resolve: (v: unknown) => unknown) => {
    if (pendingUpdate) {
      m.updates.push({ table, values: pendingUpdate });
      if (m.updateError) return Promise.resolve(resolve({ data: null, error: m.updateError }));
      if (table === 'organizations') m.publicSlug = pendingUpdate.public_slug as string | null;
      return Promise.resolve(resolve({ data: [{ id: 'x' }], error: null }));
    }
    return Promise.resolve(resolve(result()));
  };
  return chain;
}

vi.mock('../../auth/current.ts', () => ({
  useCurrentOrg: () => ({ id: 'org-a', name: 'Acme Hair & Co.', role: m.role }),
}));
vi.mock('../../../lib/supabase.ts', () => ({
  supabase: { schema: () => ({ from: (table: string) => builder(table) }) },
}));

beforeAll(() => loadNamespaces('admin'));
beforeEach(() => {
  m.role = 'owner';
  m.publicSlug = null;
  m.updates = [];
  m.updateError = null;
});
afterEach(cleanup);

function renderPage() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <FinderPage />
    </QueryClientProvider>,
  );
}

describe('finder slug helpers', () => {
  it('accepts the database format only', () => {
    expect(isPublicSlug('acme')).toBe(true);
    expect(isPublicSlug('acme-hair-2')).toBe(true);
    expect(isPublicSlug('a')).toBe(false);
    expect(isPublicSlug('Acme')).toBe(false);
    expect(isPublicSlug('acme--hair')).toBe(false);
    expect(isPublicSlug('-acme')).toBe(false);
    expect(isPublicSlug('x'.repeat(65))).toBe(false);
  });

  it('suggests an address from the organization name', () => {
    expect(suggestSlug('Acme Hair & Co.')).toBe('acme-hair-co');
    expect(suggestSlug('Café Zürich')).toBe('cafe-zurich');
  });

  it('maps a taken or invalid slug', () => {
    expect(slugErrorCode({ code: '23505', message: 'duplicate key' })).toBe('slug_taken');
    expect(slugErrorCode({ code: 'P0001', message: 'slug_taken' })).toBe('slug_taken');
    expect(slugErrorCode({ code: '23514', message: 'check' })).toBe('invalid_input');
  });
});

describe('FinderPage', () => {
  it('turns the finder on with the suggested address and shows the link', async () => {
    renderPage();
    const input = await screen.findByLabelText('Address');
    expect((input as HTMLInputElement).value).toBe('acme-hair-co');
    expect(screen.getByText('The finder is off. Choose an address to turn it on.')).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Turn on the finder' }));
    await waitFor(() =>
      expect(m.updates).toContainEqual({
        table: 'organizations',
        values: { public_slug: 'acme-hair-co' },
      }),
    );
    expect(await screen.findByRole('link', { name: /\/find\/acme-hair-co$/ })).toBeTruthy();
    expect(screen.getByText('The finder is on and shows 1 location.')).toBeTruthy();
  });

  it('refuses an invalid address before saving', async () => {
    renderPage();
    const input = await screen.findByLabelText('Address');
    await userEvent.clear(input);
    await userEvent.type(input, 'bad slug');
    expect(screen.getByText(/Use 2 to 64 lowercase letters/)).toBeTruthy();
    expect(
      (screen.getByRole('button', { name: 'Turn on the finder' }) as HTMLButtonElement).disabled,
    ).toBe(true);
  });

  it('says when the address is taken', async () => {
    m.updateError = { code: 'P0001', message: 'slug_taken' };
    renderPage();
    await userEvent.click(await screen.findByRole('button', { name: 'Turn on the finder' }));
    expect(await screen.findByText(/That address is taken/)).toBeTruthy();
  });

  it('hides a location from the finder and flags one with no position', async () => {
    m.publicSlug = 'acme';
    renderPage();
    const list = await screen.findByTestId('finder-locations');
    expect(list.textContent).toContain('No position');
    await userEvent.click(screen.getByRole('checkbox', { name: 'Downtown' }));
    await waitFor(() =>
      expect(m.updates).toContainEqual({ table: 'locations', values: { listed: false } }),
    );
  });

  it('is read-only for managers', async () => {
    m.role = 'manager';
    renderPage();
    expect((await screen.findByLabelText('Address')).hasAttribute('readonly')).toBe(true);
    expect(screen.queryByRole('button', { name: 'Turn on the finder' })).toBeNull();
    expect((screen.getByRole('checkbox', { name: 'Downtown' }) as HTMLInputElement).disabled).toBe(
      true,
    );
  });
});
