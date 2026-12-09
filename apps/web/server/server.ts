/**
 * The wallet's host: the static export plus three small things a static site
 * cannot do. None of them holds authority over any account.
 *
 *  - link mailbox: carries a "join" request between two devices. Contents are
 *    encrypted with the code in the QR, which never reaches this server.
 *  - notices: what an account's own devices should hear about.
 *  - recovery email: where notices go, and one way to START a recovery. It
 *    only ever hands back the account's public record.
 */

import { createHash, randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import { type IncomingMessage, type ServerResponse, createServer } from 'node:http';
import { extname, join, normalize } from 'node:path';

import { ml_dsa65 } from '@noble/post-quantum/ml-dsa.js';
import { messageRepresentative } from 'tenzro-sdk';

const env = process.env;
const PORT = Number(env.PORT ?? 4173);
const HOST = env.HOST ?? '127.0.0.1';
const ROOT = join(env.WALLET_ROOT ?? join(process.cwd(), 'public'), '/');
const STATE_DIR = env.FURCATE_STATE_DIR ?? env.WALLET_STATE_DIR ?? join(process.cwd(), 'state');
const RPC = env.WALLET_RPC ?? 'https://rpc.tenzro.com';
const ORIGIN = env.WALLET_ORIGIN ?? 'https://wallet.tenzro.com';
const CONNECT = env.WALLET_CONNECT_SRC ?? "'self' https://rpc.tenzro.com https://api.tenzro.com https://wallet.tenzro.xyz";
const LINK_TTL = Number(env.LINK_TTL_MS ?? 5 * 60_000);
const EMAIL_DELAY = Number(env.EMAIL_CHANGE_DELAY_MS ?? 48 * 3_600_000);
const TOKEN_TTL = 24 * 3_600_000;

// ── State ───────────────────────────────────────────────────────────

interface Notice {
  id: string;
  at: number;
  type: string;
  box?: string | undefined;
  ref?: string | undefined;
}

interface EmailRecord {
  account: string;
  channel: string;
  record: unknown;
  anchor: unknown;
  email: string | null;
  /** A new or removed address that waits: confirmed by link, then delayed. */
  next: { email: string | null; confirmed: boolean; effectiveAt: number } | null;
  alerted?: number;
}

interface State {
  emails: Record<string, EmailRecord>;
  notices: Record<string, Notice[]>;
  tokens: Record<string, { kind: string; account: string; at: number }>;
  /** Encrypted names, filed under a hash; the host cannot read them. */
  books: Record<string, { box: string; at: number }>;
}

mkdirSync(STATE_DIR, { recursive: true });
const STATE_FILE = join(STATE_DIR, 'wallet-state.json');
let state: State = { emails: {}, notices: {}, tokens: {}, books: {} };
try {
  state = { ...state, ...JSON.parse(readFileSync(STATE_FILE, 'utf8')) };
} catch {
  // first start
}
function save() {
  writeFileSync(`${STATE_FILE}.tmp`, JSON.stringify(state), { mode: 0o600 });
  renameSync(`${STATE_FILE}.tmp`, STATE_FILE);
}

const sha = (s: string) => createHash('sha256').update(s).digest('hex');
const token = () => randomBytes(24).toString('base64url');

// ── Link mailbox (memory only) ──────────────────────────────────────

interface Link {
  v: number;
  state: 'open' | 'asked' | 'approved' | 'held' | 'refused' | 'cancelled';
  host: string;
  guest: string | null;
  channel: string | null;
  invite: string;
  request: string | null;
  answer: string | null;
  expiresAt: number;
  waiters: Set<() => void>;
}

const links = new Map<string, Link>();
const channelWaiters = new Map<string, Set<() => void>>();

function bump(link: Link) {
  link.v++;
  for (const w of link.waiters) w();
}

function notify(channel: string, n: Omit<Notice, 'id' | 'at'>) {
  const list = (state.notices[channel] ??= []);
  list.push({ ...n, id: token().slice(0, 12), at: Date.now() });
  state.notices[channel] = list.slice(-50);
  save();
  for (const w of channelWaiters.get(channel) ?? []) w();
}

function wait(set: Set<() => void>, ms: number, res: ServerResponse): Promise<void> {
  return new Promise((done) => {
    const end = () => {
      clearTimeout(t);
      set.delete(end);
      done();
    };
    const t = setTimeout(end, ms);
    set.add(end);
    res.once('close', end);
  });
}

// ── Mail ────────────────────────────────────────────────────────────

async function mail(to: string, subject: string, text: string) {
  if (env.MAIL_SINK) {
    writeFileSync(env.MAIL_SINK, `${JSON.stringify({ to, subject, text })}\n`, { flag: 'a' });
    return;
  }
  if (!env.RESEND_API_KEY || !env.MAIL_FROM) throw new Refusal(503, 'mail-off', 'This wallet cannot send mail yet.');
  const r = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { authorization: `Bearer ${env.RESEND_API_KEY}`, 'content-type': 'application/json' },
    body: JSON.stringify({ from: env.MAIL_FROM, to: [to], subject, text }),
  });
  if (!r.ok) throw new Refusal(502, 'mail-failed', 'The mail could not be sent. Try again.');
}
const mailOn = () => Boolean(env.MAIL_SINK || (env.RESEND_API_KEY && env.MAIL_FROM));
const quietMail = (to: string, s: string, t: string) => mail(to, s, t).catch(() => console.error('mail failed'));

function link(kind: string, account: string, page: string): string {
  const t = token();
  state.tokens[sha(t)] = { kind, account, at: Date.now() };
  save();
  // In the fragment, so it is never in a server or proxy log.
  return `${ORIGIN}${page}#${kind}=${t}`;
}

function takeToken(t: unknown, kind: string, consume = true) {
  const key = sha(String(t));
  const found = state.tokens[key];
  if (!found || found.kind !== kind || Date.now() - found.at > TOKEN_TTL) {
    throw new Refusal(410, 'link-used', 'This link has expired or was already used.');
  }
  if (consume) {
    delete state.tokens[key];
    save();
  }
  return found;
}

/** Applies a waiting address change whose delay has passed. */
function settle(r: EmailRecord) {
  if (r.next?.confirmed && Date.now() >= r.next.effectiveAt) {
    r.email = r.next.email;
    r.next = null;
    save();
  }
  return r;
}

// ── Requests ────────────────────────────────────────────────────────

class Refusal extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

const hits = new Map<string, number[]>();
function limit(key: string, max: number, windowMs: number) {
  const now = Date.now();
  const list = (hits.get(key) ?? []).filter((t) => now - t < windowMs);
  if (list.length >= max) throw new Refusal(429, 'slow-down', 'Too many tries. Wait a few minutes.');
  list.push(now);
  hits.set(key, list);
}

async function body(req: IncomingMessage): Promise<Record<string, unknown>> {
  let size = 0;
  const parts: Buffer[] = [];
  for await (const c of req) {
    size += (c as Buffer).length;
    if (size > 64_000) throw new Refusal(413, 'too-large', 'Too large.');
    parts.push(c as Buffer);
  }
  try {
    return JSON.parse(Buffer.concat(parts).toString() || '{}');
  } catch {
    throw new Refusal(400, 'bad-request', 'Bad request.');
  }
}

const text = (v: unknown, max = 32_000): string => {
  if (typeof v !== 'string' || !v || v.length > max) throw new Refusal(400, 'bad-request', 'Bad request.');
  return v;
};
const hex64 = (v: unknown) => {
  const s = text(v, 64);
  if (!/^[0-9a-f]{32,64}$/.test(s)) throw new Refusal(400, 'bad-request', 'Bad request.');
  return s;
};
const EMAIL = /^[^\s@<>,;]+@[^\s@<>,;]+\.[^\s@<>,;]+$/;
const mask = (e: string | null | undefined) => (e ? e.replace(/^(.).*(@.*)$/, '$1…$2') : null);
const bare = (h: string) => h.replace(/^0x/, '').toLowerCase();

const used = new Set<string>();

/** A statement signed by a passkey that the network says acts for the account. */
async function signed(b: Record<string, unknown>, op: string) {
  const statement = text(b.statement);
  const publicKey = bare(text(b.publicKey, 4000));
  const signature = bare(text((b.signature as { ml_dsa?: string })?.ml_dsa, 7000));
  const s = JSON.parse(statement) as {
    op: string;
    at: number;
    account: string;
    anchor: unknown;
    channel: string;
    email?: string;
    record?: unknown;
  };
  if (s.op !== op || Math.abs(Date.now() - s.at) > 10 * 60_000 || used.has(sha(signature))) {
    throw new Refusal(401, 'stale', 'This approval is out of date. Approve again.');
  }
  const mPrime = await messageRepresentative(
    new TextEncoder().encode('tenzro/wallet/relay'),
    new TextEncoder().encode(statement),
  );
  const ok = ml_dsa65.verify(Buffer.from(signature, 'hex'), mPrime, Buffer.from(publicKey, 'hex'), {
    context: new TextEncoder().encode('TENZRO-MLDSA65-SHA512'),
  });
  if (!ok) throw new Refusal(401, 'bad-signature', 'The approval does not verify.');
  const view = await keystore(s.account, s.anchor);
  if (!view?.keystore?.credentials?.some((c) => bare(c.public_key) === publicKey)) {
    throw new Refusal(401, 'not-a-signer', 'That passkey does not act for this account.');
  }
  used.add(sha(signature));
  return s;
}

interface View {
  keystore?: {
    credentials?: { public_key: string }[];
    pending_recovery?: { ready_at_ms: number } | null;
  } | null;
}

async function keystore(account: string, anchor: unknown): Promise<View | null> {
  const call = async (params: unknown) => {
    const r = await fetch(RPC, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tenzro_getKeystore', params }),
      signal: AbortSignal.timeout(30_000),
    });
    return ((await r.json()) as { result?: View }).result ?? null;
  };
  const now = await call({ account });
  if (now?.keystore || !anchor) return now;
  return call({ account, anchor });
}

async function api(req: IncomingMessage, res: ServerResponse, url: URL): Promise<unknown> {
  const ip = String(req.headers['x-forwarded-for'] ?? req.socket.remoteAddress).split(',').pop()?.trim() ?? '';
  const [, , area, id, verb] = url.pathname.split('/');
  const now = Date.now();
  const post = req.method === 'POST';
  if (post && req.headers.origin && req.headers.origin !== ORIGIN) {
    throw new Refusal(403, 'origin', 'Not allowed from this page.');
  }

  if (area === 'book') {
    const place = sha(hex64(id));
    if (!post) return { box: state.books[place]?.box ?? null };
    limit(`book:${ip}`, 120, 600_000);
    const b = await body(req);
    const box = text(b.box, 60_000);
    if (!state.books[place]) {
      limit(`book-new:${ip}`, 12, 3_600_000);
      if (Object.keys(state.books).length >= 20_000) throw new Refusal(507, 'full', 'No room for more.');
    }
    state.books[place] = { box, at: now };
    save();
    return { ok: true };
  }

  if (area === 'link') {
    const key = hex64(id);
    const found = links.get(key);
    if (post && !verb) {
      limit(`new:${ip}`, 30, 600_000);
      const b = await body(req);
      if (found || links.size > 2000) throw new Refusal(409, 'taken', 'Try a new code.');
      const l: Link = {
        v: 1,
        state: 'open',
        host: sha(text(b.token, 200)),
        guest: null,
        channel: b.channel ? hex64(b.channel) : null,
        invite: text(b.box),
        request: null,
        answer: null,
        expiresAt: now + LINK_TTL,
        waiters: new Set(),
      };
      links.set(key, l);
      return { expiresAt: l.expiresAt };
    }
    // Guessing codes is limited; a device waiting on its own code is not.
    if (!found) {
      limit(`miss:${ip}`, 20, 600_000);
      throw new Refusal(404, 'unknown', 'No such code. Check it, or ask for a new one.');
    }
    const l = found;
    if (now > l.expiresAt && l.state !== 'approved' && l.state !== 'held') {
      throw new Refusal(410, 'expired', 'This code has expired. Ask for a new one.');
    }
    if (!post) {
      const since = Number(url.searchParams.get('v') ?? 0);
      if (since >= l.v) await wait(l.waiters, Math.min(20_000, Math.max(0, l.expiresAt - now) + 50), res);
      return { v: l.v, state: l.state, invite: l.invite, request: l.request, answer: l.answer, expiresAt: l.expiresAt };
    }
    const b = await body(req);
    // "This was not me": any of the account's devices may stop a request.
    const household = Boolean(b.channel && l.channel === sha(`tenzro-channel|${hex64(b.channel)}`));
    const mine = household ? l.host : sha(text(b.token, 200));
    if (verb === 'ask') {
      if (l.state !== 'open') throw new Refusal(409, 'used', 'This code was already used. Ask for a new one.');
      l.state = 'asked';
      l.guest = mine;
      l.request = text(b.box);
      if (l.channel) notify(l.channel, { type: 'asked', ref: key });
    } else if (verb === 'answer') {
      const to = text(b.state, 10) as Link['state'];
      if (mine !== l.host) throw new Refusal(403, 'not-yours', 'Not allowed.');
      if (l.state !== 'asked' || !['approved', 'held', 'refused'].includes(to)) {
        throw new Refusal(409, 'used', 'This request is no longer waiting.');
      }
      l.state = to;
      l.answer = b.box ? text(b.box) : null;
    } else if (verb === 'cancel') {
      if (mine !== l.host && mine !== l.guest) throw new Refusal(403, 'not-yours', 'Not allowed.');
      if (l.state === 'open' || l.state === 'asked') l.state = 'cancelled';
    } else throw new Refusal(404, 'unknown', 'Not found.');
    bump(l);
    return { v: l.v, state: l.state };
  }

  if (area === 'notices') {
    // The channel is derived from a secret only the account's devices hold.
    const channel = sha(`tenzro-channel|${hex64(id)}`);
    if (post) {
      limit(`notice:${ip}`, 60, 600_000);
      const b = await body(req);
      const type = text(b.type, 40);
      notify(channel, { type, box: b.box ? text(b.box, 4000) : undefined, ref: b.ref ? text(b.ref, 200) : undefined });
      const r = Object.values(state.emails).find((e) => e.channel === channel);
      if (r && settle(r).email && ['added', 'held', 'recovery-started', 'key-file'].includes(type)) {
        limit(`alert:${r.account}`, 6, 3_600_000);
        const what = {
          added: 'A new device was added to your wallet.',
          held: 'A new device was approved for your wallet. It is not on the network yet.',
          'recovery-started': 'A recovery of your wallet was started.',
          'key-file': 'A recovery key file was created or removed for your wallet.',
        }[type];
        await quietMail(r.email as string, 'Your wallet changed', `${what}\n\nIf this was not you, open ${ORIGIN}/requests on one of your devices now.`);
      }
      return {};
    }
    const since = Number(url.searchParams.get('since') ?? 0);
    let list = (state.notices[channel] ?? []).filter((n) => n.at > since);
    if (!list.length && url.searchParams.get('wait')) {
      const set = channelWaiters.get(channel) ?? new Set();
      channelWaiters.set(channel, set);
      await wait(set, 20_000, res);
      list = (state.notices[channel] ?? []).filter((n) => n.at > since);
    }
    return { notices: list };
  }

  if (area === 'email') {
    if (id === 'status' && !post) {
      const channel = sha(`tenzro-channel|${hex64(url.searchParams.get('channel'))}`);
      const r = Object.values(state.emails).find((e) => e.channel === channel);
      if (r) settle(r);
      return {
        available: mailOn(),
        email: mask(r?.email),
        waiting: r?.next
          ? { email: mask(r.next.email), confirmed: r.next.confirmed, effectiveAt: r.next.effectiveAt }
          : null,
      };
    }
    if (!post) throw new Refusal(404, 'unknown', 'Not found.');
    limit(`email:${ip}`, 12, 3_600_000);
    const b = await body(req);
    if (id === 'set' || id === 'remove') {
      if (!mailOn()) throw new Refusal(503, 'mail-off', 'This wallet cannot send mail yet.');
      const s = await signed(b, `email-${id}`);
      const email = id === 'set' ? text(s.email, 200).trim().toLowerCase() : null;
      if (email !== null && !EMAIL.test(email)) throw new Refusal(400, 'bad-email', 'That is not an email address.');
      const account = bare(s.account);
      const channel = sha(`tenzro-channel|${hex64(s.channel)}`);
      const r = (state.emails[account] ??= { account, channel, record: s.record, anchor: s.anchor, email: null, next: null });
      settle(r);
      r.channel = channel;
      r.record = s.record;
      r.anchor = s.anchor;
      const first = !r.email;
      r.next = { email, confirmed: email === null, effectiveAt: Date.now() + (first ? 0 : EMAIL_DELAY) };
      save();
      if (email) {
        await mail(email, 'Confirm your recovery email', `Open this link to confirm this address for your wallet:\n${link('confirm', account, '/recovery')}\n\nIf you did not ask for this, ignore it.`);
      }
      if (r.email) {
        await quietMail(r.email, 'Your recovery email is being changed', `Your wallet's recovery email is set to change${email ? ` to ${mask(email)}` : ' (removed)'} after a waiting period.\n\nIf this was not you, stop it here:\n${link('stop', account, '/recovery')}`);
      }
      notify(channel, { type: 'email-change' });
      return { waiting: true };
    }
    if (id === 'confirm') {
      const t = takeToken(b.token, 'confirm');
      const r = state.emails[t.account];
      if (!r?.next?.email) throw new Refusal(410, 'link-used', 'There is nothing left to confirm.');
      r.next.confirmed = true;
      settle(r);
      save();
      return { effectiveAt: r.next?.effectiveAt ?? Date.now() };
    }
    if (id === 'stop') {
      const t = takeToken(b.token, 'stop');
      const r = state.emails[t.account];
      if (r) {
        r.next = null;
        save();
        notify(r.channel, { type: 'email-change-stopped' });
      }
      return {};
    }
    if (id === 'cancel') {
      // From one of the account's own devices: stops a waiting change and open recovery links.
      const channel = sha(`tenzro-channel|${hex64(b.channel)}`);
      const r = Object.values(state.emails).find((e) => e.channel === channel);
      if (r) {
        r.next = null;
        for (const [k, t] of Object.entries(state.tokens)) {
          if (t.account === r.account) delete state.tokens[k];
        }
        save();
      }
      return {};
    }
    if (id === 'recover') {
      if (!mailOn()) throw new Refusal(503, 'mail-off', 'This wallet cannot send mail yet.');
      const email = text(b.email, 200).trim().toLowerCase();
      limit(`recover:${sha(email)}`, 3, 3_600_000);
      for (const r of Object.values(state.emails)) {
        if (settle(r).email !== email) continue;
        notify(r.channel, { type: 'recovery-asked' });
        await quietMail(email, 'Start recovering your wallet', `Someone, hopefully you, asked to recover your wallet.\n\nContinue here:\n${link('recover', r.account, '/recover')}\n\nThe link alone gives no control: you also need your recovery key file or recovery code, and a waiting period.\n\nIf this was not you, ignore this mail.`);
      }
      // The same answer whether or not the address is known.
      return { sent: true };
    }
    if (id === 'open') {
      const t = takeToken(b.token, 'recover');
      const r = state.emails[t.account];
      if (!r) throw new Refusal(410, 'link-used', 'This link no longer applies.');
      return { record: r.record };
    }
  }
  throw new Refusal(404, 'unknown', 'Not found.');
}

/** A recovery on chain reaches the confirmed address even if no device is open. */
async function watch() {
  for (const r of Object.values(state.emails)) {
    if (!settle(r).email) continue;
    const p = (await keystore(r.account, null).catch(() => null))?.keystore?.pending_recovery;
    if (!p || r.alerted === p.ready_at_ms) continue;
    r.alerted = p.ready_at_ms;
    save();
    await quietMail(r.email as string, 'A recovery of your wallet is waiting', `A recovery can complete after ${new Date(p.ready_at_ms).toUTCString()}.\n\nIf this was not you, cancel it now from one of your devices: ${ORIGIN}/requests`);
  }
}

setInterval(() => {
  const now = Date.now();
  for (const [k, l] of links) if (now > l.expiresAt + 10 * 60_000) links.delete(k);
  for (const [k, t] of Object.entries(state.tokens)) if (now - t.at > TOKEN_TTL) delete state.tokens[k];
}, 60_000).unref();
setInterval(() => void watch(), Number(env.WATCH_MS ?? 600_000)).unref();

// ── Static files ────────────────────────────────────────────────────

const types: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript',
  '.mjs': 'text/javascript',
  '.css': 'text/css',
  '.json': 'application/json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.webmanifest': 'application/manifest+json',
  '.txt': 'text/plain',
};
const headers = {
  'content-security-policy': `default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self'; connect-src ${CONNECT}; worker-src 'self'; manifest-src 'self'; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'`,
  'x-frame-options': 'DENY',
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'strict-origin-when-cross-origin',
  'permissions-policy': 'camera=(), microphone=(), geolocation=()',
  'strict-transport-security': 'max-age=31536000',
};

async function find(path: string) {
  const clean = normalize(decodeURIComponent(path)).replace(/^(\.\.[/\\])+/, '');
  for (const c of [clean, `${clean}.html`, join(clean, 'index.html')]) {
    const file = join(ROOT, c);
    if (!file.startsWith(ROOT)) continue;
    try {
      if ((await stat(file)).isFile()) return file;
    } catch {
      // next
    }
  }
  return null;
}

createServer(async (req, res) => {
  try {
    const url = new URL(req.url ?? '/', 'http://x');
    if (url.pathname.startsWith('/api/')) {
      let status = 200;
      let out: unknown;
      try {
        out = await api(req, res, url);
      } catch (e) {
        status = e instanceof Refusal ? e.status : 500;
        out = e instanceof Refusal ? { error: e.code, message: e.message } : { error: 'failed', message: 'That did not work. Try again.' };
        // Never the request itself: it may carry an address or a link token.
        if (!(e instanceof Refusal)) console.error('api failed', (e as Error).name);
      }
      res.writeHead(status, { ...headers, 'content-type': 'application/json', 'cache-control': 'no-store' });
      res.end(JSON.stringify(out));
      return;
    }
    const file = await find(url.pathname);
    if (!file) {
      res.writeHead(404, { ...headers, 'content-type': 'text/html' });
      res.end(await readFile(join(ROOT, '404.html')).catch(() => 'not found'));
      return;
    }
    res.writeHead(200, {
      ...headers,
      'content-type': types[extname(file)] ?? 'application/octet-stream',
      'cache-control': file.includes('/_next/static/') ? 'public, max-age=31536000, immutable' : 'no-cache',
    });
    res.end(await readFile(file));
  } catch {
    res.writeHead(400, headers);
    res.end();
  }
}).listen(PORT, HOST, () => console.log(`wallet on http://${HOST}:${PORT}`));
