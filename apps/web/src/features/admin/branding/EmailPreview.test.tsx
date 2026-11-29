import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { EmailPreview } from './EmailPreview.tsx';

afterEach(cleanup);
vi.mock('../../../lib/translation.tsx', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));
vi.mock('./api.ts', () => ({ brandingUrl: (p: string) => `https://files.test/${p}` }));

const base = {
  orgName: 'Demo Barber',
  locationName: 'Portage Ave',
  logoPath: null,
  colour: '#1f6f5c',
  note: '  Free parking  ',
  showProduct: true,
};

describe('EmailPreview', () => {
  it('shows the business, the location, the trimmed note and the colour band', () => {
    render(<EmailPreview {...base} />);
    const mail = screen.getByTestId('email-preview');
    expect(mail.textContent).toContain('Demo Barber');
    expect(mail.textContent).toContain('Portage Ave');
    expect(screen.getByTestId('email-preview-note').textContent).toBe(' · Free parking');
    expect(mail.innerHTML).toContain('rgb(31, 111, 92)');
  });

  it('shows the logo when there is one and hides powered-by when the product name is hidden', () => {
    const { container } = render(
      <EmailPreview {...base} logoPath="org/o/branding/logo.png" showProduct={false} />,
    );
    expect(container.querySelector('img')?.getAttribute('src')).toBe(
      'https://files.test/org/o/branding/logo.png',
    );
    expect(screen.getByTestId('email-preview').textContent).not.toContain('QueueThat');
  });

  it('shows the note as literal text, never as markup', () => {
    render(<EmailPreview {...base} note="<b>x</b>" />);
    expect(screen.getByTestId('email-preview-note').textContent).toContain('<b>x</b>');
    expect(screen.getByTestId('email-preview').querySelector('b')).toBeNull();
  });
});
