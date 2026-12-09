import { expect, test } from '@playwright/test';
import { addAuthenticator } from './authenticator';
import { createAccount } from './helpers';
for (const [w, h] of [[390, 900], [1440, 1000]] as const) {
  test(`shots ${w}`, async ({ page, context }) => {
    await page.setViewportSize({ width: w, height: h });
    await addAuthenticator(context, page);
    await page.goto('/');
    await page.getByPlaceholder('Alex').fill('Shots');
    await page.getByRole('button', { name: 'Create with a passkey' }).click();
    await expect(page.getByText('Receive')).toBeVisible({ timeout: 200_000 });
    const link = page.getByRole('link', { name: /account/i }).first();
    if (await link.count()) await link.click();
    await expect(page.getByText('Your identity on the network').first()).toBeVisible({ timeout: 60_000 });
    await expect(page.getByText('How to register')).toBeVisible({ timeout: 30_000 });
    await page.getByText('How to register').scrollIntoViewIfNeeded();
    await page.screenshot({ path: `/tmp/wallet-wording-${w}.png`, fullPage: true });
    const text = await page.locator('main').innerText();
    require('node:fs').writeFileSync(`/tmp/wallet-wording-${w}.txt`, text);
  });
}
