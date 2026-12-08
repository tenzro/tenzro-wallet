/**
 * Adding a device by code, with two devices in Chromium, Firefox and WebKit.
 * Needs a mailbox (WALLET_E2E_PAIR, the wallet build's PAIR_URL) and a network.
 * The first device's account is made once and reused (WALLET_E2E_STATE).
 */
import { existsSync } from 'node:fs';
import { type Browser, type Page, expect, test } from '@playwright/test';

import { shimAuthenticator } from './shim';

const STATE = process.env.WALLET_E2E_STATE ?? '/tmp/wallet-pair-state.json';
const phone = { viewport: { width: 390, height: 844 }, hasTouch: true };

async function firstDevice(browser: Browser): Promise<Page> {
  const context = await browser.newContext({ serviceWorkers: 'block', ...(existsSync(STATE) ? { storageState: STATE } : {}) });
  await shimAuthenticator(context);
  const page = await context.newPage();
  await page.goto('/');
  if (!existsSync(STATE)) {
    await page.getByPlaceholder('Alex').fill('Alex');
    const create = page.getByRole('button', { name: 'Create with a passkey' });
    await expect(create).toBeEnabled({ timeout: 120_000 });
    await create.click();
    await expect(page.getByText('Receive')).toBeVisible({ timeout: 420_000 });
    await context.storageState({ path: STATE });
  }
  await page.goto('/devices');
  await page.getByRole('button', { name: 'Add a device' }).click();
  await expect(page.getByRole('img', { name: 'QR code to add a device' })).toBeVisible({ timeout: 60_000 });
  return page;
}

async function secondDevice(browser: Browser, needsTap: boolean) {
  const context = await browser.newContext({ ...phone, serviceWorkers: 'block' });
  await shimAuthenticator(context, { needsTap });
  return context.newPage();
}

// Post-quantum signing in script is slow, most of all in headless Firefox and WebKit.
test.setTimeout(1_200_000);

test('a phone scans, both show the same number, one approval, both say what happened', async ({ browser }, info) => {
  const a = await firstDevice(browser);
  const link = await a.getByRole('img', { name: 'QR code to add a device' }).getAttribute('data-link');
  const b = await secondDevice(browser, true);
  await b.goto(link as string);
  await expect(b.getByRole('heading', { name: /Add this phone to .* Tenzro wallet/ })).toBeVisible({ timeout: 60_000 });
  const tap = b.getByRole('button', { name: 'Add this phone' });
  await expect(tap).toBeEnabled({ timeout: 120_000 });
  await expect(b.getByRole('button')).toHaveCount(await b.locator('header button, nav button').count() + 1);
  await b.screenshot({ path: info.outputPath('phone-ready.png') });
  await tap.click();
  const digits = b.getByTestId('match');
  await expect(digits).toBeVisible({ timeout: 120_000 });
  await expect(a.getByTestId('match')).toHaveText(await digits.innerText(), { timeout: 30_000 });
  await expect(a.getByRole('heading', { name: /wants to join: approve\?/ })).toBeVisible();
  await a.screenshot({ path: info.outputPath('first-asked.png') });

  // The same code again is refused in words.
  const c = await secondDevice(browser, false);
  await c.goto(link as string);
  await expect(c.getByText(/already used/)).toBeVisible({ timeout: 60_000 });

  const before = Number(await a.evaluate(() => localStorage.getItem('shim.prompts') ?? 0));
  await a.getByRole('button', { name: 'Approve with passkey' }).click();
  await expect(a.getByRole('heading', { name: /is (linked|approved)/ })).toBeVisible({ timeout: 600_000 });
  expect(Number(await a.evaluate(() => localStorage.getItem('shim.prompts'))) - before).toBe(1);
  await expect(b.getByRole('heading', { name: /(This phone is linked|Approved, not linked yet)/ })).toBeVisible({ timeout: 60_000 });
  await a.screenshot({ path: info.outputPath('first-done.png') });
  await b.screenshot({ path: info.outputPath('phone-done.png') });
  for (const p of [a, b]) {
    expect(await p.locator('main').innerText()).not.toMatch(/-32\d{3}|Error:|undefined/);
  }
  expect(await b.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});

test('cancel from either side, expired and mistyped codes, in words', async ({ browser }) => {
  const a = await firstDevice(browser);
  const code = await a.getByTestId('short-code').innerText();
  await a.getByRole('button', { name: 'Cancel' }).click();
  await expect(a.getByText('Cancelled. Nothing was added.')).toBeVisible();
  const b = await secondDevice(browser, true);
  await b.goto(`/pair#${code}`);
  await expect(b.getByText(/was cancelled/)).toBeVisible({ timeout: 60_000 });
  await b.getByLabel('Code').fill('ZZZZ-ZZZZ-ZZZZ');
  await b.getByRole('button', { name: 'Continue' }).click();
  await expect(b.getByText(/expired or was never made/)).toBeVisible({ timeout: 60_000 });
  await b.getByLabel('Code').fill('abc');
  await b.getByRole('button', { name: 'Continue' }).click();
  await expect(b.getByText(/twelve letters/)).toBeVisible();

  await a.getByRole('button', { name: 'Add a device' }).click();
  await b.goto(`/pair#${await a.getByTestId('short-code').innerText()}`);
  // A browser that has seen a tap may prompt by itself; otherwise the one button does it.
  const again = b.getByRole('button', { name: 'Add this phone' });
  await expect(again.or(b.getByTestId('match'))).toBeVisible({ timeout: 120_000 });
  await again.click({ timeout: 5_000 }).catch(() => undefined);
  await expect(b.getByTestId('match'), await b.locator('main').innerText()).toBeVisible({ timeout: 180_000 });
  await b.getByRole('button', { name: 'Cancel' }).click();
  await expect(a.getByText('Cancelled. Nothing was added.')).toBeVisible({ timeout: 30_000 });
});
