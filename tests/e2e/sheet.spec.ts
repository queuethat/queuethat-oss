import type { Page } from '@playwright/test';
import { expect, expectNoSeriousA11yViolations, test } from './fixtures.ts';

// Sheet primitive (#243) on /dev/ui: the bottom sheet the phone staff app opens guests,
// Add guest and chat in. Real engines, because focus trapping and pointer drags are browser work.

async function openGuest(page: Page) {
  await page.goto('/dev/ui');
  const trigger = page.getByRole('button', { name: 'Open guest sheet' });
  await trigger.click();
  const sheet = page.getByRole('dialog', { name: 'A13 Ana R.' });
  await expect(sheet).toBeVisible();
  // Wait for the slide-in to settle before measuring.
  await expect.poll(() => top(page)).toBe(HALF_TOP);
  return { trigger, sheet };
}

async function top(page: Page) {
  const box = await page.getByRole('dialog').boundingBox();
  return box?.y ?? -1;
}

/** Keep the finger still long enough that the release is not a flick (velocity window 100ms). */
async function holdStill(page: Page) {
  await page.evaluate(() => new Promise((resolve) => setTimeout(resolve, 150)));
}

/**
 * A short, fast drag from y0 to y1, played inside the page with 6ms between events, spun on the page's thread. Playwright's
 * mouse costs a round trip per event, and under load those gaps exceed the sheet's 100ms velocity
 * window, which turns a flick into a slow drag. Here the speed is fixed by the page's own clock.
 */
async function flick(page: Page, y0: number, y1: number) {
  await page.evaluate(
    ({ x, from, to }) => {
      // Spin instead of using timers: a timer can stall past the sheet's 100ms window under load.
      const wait = (ms: number) => {
        const end = performance.now() + ms;
        while (performance.now() < end);
      };
      const init = (y: number): PointerEventInit => ({
        pointerId: 1,
        pointerType: 'mouse',
        isPrimary: true,
        button: 0,
        buttons: 1,
        clientX: x,
        clientY: y,
        bubbles: true,
        cancelable: true,
        composed: true,
      });
      const target = document.elementFromPoint(x, from) ?? document.body;
      target.dispatchEvent(new PointerEvent('pointerdown', init(from)));
      wait(6);
      window.dispatchEvent(new PointerEvent('pointermove', init((from + to) / 2)));
      wait(6);
      window.dispatchEvent(new PointerEvent('pointermove', init(to)));
      wait(6);
      window.dispatchEvent(new PointerEvent('pointerup', { ...init(to), buttons: 0 }));
    },
    { x: 195, from: y0, to: y1 },
  );
}

/** A full-height sheet keeps a 56px gap at the top (FULL_TOP_GAP). */
const FULL_TOP = 56;
/** Half height covers 66% of an 844px screen (HALF_RATIO). */
const HALF_TOP = 844 - Math.round(844 * 0.66);

test.describe('on a phone', () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test('opens at half height, the grabber toggles full, Escape closes and focus returns', async ({
    page,
  }) => {
    const { trigger, sheet } = await openGuest(page);
    await expect(sheet).toHaveAttribute('data-detent', 'half');
    await expect(sheet.getByRole('heading', { name: 'A13 Ana R.' })).toBeFocused();
    await expectNoSeriousA11yViolations(page);

    const grabber = page.getByRole('button', { name: 'Resize' });
    expect((await grabber.boundingBox())!.width).toBeGreaterThanOrEqual(44);
    await grabber.click();
    await expect(sheet).toHaveAttribute('data-detent', 'full');
    await expect.poll(() => top(page)).toBe(FULL_TOP);

    // At full height the body scrolls inside the sheet.
    const body = page.getByTestId('sheet-body');
    await body.evaluate((el) => (el.scrollTop = el.scrollHeight));
    await expect(page.getByRole('button', { name: 'Last action' })).toBeInViewport();

    // The page behind is inert: Tab only reaches the sheet (or the browser's own controls,
    // which show up as <body>), never the catalogue underneath.
    for (let i = 0; i < 8; i += 1) {
      await page.keyboard.press('Tab');
      expect(
        await sheet.evaluate(
          (el) => el.contains(document.activeElement) || document.activeElement === document.body,
        ),
      ).toBe(true);
    }

    await page.keyboard.press('Escape');
    await expect(sheet).toBeHidden();
    await expect(trigger).toBeFocused();
  });

  test('dragging moves the sheet: up on the body expands, down on the header closes', async ({
    page,
  }) => {
    const { sheet } = await openGuest(page);
    const halfTop = HALF_TOP;

    // Drag up on the body at half height expands the sheet.
    await page.mouse.move(195, halfTop + 200);
    await page.mouse.down();
    await page.mouse.move(195, halfTop + 100, { steps: 5 });
    await page.mouse.move(195, halfTop - 50, { steps: 5 });
    await page.mouse.up();
    await expect(sheet).toHaveAttribute('data-detent', 'full');

    // A short drag down on the header (here the grabber: the title is visually hidden) springs
    // back to the nearest height.
    await expect.poll(() => top(page)).toBe(FULL_TOP);
    const fullTop = FULL_TOP;
    await page.mouse.move(195, fullTop + 12);
    await page.mouse.down();
    await page.mouse.move(195, fullTop + 62, { steps: 5 });
    await expect.poll(() => top(page)).toBeGreaterThan(fullTop + 30);
    await holdStill(page);
    await page.mouse.up();
    await expect(sheet).toHaveAttribute('data-detent', 'full');
    await expect.poll(() => top(page)).toBe(FULL_TOP);

    // Dragged below a quarter of the screen, it closes.
    await page.mouse.move(195, fullTop + 12);
    await page.mouse.down();
    await page.mouse.move(195, 500, { steps: 5 });
    await page.mouse.move(195, 820, { steps: 5 });
    await page.mouse.up();
    await expect(sheet).toBeHidden();
  });

  test('a quick flick moves one step, even when short', async ({ page }) => {
    const { sheet } = await openGuest(page);
    // Short and fast up on the body: half to full.
    await flick(page, HALF_TOP + 200, HALF_TOP + 170);
    await expect(sheet).toHaveAttribute('data-detent', 'full');
    await expect.poll(() => top(page)).toBe(FULL_TOP);
    // Short and fast down on the grabber: full to half.
    await flick(page, FULL_TOP + 12, FULL_TOP + 50);
    await expect(sheet).toHaveAttribute('data-detent', 'half');
  });

  test('tapping the backdrop closes it', async ({ page }) => {
    const { sheet } = await openGuest(page);
    await page.mouse.click(195, 40);
    await expect(sheet).toBeHidden();
  });

  test('the dismiss guard keeps a typed guest until the person discards it', async ({ page }) => {
    await page.goto('/dev/ui');
    await page.getByRole('button', { name: 'Open add guest' }).click();
    const sheet = page.getByRole('dialog', { name: 'Add a guest' });
    await expect(sheet).toHaveAttribute('data-detent', 'full');
    await expect(page.getByRole('button', { name: 'Resize' })).toHaveCount(0);
    await expect(sheet.getByRole('button', { name: 'Cancel' })).toBeVisible();

    // Nothing typed: Escape just closes.
    await page.keyboard.press('Escape');
    await expect(sheet).toBeHidden();

    await page.getByRole('button', { name: 'Open add guest' }).click();
    await sheet.getByLabel('Name').fill('Maya');
    await page.keyboard.press('Escape');
    await expect(sheet).toBeVisible();
    await expect(sheet.getByRole('alert')).toContainText('Discard this guest?');
    await page.mouse.click(195, 20);
    await expect(sheet).toBeVisible();
    await expectNoSeriousA11yViolations(page);
    await sheet.getByRole('button', { name: 'Discard' }).click();
    await expect(sheet).toBeHidden();
  });
});

test('from 640px up it is the side dialog, with no grabber', async ({ page }) => {
  await page.setViewportSize({ width: 1024, height: 768 });
  await page.goto('/dev/ui');
  await page.getByRole('button', { name: 'Open guest sheet' }).click();
  const sheet = page.getByRole('dialog', { name: 'A13 Ana R.' });
  await expect(sheet).toBeVisible();
  await expect(page.getByRole('button', { name: 'Resize' })).toHaveCount(0);
  const box = (await sheet.boundingBox())!;
  expect(Math.round(box.x + box.width)).toBe(1024);
  expect(box.height).toBeGreaterThan(700);
  await page.keyboard.press('Escape');
  await expect(sheet).toBeHidden();
});
