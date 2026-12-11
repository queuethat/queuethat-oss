import { QueryClient, QueryClientProvider, queryOptions } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { loadNamespaces } from '../../../lib/i18n.ts';
import { MACHINE_TRANSLATED } from '../../../lib/locale.ts';
import { cleanWording, wordingErrorCode } from './api.ts';
import { flatten, loadWordingCatalog } from './catalog.ts';
import { GuestWordingPage } from './GuestWordingPage.tsx';

const m = vi.hoisted(() => ({ mutate: vi.fn(), role: 'owner' }));

vi.mock('../../auth/current.ts', () => ({
  useCurrentOrg: () => ({ id: 'org-a', role: m.role }),
  useCurrentLocation: () => ({ location: { id: 'loc-a', name: 'Main St' } }),
}));
vi.mock('./api.ts', async (load) => ({
  ...(await load<typeof import('./api.ts')>()),
  wordingQuery: () =>
    queryOptions({
      queryKey: ['wording-test'],
      queryFn: async () => ({
        org: { en: { 'guest-join:join.title': 'Welcome to Gil' } },
        location: {},
        locales: ['en', 'es'],
      }),
    }),
  useSaveWording: () => ({
    mutate: m.mutate,
    reset: () => undefined,
    isPending: false,
    isError: false,
    isSuccess: false,
  }),
}));

beforeAll(() => loadNamespaces('admin-wording'));
beforeEach(() => {
  m.mutate.mockReset();
  m.role = 'owner';
});
afterEach(cleanup);

function renderPage() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <GuestWordingPage />
    </QueryClientProvider>,
  );
}

describe('wording catalog', () => {
  it('leaves out plural forms and keeps nested strings', () => {
    expect(flatten({ a: { b: 'x', n_one: 'one', n_other: 'many' }, c: ['list'] })).toEqual({
      'a.b': 'x',
    });
  });
  it('lists every guest namespace, with the language text where it has one', async () => {
    const es = await loadWordingCatalog('es');
    const title = es.find((e) => e.key === 'guest-join:join.title');
    expect(title).toEqual({
      key: 'guest-join:join.title',
      english: 'Join the queue',
      base: 'Únete a la fila',
    });
    expect(new Set(es.map((e) => e.key.split(':')[0]))).toEqual(
      new Set(['guest', 'guest-join', 'guest-status', 'kiosk', 'display']),
    );
  });
});

describe('saving helpers', () => {
  it('drops blank fields so clearing restores the built-in text', () => {
    expect(cleanWording({ en: { a: ' ', b: 'Hi' }, es: { a: '' } })).toEqual({ en: { b: 'Hi' } });
  });
  it('names a refused text by its constraint', () => {
    expect(
      wordingErrorCode({ code: '23514', message: 'violates locations_guest_text_check' }),
    ).toBe('guest_text_invalid');
    expect(wordingErrorCode({ code: '42501' })).toBe('other');
  });
});

describe('GuestWordingPage', () => {
  it('saves org-wide wording and shows a preview', async () => {
    renderPage();
    const field = await screen.findByTestId('wording-guest-join:join.title');
    expect((field as HTMLInputElement).value).toBe('Welcome to Gil');
    await userEvent.clear(field);
    await userEvent.type(field, 'Come on in');
    expect(screen.getByText('Guests see: Come on in')).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Save wording' }));
    expect(m.mutate).toHaveBeenCalledWith(
      expect.objectContaining({
        scope: 'org',
        text: { en: { 'guest-join:join.title': 'Come on in' } },
      }),
    );
  });

  it('AC3: refuses an override that drops a placeholder before saving', async () => {
    const entry = (await loadWordingCatalog('en')).find((e) => /\{\{/.test(e.english))!;
    renderPage();
    fireEvent.change(await screen.findByLabelText('Search wording'), {
      target: { value: entry.english },
    });
    const first = await screen.findByTestId(`wording-${entry.key}`);
    await userEvent.type(first, 'Almost there');
    expect(screen.getByText(/in the text: guests need it/)).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Save wording' }));
    expect(m.mutate).not.toHaveBeenCalled();
  });

  it("edits a location's languages; the org wording shows as inherited", async () => {
    renderPage();
    await userEvent.click(await screen.findByRole('tab', { name: 'This location only' }));
    const languages = screen.getByRole('group', { name: 'Languages guests can pick' });
    expect((within(languages).getByLabelText('Español') as HTMLInputElement).checked).toBe(true);
    expect((within(languages).getByLabelText('Deutsch') as HTMLInputElement).checked).toBe(false);
    expect(within(languages).getAllByText('machine-translated')).toHaveLength(
      MACHINE_TRANSLATED.length,
    );
    expect(await screen.findByText(/All locations: Welcome to Gil/)).toBeTruthy();
    await userEvent.click(within(languages).getByLabelText('Español'));
    await userEvent.click(screen.getByRole('button', { name: 'Save wording' }));
    expect(m.mutate).toHaveBeenCalledWith({ scope: 'location', text: {}, locales: ['en'] });
  });
});
