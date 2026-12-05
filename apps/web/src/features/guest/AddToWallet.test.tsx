import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AddToWallet } from './AddToWallet.tsx';

const IPHONE =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1';
const ANDROID =
  'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 Chrome/120 Mobile Safari/537.36';

function agent(ua: string) {
  Object.defineProperty(navigator, 'userAgent', { value: ua, configurable: true });
}

beforeEach(() => {
  window.__APP_CONFIG__ = { WALLET_PASS_URL: 'https://x.supabase.co/functions/v1/wallet-pass/' };
  agent(IPHONE);
});
afterEach(() => {
  cleanup();
  delete window.__APP_CONFIG__;
  vi.restoreAllMocks();
});

describe('AddToWallet', () => {
  it('posts the token in a form body, never in the URL', () => {
    const submit = vi.spyOn(HTMLFormElement.prototype, 'submit').mockImplementation(function (
      this: HTMLFormElement,
    ) {
      expect(this.method).toBe('post');
      expect(this.action).toBe('https://x.supabase.co/functions/v1/wallet-pass/issue');
      expect(this.action).not.toContain('tok-1');
      expect((this.elements.namedItem('token') as HTMLInputElement).value).toBe('tok-1');
    });
    render(<AddToWallet token="tok-1" />);
    fireEvent.click(screen.getByRole('button', { name: 'Add to Apple Wallet' }));
    expect(submit).toHaveBeenCalledTimes(1);
    expect(document.querySelector('form')).toBeNull();
  });

  it('is hidden when the deployment has no wallet pass', () => {
    window.__APP_CONFIG__ = {};
    render(<AddToWallet token="tok-1" />);
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('is hidden outside an iPhone', () => {
    agent(ANDROID);
    render(<AddToWallet token="tok-1" />);
    expect(screen.queryByRole('button')).toBeNull();
  });
});
