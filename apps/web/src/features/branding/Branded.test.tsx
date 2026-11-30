import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Branded } from './Branded.tsx';
import { GuestPlace } from './GuestPlace.tsx';

afterEach(cleanup);
const rpc = vi.fn();
vi.mock('../guest/client.ts', () => ({ guestRpc: (...args: unknown[]) => rpc(...args) }));
vi.mock('../../lib/config.ts', () => ({ appConfig: () => ({ supabaseUrl: 'http://api.test' }) }));
vi.mock('../../lib/translation.tsx', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

const row = {
  org_name: 'Barber & Co',
  logo_url: '/storage/v1/object/public/branding/org/o/branding/logo.webp',
  cover_url: null,
  brand_primary: '#0b3d91',
  brand_accent: null,
  welcome_text: '<script>alert(1)</script>',
  terms_url: 'https://example.com/terms',
  privacy_url: 'javascript:alert(1)',
  hide_product_branding: false,
};
const SOURCE = 'https://github.com/queuethat/queuethat-oss';
const noSource = (c: HTMLElement) => expect(c.querySelector(`a[href="${SOURCE}"]`)).toBeNull();

function renderBranded(slug: string | null = 'shop') {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <Branded slug={slug}>
        <p>page</p>
      </Branded>
    </QueryClientProvider>,
  );
}

describe('Branded', () => {
  it('AC1: shows welcome text as literal text, the logo, the colour and safe links only', async () => {
    rpc.mockResolvedValue(row);
    const { container } = renderBranded();
    expect(await screen.findByText('<script>alert(1)</script>')).toBeTruthy();
    expect(container.querySelector('script')).toBeNull();
    expect(await screen.findByText('branding.terms')).toBeTruthy();
    // The logo and names are GuestPlace's, in each page's own header.
    expect(container.querySelector('img')).toBeNull();
    const links = [...container.querySelectorAll('a')];
    expect(links.map((a) => a.getAttribute('href'))).toEqual(['https://example.com/terms']);
    expect(links[0]!.getAttribute('rel')).toBe('noopener noreferrer');
    expect(document.documentElement.style.getPropertyValue('--color-primary')).toBe('#0b3d91');
    expect(document.documentElement.getAttribute('style')).toContain('--color-on-primary: #ffffff');
  });

  it('AC1 (4-WL1): the product name shows until the org hides it; the source link never goes', async () => {
    rpc.mockResolvedValue(row);
    renderBranded();
    expect(await screen.findByText('branding.poweredBy')).toBeTruthy();
    cleanup();
    rpc.mockResolvedValue({ ...row, hide_product_branding: true });
    const { container } = renderBranded();
    await screen.findByText('<script>alert(1)</script>');
    noSource(container);
    expect(screen.queryByText('branding.poweredBy')).toBeNull();
  });

  it('falls back to the default theme when the fetch fails or there is no slug', async () => {
    rpc.mockRejectedValue(new Error('not_found'));
    const { container } = renderBranded();
    expect(await screen.findByText('page')).toBeTruthy();
    expect(container.querySelector('header')).toBeNull();
    expect(screen.queryByTestId('branded')).toBeNull();
    noSource(container);
    expect(screen.queryByText('branding.poweredBy')).toBeNull();
    cleanup();
    rpc.mockClear();
    const noSlug = renderBranded(null);
    expect(rpc).not.toHaveBeenCalled();
    noSource(noSlug.container);
  });
});

describe('GuestPlace', () => {
  function renderPlace(slug: string | null, location = 'Main Street') {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    return render(
      <QueryClientProvider client={client}>
        <GuestPlace slug={slug} location={location} detail="Walk-ins" />
      </QueryClientProvider>,
    );
  }

  it('shows the logo, the business, then the location and line', async () => {
    rpc.mockResolvedValue(row);
    const { container } = renderPlace('shop');
    expect(await screen.findByText('Barber & Co')).toBeTruthy();
    expect(container.querySelector('img')!.getAttribute('src')).toBe(
      'http://api.test/storage/v1/object/public/branding/org/o/branding/logo.webp',
    );
    const lines = [...container.querySelectorAll('p')].map((p) => p.textContent);
    expect(lines).toEqual(['Barber & Co', 'Main Street · Walk-ins']);
  });

  it('still names the location with no slug, a failed fetch or a business named like it', async () => {
    renderPlace(null);
    expect(screen.getByText('Main Street · Walk-ins')).toBeTruthy();
    cleanup();
    rpc.mockRejectedValue(new Error('not_found'));
    renderPlace('shop');
    expect(await screen.findByText('Main Street · Walk-ins')).toBeTruthy();
    cleanup();
    rpc.mockResolvedValue({ ...row, org_name: 'Main Street', logo_url: null });
    const same = renderPlace('shop');
    await waitFor(() => expect(rpc).toHaveBeenCalled());
    expect(same.container.querySelectorAll('p')).toHaveLength(1);
  });
});
