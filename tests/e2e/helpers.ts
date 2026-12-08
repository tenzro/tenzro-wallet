import type { Page } from '@playwright/test';
import { expect } from '@playwright/test';

import { fundConfirmed } from './authenticator';

export async function createAccount(page: Page, name = 'Playwright') {
  await page.goto('/');
  await page.getByPlaceholder('Alex').fill(name);
  const create = page.getByRole('button', { name: 'Create with a passkey' });
  await expect(create).toBeEnabled({ timeout: 30_000 });
  await create.click();
  await expect(page.getByText('Receive')).toBeVisible({ timeout: 60_000 });
  return page.evaluate(() => JSON.parse(localStorage.getItem('wallet') ?? '{}').account as string);
}

export async function fundAccount(page: Page, account: string, tnzo: string) {
  await fundConfirmed(account, tnzo);
  await page.goto('/');
  await expect(page.getByText(`${tnzo} TNZO`)).toBeVisible({ timeout: 60_000 });
}

import type { Browser, BrowserContext } from '@playwright/test';

import { addAuthenticator, watch } from './authenticator';

/** A second device: its own browser context (own storage) and its own authenticator. */
export async function newDevice(
  browser: Browser,
): Promise<{ context: BrowserContext; page: Page }> {
  const context = await browser.newContext();
  const page = await context.newPage();
  watch(page);
  await addAuthenticator(context, page);
  return { context, page };
}

/** Links device B to the account on page A with the code A shows; returns once both say so. */
export async function linkDevice(a: Page, b: Page): Promise<void> {
  await a.goto('/devices');
  await a.getByRole('button', { name: 'Add a device' }).click();
  const code = await a.getByTestId('short-code').innerText();
  await b.goto(`/pair#${code}`);
  const tap = b.getByRole('button', { name: 'Add this phone' });
  const digits = b.getByTestId('match');
  await expect(tap.or(digits)).toBeVisible({ timeout: 60_000 });
  if (await tap.isVisible()) await tap.click().catch(() => undefined);
  await expect(digits).toBeVisible({ timeout: 90_000 });
  await expect(a.getByTestId('match')).toHaveText(await digits.innerText(), { timeout: 30_000 });
  await a.getByRole('button', { name: 'Approve with passkey' }).click();
  await expect(a.getByRole('heading', { name: /is (linked|approved)/ })).toBeVisible({ timeout: 90_000 });
  await expect(b.getByRole('heading', { name: /(is linked|not linked yet)/ })).toBeVisible({ timeout: 60_000 });
}
