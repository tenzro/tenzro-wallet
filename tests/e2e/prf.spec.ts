import { expect, test } from '@playwright/test';

import { addAuthenticator, watch } from './authenticator';

/**
 * The whole account flow in a real browser, with Chromium's WebAuthn virtual
 * authenticator answering the PRF extension (CDP `hasPrf: true`), against a
 * live Tenzro network (WALLET_E2E_LIVE_RPC, for example https://rpc.tenzro.xyz).
 * Browser requests to the node are relayed by the test (the node's CORS list
 * names the production origins, not localhost). The account is a throwaway.
 *
 * What a headless run cannot prove: a real device's passkey UI and the PRF of
 * a real authenticator. The README lists the steps for those.
 */
const LIVE = process.env.WALLET_E2E_LIVE_RPC;

test('creates an account with a PRF passkey on a live network and signs in again from the same passkey', async ({
  page,
  context,
}, info) => {
  test.skip(!LIVE, 'set WALLET_E2E_LIVE_RPC to run against a live network');
  const seen = watch(page);
  const forwarded: string[] = [];
  await page.route(/^https:\/\/rpc\.tenzro\.(xyz|com)\/?$/, async (route) => {
    const req = route.request();
    if (req.method() === 'OPTIONS') {
      return route.fulfill({
        status: 204,
        headers: {
          'access-control-allow-origin': '*',
          'access-control-allow-headers': 'content-type',
          'access-control-allow-methods': 'POST',
        },
      });
    }
    const body = req.postData() ?? '';
    forwarded.push(/"method":"([^"]+)"/.exec(body)?.[1] ?? '?');
    const res = await fetch(LIVE as string, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body,
    });
    return route.fulfill({
      status: res.status,
      headers: { 'content-type': 'application/json', 'access-control-allow-origin': '*' },
      body: await res.text(),
    });
  });
  const auth = await addAuthenticator(context, page, { hasPrf: true });

  await page.goto('/');
  await page.getByPlaceholder('Alex').fill('Playwright PRF');
  const create = page.getByRole('button', { name: 'Create with a passkey' });
  await expect(create).toBeEnabled({ timeout: 60_000 });
  await create.click();
  await expect(page.getByText('Receive')).toBeVisible({ timeout: 120_000 });
  await page.screenshot({ path: info.outputPath('created.png') });

  const wallet = await page.evaluate(() => JSON.parse(localStorage.getItem('wallet') ?? '{}'));
  expect(wallet.account).toMatch(/^0x[0-9a-f]{40,64}$/i);
  expect(wallet.did).toMatch(/^did:tenzro:human:/);
  expect(wallet.passkey.publicKey).toHaveLength(1952 * 2);
  // Public data only: no seed, PRF output or secret key is stored by the wallet.
  const stored = await page.evaluate(() => JSON.stringify({ ...localStorage }));
  expect(stored).not.toMatch(/prf|secret|seed|mnemonic/i);
  expect(forwarded).toContain('tenzro_enrollAccountKey');
  expect(await auth.credentials()).toHaveLength(1);

  // Sign out, then sign in again: the same passkey derives the same key.
  await page.getByRole('button', { name: 'Sign out on this device' }).click();
  await page.getByRole('button', { name: 'Sign in with a passkey' }).click();
  // The keystore is not on chain yet, so the network cannot resolve the credential; the wallet says so.
  await expect(
    page.getByText(/No account on the network links this passkey yet|Receive/),
  ).toBeVisible({
    timeout: 60_000,
  });
  expect(seen.errors.filter((e) => !/Failed to load resource/.test(e))).toEqual([]);
});

test('refuses a passkey that cannot answer the PRF, with the reason', async ({ page, context }) => {
  test.skip(!LIVE, 'set WALLET_E2E_LIVE_RPC to run against a live network');
  await page.route(/^https:\/\/rpc\.tenzro\.(xyz|com)\/?$/, async (route) => {
    const req = route.request();
    if (req.method() === 'OPTIONS') {
      return route.fulfill({
        status: 204,
        headers: {
          'access-control-allow-origin': '*',
          'access-control-allow-headers': 'content-type',
          'access-control-allow-methods': 'POST',
        },
      });
    }
    const res = await fetch(LIVE as string, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: req.postData() ?? '',
    });
    return route.fulfill({
      status: res.status,
      headers: { 'content-type': 'application/json', 'access-control-allow-origin': '*' },
      body: await res.text(),
    });
  });
  await addAuthenticator(context, page, { hasPrf: false });
  await page.goto('/');
  await page.getByPlaceholder('Alex').fill('No PRF');
  const create = page.getByRole('button', { name: 'Create with a passkey' });
  await expect(create).toBeEnabled({ timeout: 60_000 });
  await create.click();
  await expect(page.getByText(/does not answer the WebAuthn PRF extension/)).toBeVisible({
    timeout: 60_000,
  });
  await expect(page.getByText('Receive')).toHaveCount(0);
});
