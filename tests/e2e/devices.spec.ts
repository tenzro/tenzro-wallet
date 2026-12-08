import { expect, test } from '@playwright/test';

import { addAuthenticator, untilKeystoreOnChain, watch } from './authenticator';
import { createAccount, fundAccount, linkDevice, newDevice } from './helpers';

test('links a second device by scanning a code; it waits before it counts', async ({
  page,
  context,
  browser,
}, info) => {
  // QUARANTINED when WALLET_E2E_FUND is unset: this spec funds an address on the dev node, and the node has no faucet. It needs WALLET_E2E_FUND (command taking <address> <TNZO>, see README) pointing at a funded solo node on the launch genesis. It runs unchanged and asserts the same as before once that is set.
  test.skip(
    !process.env.WALLET_E2E_FUND,
    'needs WALLET_E2E_FUND (funding command for a dev node with no faucet); see README e2e section',
  );
  const seen = watch(page);
  await addAuthenticator(context, page);
  const account = await createAccount(page);
  await fundAccount(page, account, '25');
  const b = await newDevice(browser);
  await linkDevice(page, b.page);
  await page.goto('/devices');
  await untilKeystoreOnChain(account);
  await page.reload();
  await expect(page.getByText(/Counts as a root in/)).toBeVisible({ timeout: 30_000 });
  await page.screenshot({ path: info.outputPath('devices-a.png') });
  // The new device signs in by itself once the keystore links its passkey.
  await b.page.goto('/devices');
  await expect(b.page.getByText('This device', { exact: true })).toBeVisible({ timeout: 60_000 });
  await b.page.screenshot({ path: info.outputPath('devices-b.png') });
  // Sign-in from the account now resolves: the keystore is on chain.
  await page.goto('/');
  await page.getByRole('button', { name: 'Sign out on this device' }).click();
  await page.getByRole('button', { name: 'Sign in with a passkey' }).click();
  await expect(page.getByText('Receive')).toBeVisible({ timeout: 60_000 });
  expect(seen.errors).toEqual([]);
});
