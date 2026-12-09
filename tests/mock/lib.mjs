// Shared by the browser journeys: the two servers, devices with their own
// passkeys, and small checks. PLAYWRIGHT names the playwright-core to load.
import { spawn } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
export const pw = require(process.env.PLAYWRIGHT ?? 'playwright-core');
export const BASE = 'http://localhost:4391';
const DIST = process.env.WALLET_DIST ?? fileURLToPath(new URL('../../apps/web/dist', import.meta.url));
const TMP = process.env.WALLET_TMP ?? '/tmp/wallet-mock';
export const MAIL = `${TMP}/mail.jsonl`;
export const SHOTS = `${TMP}/shots`;

export async function servers(extra = {}) {
  rmSync(TMP, { recursive: true, force: true });
  mkdirSync(SHOTS, { recursive: true });
  const node = spawn('node', [fileURLToPath(new URL('node.mjs', import.meta.url))], { stdio: 'inherit' });
  const host = spawn('node', [`${DIST}/server.mjs`], {
    cwd: DIST,
    stdio: ['ignore', 'ignore', 'inherit'],
    env: {
      ...process.env, PORT: '4391', HOST: '127.0.0.1', WALLET_ORIGIN: BASE, WALLET_RPC: 'http://127.0.0.1:8591',
      WALLET_CONNECT_SRC: "'self' http://127.0.0.1:* http://localhost:*", MAIL_SINK: MAIL, WALLET_STATE_DIR: `${TMP}/state`, ...extra,
    },
  });
  for (let i = 0; i < 50; i++) {
    try { await fetch(BASE); await ctl({}); break; } catch { await new Promise((r) => setTimeout(r, 100)); }
  }
  return () => { node.kill(); host.kill(); };
}

export const ctl = (o) => fetch('http://127.0.0.1:8591/ctl', { method: 'POST', body: JSON.stringify(o) }).then((r) => r.json());
export const mails = () => { try { return readFileSync(MAIL, 'utf8').trim().split('\n').map((l) => JSON.parse(l)); } catch { return []; } };

// A software passkey for engines without a virtual authenticator.
function standIn(synced) {
  const b64 = (u) => btoa(String.fromCharCode(...u));
  const un = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
  const keys = () => JSON.parse(localStorage.getItem('__auth') ?? '[]');
  const cat = (...a) => Uint8Array.from(a.flatMap((x) => [...x]));
  const hash = async (b) => new Uint8Array(await crypto.subtle.digest('SHA-256', b));
  const prfOf = async (secret, salt) => {
    const k = await crypto.subtle.importKey('raw', secret, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
    return crypto.subtle.sign('HMAC', k, salt);
  };
  const create = async ({ publicKey: o }) => {
    const id = crypto.getRandomValues(new Uint8Array(16));
    const secret = crypto.getRandomValues(new Uint8Array(32));
    localStorage.setItem('__auth', JSON.stringify([...keys(), { id: b64(id), rp: o.rp.id, secret: b64(secret) }]));
    const auth = cat(await hash(new TextEncoder().encode(o.rp.id)), [synced ? 0x5d : 0x45, 0, 0, 0, 0], new Uint8Array(16).fill(170), [0, 16], id,
      [0xa5, 1, 2, 3, 0x26, 0x20, 1, 0x21, 0x58, 0x20], crypto.getRandomValues(new Uint8Array(32)), [0x22, 0x58, 0x20], crypto.getRandomValues(new Uint8Array(32)));
    const salt = o.extensions?.prf?.eval?.first;
    const first = salt ? await prfOf(secret, salt) : null;
    return { id: b64(id), type: 'public-key', rawId: id.buffer, authenticatorAttachment: 'platform',
      getClientExtensionResults: () => ({ prf: first ? { enabled: true, results: { first } } : { enabled: true } }),
      response: { getPublicKey: () => new ArrayBuffer(91), getAuthenticatorData: () => auth.buffer, getTransports: () => ['internal'] } };
  };
  const get = async ({ publicKey: o }) => {
    const allow = o.allowCredentials?.[0]?.id;
    const want = allow ? b64(new Uint8Array(allow.buffer ?? allow)) : null;
    const k = want ? keys().find((x) => x.id === want) : keys().at(-1);
    if (!k) throw new DOMException('no such credential', 'NotAllowedError');
    const salt = o.extensions?.prf?.eval?.first;
    const first = salt ? await prfOf(un(k.secret), salt) : null;
    return { rawId: un(k.id).buffer, type: 'public-key',
      getClientExtensionResults: () => (first ? { prf: { results: { first } } } : {}),
      response: { authenticatorData: new ArrayBuffer(37), clientDataJSON: new ArrayBuffer(2), signature: new ArrayBuffer(8), userHandle: null } };
  };
  Object.defineProperty(navigator, 'credentials', { configurable: true, value: { create, get } });
}

/** One device: its own storage and its own passkeys. */
export async function device(browser, engine, { width = 1440, synced = false, ua } = {}) {
  const context = await browser.newContext({ viewport: { width, height: 900 }, serviceWorkers: 'block', acceptDownloads: true, ...(ua ? { userAgent: ua } : {}) });
  if (engine !== 'chromium') await context.addInitScript(standIn, synced);
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => {
    // WebKit reports a request cancelled by leaving the page this way.
    if (!e.message.includes('due to access control checks')) errors.push(e.message);
  });
  if (engine === 'chromium') {
    const cdp = await context.newCDPSession(page);
    await cdp.send('WebAuthn.enable', { enableUI: false });
    await cdp.send('WebAuthn.addVirtualAuthenticator', { options: { protocol: 'ctap2', ctap2Version: 'ctap2_1', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true, hasPrf: true } });
  }
  page.setDefaultTimeout(120_000);
  return { context, page, errors };
}

export async function create(page, name) {
  await page.goto(BASE);
  await page.getByPlaceholder('Alex').fill(name);
  await page.getByRole('button', { name: 'Create with a passkey' }).click();
  await page.getByText('Receive', { exact: true }).waitFor({ timeout: 240_000 });
}

export async function noOverflow(page, name) {
  const over = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  if (over > 0) throw new Error(`${name}: overflows by ${over}px`);
  await page.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: true });
}

export function must(ok, what) {
  if (!ok) throw new Error(`failed: ${what}`);
  console.log('  ok', what);
}
