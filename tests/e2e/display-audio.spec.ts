import { expect, expectNoSeriousA11yViolations, test } from './fixtures.ts';
import { newCode, pair, servePairDevice } from './support/pairing.ts';

// 2A-DSP (#121), #180: the TV can chime and speak calls. The sound is each screen's setting
// under Screens, not a control on the public screen. Browsers keep audio locked until a tap, so
// a TV with sound on shows a "Tap to enable sound" banner. Playing audio itself is the browser's
// job; this spec covers the setting reaching the screen and the gate.

test.use({ staffUser: 'owner' });

test('sound is off by default, set per screen under Screens, and gated behind a tap', async ({
  devices,
}) => {
  const { staff, display } = devices;
  const name = `E2E audio TV ${crypto.randomUUID()}`;
  await servePairDevice(display);
  await display.goto('/display');
  await pair(display, await newCode('display', name));
  await expect(display.getByRole('heading', { name: 'Now serving' })).toBeVisible();
  const gate = display.getByRole('button', { name: 'Tap to enable sound' });
  await expect(gate).toHaveCount(0);
  // Nothing on the public screen changes the sound.
  await expect(display.getByLabel('Sound')).toHaveCount(0);

  await staff.goto('/admin/devices');
  const row = staff.getByTestId('device').filter({ hasText: name });
  await row.getByRole('button', { name: 'Board settings and preview' }).click();
  await expect(row.getByLabel('Call sound')).toHaveValue('off');
  await row.getByLabel('Call sound').selectOption('chime-speech');
  await expect(row.getByLabel('Call sound')).toHaveValue('chime-speech');
  await expectNoSeriousA11yViolations(staff);

  // A reload reads the setting at once (otherwise within the screen's 30 s refresh); audio is
  // locked after a reload, so the banner shows until someone taps it.
  await display.reload();
  await expect(gate).toBeVisible();
  await expectNoSeriousA11yViolations(display);
  await gate.click();
  await expect(gate).toHaveCount(0);
});
