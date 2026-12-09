// Slice 4: recovery key file round trip, wrong passphrase, cancel, waiting
// period, recovery email (no control by itself; changes delayed and told).
import { readFileSync } from 'node:fs';
import { BASE, create, ctl, device, mails, must, noOverflow, pw, servers } from './lib.mjs';

const engine = process.argv[2] ?? 'chromium';
const PASS = 'river candle orbit maple stone';
const stop = await servers();
const browser = await pw[engine].launch();
const linkIn = (m) => /(http\S+#\S+)/.exec(m.text)[1];
try {
  const a = await device(browser, engine, { width: 390 });
  const p = a.page;
  await create(p, 'Hilal Test');
  await p.goto(`${BASE}/recovery`);
  await p.getByText('How protected is this wallet').waitFor();
  await noOverflow(p, `${engine}-recovery-390`);

  // Recovery email: confirmed by link.
  await p.getByLabel('Email address').fill('old@example.test');
  await p.locator('#email').getByRole('button', { name: 'Approve with passkey' }).click();
  await p.getByText('We sent a confirmation link').waitFor();
  must(mails().at(-1).to === 'old@example.test', 'confirmation mail goes to the new address');
  const other = await device(browser, engine, { width: 390 });
  await other.page.goto(linkIn(mails().at(-1)));
  await other.page.getByText('Your recovery email is confirmed').waitFor();
  must(true, 'address confirmed by its link');
  await p.reload();
  await p.getByText('Confirmed: o…@example.test').waitFor();
  const before = mails().length;
  await p.getByLabel('New address').fill('new@example.test');
  await p.locator('#email').getByRole('button', { name: 'Approve with passkey' }).click();
  await p.getByText('Changing to n…@example.test').waitFor();
  const sent = mails().slice(before);
  must(sent.some((m) => m.to === 'old@example.test' && m.text.includes('#stop=')), 'the old address is told of the change');
  await other.page.goto('about:blank');
  await other.page.goto(linkIn(sent.find((m) => m.to === 'new@example.test')));
  await other.page.getByText('It takes over on').waitFor();
  await p.reload();
  await p.getByText('Confirmed: o…@example.test').waitFor();
  must(true, 'the change is delayed: the old address stays');
  await p.getByRole('button', { name: 'Stop this change' }).click();
  await p.getByText('Changing to').waitFor({ state: 'hidden' });
  must(true, 'a device can stop the change');

  // Recovery key file.
  await p.getByRole('button', { name: 'Create a recovery key file' }).click();
  await p.getByLabel('Passphrase', { exact: false }).first().fill('short');
  await p.getByText('Too short').waitFor();
  await p.getByLabel('Passphrase', { exact: false }).first().fill(PASS);
  await p.getByLabel('The same passphrase again').fill(PASS);
  const [dl] = await Promise.all([
    p.waitForEvent('download', { timeout: 240_000 }),
    p.getByRole('button', { name: 'Approve with passkey and download' }).click(),
  ]);
  const file = readFileSync(await dl.path(), 'utf8');
  await p.getByText('registered on your account').waitFor();
  must(!file.includes(PASS) && JSON.parse(file).kdf.name === 'argon2id', 'file is encrypted with argon2id');
  await noOverflow(p, `${engine}-keyfile-390`);
  await p.goto(`${BASE}/devices`);
  await p.getByText('Recovery key file, created', { exact: false }).waitFor();
  must(true, 'Devices lists the recovery key file');
  const account = JSON.parse(file).account;

  // Email alone gives no control.
  const c = await device(browser, engine, { width: 390 });
  await c.page.goto(`${BASE}/recover`);
  await c.page.waitForTimeout(3000); // typing before the page is interactive is lost
  await c.page.getByLabel('Email address').fill('old@example.test');
  const n = mails().length;
  await c.page.getByRole('button', { name: 'Send the link' }).click();
  await c.page.getByText('a link is on its way').waitFor();
  const mail = mails()[n];
  await c.page.goto('about:blank');
  await c.page.goto(linkIn(mail));
  await c.page.getByText('The link alone gives no control').waitFor();
  must((await c.page.getByPlaceholder('0x...').inputValue()) === account, 'the link names the account');
  must((await c.page.evaluate(() => localStorage.getItem('wallet'))) === null, 'email alone does not grant control');
  await noOverflow(c.page, `${engine}-recover-390`);

  // Restore with the file: wrong passphrase refused, right one starts a recovery that waits.
  await c.page.getByRole('button', { name: 'Use my recovery key file' }).click();
  await c.page.locator('input[type=file]').setInputFiles({ name: 'k.json', mimeType: 'application/json', buffer: Buffer.from(file) });
  await c.page.getByLabel('Passphrase').fill('not the passphrase at all');
  await c.page.getByRole('button', { name: 'Open and recover' }).click();
  await c.page.getByText('Wrong passphrase').waitFor({ timeout: 120_000 });
  must(true, 'wrong passphrase refused');
  await c.page.getByLabel('Passphrase').fill(PASS);
  await c.page.getByRole('button', { name: 'Open and recover' }).click();
  await c.page.getByText('Recovering', { exact: true }).waitFor({ timeout: 240_000 });
  await c.page.getByText(/in (48|47) hours/).first().waitFor();
  must((await c.page.getByRole('button', { name: 'Open my wallet' }).count()) === 0, 'the waiting period is honoured: no control yet');

  // The existing device is told and cancels.
  await p.goto(`${BASE}/requests`);
  await p.getByText('A recovery would add').waitFor();
  await p.getByRole('button', { name: 'Cancel recovery' }).first().click();
  await p.getByText('A recovery would add').waitFor({ state: 'hidden', timeout: 240_000 });
  must(true, 'cancel from an existing device stops the recovery');

  // Export the wallet key, sign out, sign in with the file alone.
  await p.goto(`${BASE}/recovery`);
  await p.getByText('Turn on key export').click();
  const box = p.locator('input[type=password]');
  await box.nth(0).fill(PASS);
  await box.nth(1).fill(PASS);
  const [dl2] = await Promise.all([
    p.waitForEvent('download', { timeout: 240_000 }),
    p.getByRole('button', { name: 'Approve with passkey and export' }).click(),
  ]);
  const walletFile = readFileSync(await dl2.path(), 'utf8');
  const d = await device(browser, engine);
  await d.page.goto(`${BASE}/recover`);
  await d.page.waitForTimeout(3000);
  await d.page.getByRole('button', { name: 'Use my recovery key file' }).click();
  await d.page.locator('input[type=file]').setInputFiles({ name: 'w.json', mimeType: 'application/json', buffer: Buffer.from(walletFile) });
  await d.page.getByLabel('Passphrase').fill(PASS);
  await d.page.getByRole('button', { name: 'Open and recover' }).click();
  await d.page.waitForFunction(() => localStorage.getItem('wallet')?.includes('fromKeyFile'), null, { timeout: 120_000 });
  must((await d.page.evaluate(() => JSON.parse(localStorage.getItem('wallet')).account)) === account, 'an exported key signs in without any passkey');
  const errs = [a, c, d, other].flatMap((x) => x.errors);
  must(errs.length === 0, `no page errors ${errs.slice(0, 3).join(' | ')}`);
  console.log(engine, 'RECOVERY PASS');
} catch (e) {
  console.log(engine, 'FAIL', String(e.message).slice(0, 600));
  console.log('unknown rpc', (await ctl({})).unknown);
  for (const ctx of browser.contexts()) {
    const pg = ctx.pages()[0];
    console.log(pg?.url(), (await pg?.locator('body').innerText().catch(() => ''))?.slice(0, 700).replace(/\n/g, ' | '));
  }
  process.exitCode = 1;
} finally {
  await browser.close();
  stop();
}
