import { Button } from '@qm/ui';
import { appConfig } from '../../lib/config.ts';
import { useTranslation } from '../../lib/translation.tsx';

/** iPhone only: Wallet passes are an iPhone feature, and Safari is what opens them. */
export function isIPhone() {
  return /iPhone/.test(navigator.userAgent);
}

/**
 * Posts the visit token to the wallet-pass function in a top-level form submit. Safari answers the
 * `application/vnd.apple.pkpass` reply with its "Add to Wallet" sheet. A form, not a link, so the
 * token travels in the body and never lands in a URL, history or server log (I-7).
 */
export function submitToWallet(token: string, endpoint: string) {
  const form = document.createElement('form');
  form.method = 'POST';
  form.action = `${endpoint}/issue`;
  const field = document.createElement('input');
  field.type = 'hidden';
  field.name = 'token';
  field.value = token;
  form.append(field);
  document.body.append(form);
  form.submit();
  form.remove();
}

/**
 * "Add to Apple Wallet" on the status page (W4). Closes the gap for guests who close the tab and
 * have no text alerts: the pass updates on the lock screen. Hidden unless the deployment runs the
 * wallet-pass function (VITE_WALLET_PASS_URL) and the guest is on an iPhone.
 */
export function AddToWallet({ token }: { token: string }) {
  const { t } = useTranslation('guest');
  const endpoint = appConfig().walletPassUrl;
  if (!endpoint || !isIPhone()) return null;
  return (
    <div className="flex flex-col gap-1">
      <Button
        variant="secondary"
        className="min-h-target-big w-full"
        onClick={() => submitToWallet(token, endpoint)}
      >
        {t('status.wallet.add')}
      </Button>
      <p className="text-sm text-muted">{t('status.wallet.hint')}</p>
    </div>
  );
}
