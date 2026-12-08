// Slice 1: the devices list and linking a phone by QR. node tests/mock/devices.mjs chromium|firefox|webkit
import { BASE, ctl, create, device, must, noOverflow, pw, servers } from './lib.mjs';

const engine = process.argv[2] ?? 'chromium';
const stop = await servers();
const browser = await pw[engine].launch();
try {
  const a = await device(browser, engine);
  await create(a.page, 'Hilal Test');
  await a.page.goto(`${BASE}/devices`);
  await a.page.getByText('This device', { exact: true }).waitFor();
  await a.page.getByText('not written to the network yet').waitFor();
  must(true, 'off-chain wallet still lists this device and says why');
  await noOverflow(a.page, `${engine}-devices-1440`);

  const open = async () => {
    await a.page.getByRole('button', { name: 'Add a device' }).click();
    await a.page.locator('[data-qr]').waitFor();
    return a.page.locator('[data-qr]').getAttribute('data-qr');
  };
  const join = async (phone, url) => {
    await phone.page.goto(url);
    const tap = phone.page.getByRole('button', { name: 'Add this phone' });
    const waiting = phone.page.getByText('Check the number');
    await Promise.race([tap.waitFor(), waiting.waitFor()]);
    if (!(await waiting.isVisible())) await tap.click().catch(() => {});
    await waiting.waitFor();
    return phone.page.getByTestId('match-number').innerText();
  };

  // Refused: nothing is added.
  let url = await open();
  await noOverflow(a.page, `${engine}-qr-dialog`);
  const b = await device(browser, engine, { width: 390 });
  const n1 = await join(b, url);
  await a.page.getByText('wants to join').waitFor();
  must((await a.page.getByTestId('match-number').innerText()) === n1, 'same number on both screens');
  await noOverflow(b.page, `${engine}-phone-number-390`);
  // A second phone cannot reuse the code.
  const c = await device(browser, engine, { width: 390 });
  await c.page.goto(url);
  await c.page.getByText('already used').waitFor();
  must(true, 'a used code is refused in plain words');
  await a.page.getByRole('button', { name: 'Refuse' }).click();
  await b.page.getByText('refused', { exact: false }).first().waitFor();
  must(true, 'refusal reaches the phone');
  await a.page.keyboard.press('Escape');

  // Held: no sponsor, no balance.
  await ctl({ sponsor: false });
  url = await open();
  const d = await device(browser, engine, { width: 390, synced: true });
  await join(d, url);
  await a.page.getByRole('button', { name: 'The numbers match: approve' }).click();
  await a.page.getByText('Approved and kept on this device').waitFor({ timeout: 240_000 });
  await d.page.getByText('Approved, waiting for the network').waitFor();
  must(true, 'with no fee money the approval is kept, and both screens say so');
  await a.page.getByRole('button', { name: 'Done' }).click();
  await a.page.getByText('Approved, not on the network yet').waitFor();
  await noOverflow(a.page, `${engine}-devices-held`);

  // Sent: the fee is paid (the sponsor), the phone is linked.
  await ctl({ sponsor: true });
  await a.page.getByRole('button', { name: 'Discard' }).click();
  url = await open();
  const e = await device(browser, engine, { width: 390 });
  await join(e, url);
  await a.page.getByRole('button', { name: 'The numbers match: approve' }).click();
  await a.page.getByText('is linked').waitFor({ timeout: 240_000 });
  await e.page.getByText('This phone is linked').waitFor();
  await e.page.getByRole('button', { name: 'Open the wallet' }).click();
  await e.page.getByText('This device', { exact: true }).waitFor();
  must(true, 'phone linked and signed in, no code copied between devices');
  await noOverflow(e.page, `${engine}-phone-linked-390`);
  await a.page.getByRole('button', { name: 'Done' }).click();
  await a.page.getByText('Counts as a root').first().waitFor();
  must(true, 'the new device shows with its waiting period');

  // The typed short code, and a cancel from the phone side.
  await open();
  const short = await a.page.getByTestId('short-code').innerText();
  const f = await device(browser, engine, { width: 390 });
  await f.page.goto(`${BASE}/join`);
  await noOverflow(f.page, `${engine}-join-code-390`);
  await f.page.getByPlaceholder('ABCDE-23456').fill(short);
  await f.page.getByRole('button', { name: 'Continue' }).click();
  const tap = f.page.getByRole('button', { name: 'Add this phone' });
  const waiting = f.page.getByText('Check the number');
  await Promise.race([tap.waitFor(), waiting.waitFor()]);
  if (!(await waiting.isVisible())) await tap.click().catch(() => {});
  await waiting.waitFor();
  await f.page.getByRole('button', { name: 'Cancel' }).click();
  await a.page.getByText('request was cancelled').waitFor();
  must(true, 'short code works and the phone can cancel');
  await f.page.goto(`${BASE}/join`);
  await f.page.getByPlaceholder('ABCDE-23456').fill('AAAAA-AAAAA');
  await f.page.getByRole('button', { name: 'Continue' }).click();
  await f.page.getByText('No such code').waitFor();
  must(true, 'a wrong code is refused');
  const errs = [a, b, c, d, e, f].flatMap((x) => x.errors);
  must(errs.length === 0, `no page errors ${errs.slice(0, 3).join(' | ')}`);
  console.log(engine, 'DEVICES PASS');
} catch (e) {
  console.log(engine, 'FAIL', String(e.message).slice(0, 600));
  console.log('unknown rpc', (await ctl({})).unknown);
  for (const [i, ctx] of browser.contexts().entries()) {
    const p = ctx.pages()[0];
    console.log(i, p?.url(), (await p?.locator('body').innerText().catch(() => ''))?.slice(-300).replace(/\n/g, ' | '));
  }
  process.exitCode = 1;
} finally {
  await browser.close();
  stop();
}
