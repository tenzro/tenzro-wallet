// Slices 2 and 3: identity -> wallet -> agent | machine, the three levels, requests and activity.
import { execFile } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { BASE, create, ctl, device, must, noOverflow, pw, servers } from './lib.mjs';

const engine = process.argv[2] ?? 'chromium';
const DIST = process.env.WALLET_DIST ?? new URL('../../apps/web/dist', import.meta.url).pathname;
const stop = await servers();
const browser = await pw[engine].launch();
try {
  const a = await device(browser, engine, { width: 390 });
  const p = a.page;
  await create(p, 'Hilal Test');
  await p.goto(`${BASE}/agents`);
  await p.waitForURL('**/identities');
  await p.getByText('You own no other identity yet').waitFor();
  must(true, '/agents opens Identities; empty page shows the tree');
  await noOverflow(p, `${engine}-identities-empty-390`);

  await p.getByRole('button', { name: 'New identity' }).first().click();
  await p.getByPlaceholder('Research helper').fill('Research helper');
  await p.getByRole('button', { name: 'Approve with passkey' }).click();
  await p.getByRole('button', { name: 'Link the wallet' }).click();
  await p.getByRole('button', { name: 'Advanced' }).waitFor({ timeout: 300_000 });
  must(true, 'identity then wallet, each with a passkey approval');
  // The warning cannot be skipped.
  await p.getByRole('radio', { name: /^On its own/ }).check();
  const go = p.getByRole('dialog').getByRole('button', { name: 'Approve with passkey' });
  must(await go.isDisabled(), 'on its own: approve is disabled until the warning is confirmed');
  await noOverflow(p, `${engine}-agent-warning-390`);
  await p.getByRole('checkbox').check();
  must(!(await go.isDisabled()), 'confirming enables it');
  await p.getByRole('radio', { name: /^Within limits I set/ }).check();
  await go.click();
  await p.getByRole('dialog').waitFor({ state: 'hidden' });
  await p.getByRole('button', { name: /Research helper/ }).click();
  await p.getByText('No node on the network runs agents yet').waitFor();
  must(true, 'agent saved and says what it waits for');
  await noOverflow(p, `${engine}-identity-card-390`);
  await p.getByRole('button', { name: 'Pause' }).click();
  await p.getByText('paused ·', { exact: false }).first().waitFor();
  must(true, 'pause works');

  // A machine, enrolled by its command.
  await p.getByRole('button', { name: 'Add a machine' }).click();
  const command = await p.getByRole('dialog').locator('textarea').inputValue();
  const code = /node join-machine\.mjs (\S+)/.exec(command)[1];
  let out = '';
  const child = execFile('node', [`${DIST}/public/join-machine.mjs`, code, BASE], { cwd: process.env.WALLET_TMP ?? '/tmp/wallet-mock' });
  child.stdout.on('data', (d) => (out += d));
  child.stderr.on('data', (d) => (out += d));
  child.on('exit', (c) => console.log('  machine script exit', c, out.trim().slice(0, 300)));
  const done = new Promise((r) => child.on('exit', r));
  await p.getByText('wants to be linked').waitFor();
  const shown = await p.getByTestId('match-number').innerText();
  await p.getByRole('dialog').getByRole('button', { name: 'The numbers match: approve' }).click();
  must((await done) === 0 && out.includes(shown), 'machine shows the same number and is told it is linked');
  await p.getByText('Linked by your signed approval').waitFor();
  must(true, 'machine card says it is not on the network yet');

  await p.goto(`${BASE}/requests`);
  await p.getByText('Waiting for the network, nothing for you to do').waitFor();
  await noOverflow(p, `${engine}-requests-390`);

  // A held action, approved and refused in place.
  const account = await p.evaluate(() => JSON.parse(localStorage.getItem('wallet')).account);
  await p.evaluate((acc) => {
    const k = `wallet.book.${acc}`;
    const b = JSON.parse(localStorage.getItem(k));
    const mk = (id, amount, at) => ({ id, identity: b.identities[0].id, action: { kind: 'pay', amount }, why: 'Over today’s budget.', at, state: 'waiting' });
    b.held = [mk('1', 7, Date.now()), mk('2', 8, Date.now()), mk('3', 9, Date.now() - 25 * 3600_000)];
    localStorage.setItem(k, JSON.stringify(b));
  }, account);
  await p.reload();
  await p.getByText('asks to pay $7').waitFor();
  must((await p.getByText('asks to pay $9').count()) === 0, 'a lapsed request can no longer be answered');
  await p.getByRole('button', { name: 'Approve' }).first().click();
  await p.getByText('asks to pay $7').waitFor({ state: 'hidden' });
  await p.getByRole('button', { name: 'Refuse' }).first().click();
  await p.getByText('Nothing is waiting for you').waitFor();
  must(true, 'held actions approved and refused');

  await p.goto(`${BASE}/activity`);
  await p.getByText('Received from', { exact: false }).first().waitFor();
  await p.getByText('Created the identity', { exact: false }).waitFor();
  await noOverflow(p, `${engine}-activity-390`);
  const [dl] = await Promise.all([p.waitForEvent('download'), p.getByRole('button', { name: 'Export CSV' }).click()]);
  const csv = readFileSync(await dl.path(), 'utf8');
  must(csv.startsWith('date,kind') && csv.includes('Research helper'), 'CSV export has the records');
  await p.getByLabel('Kind').selectOption('money out');
  must((await p.getByText('Created the identity', { exact: false }).count()) === 0, 'filter by kind');
  await p.setViewportSize({ width: 1440, height: 900 });
  await p.goto(`${BASE}/identities`);
  await p.getByRole('button', { name: /^You/ }).waitFor();
  await noOverflow(p, `${engine}-identities-1440`);
  // Keyboard: the card header opens and closes with Enter.
  const header = p.getByRole('button', { name: /^You/ });
  const before = await header.getAttribute('aria-expanded');
  await header.focus();
  await p.keyboard.press('Enter');
  must((await header.getAttribute('aria-expanded')) !== before, 'cards work from the keyboard');
  must(a.errors.length === 0, `no page errors ${a.errors.slice(0, 3).join(' | ')}`);
  console.log(engine, 'IDENTITIES PASS');
} catch (e) {
  console.log(engine, 'FAIL', String(e.message).slice(0, 600));
  console.log('unknown rpc', (await ctl({})).unknown);
  for (const ctx of browser.contexts()) {
    const pg = ctx.pages()[0];
    console.log(pg?.url(), (await pg?.locator('body').innerText().catch(() => ''))?.slice(-500).replace(/\n/g, ' | '));
  }
  process.exitCode = 1;
} finally {
  await browser.close();
  stop();
}
