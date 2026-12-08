/**
 * The wallet's own host carries messages between a person's devices. A link
 * code is made here, shown as a QR, and encrypts everything sent under it:
 * the host sees only a hash of it. Nothing secret about a key travels.
 */

import { fromBase64Url, toBase64Url, toHex } from './bytes';

export class RelayError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'RelayError';
  }
}

export async function relayFetch<T>(path: string, body?: unknown, signal?: AbortSignal): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`/api/${path}`, {
      ...(body === undefined
        ? {}
        : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }),
      cache: 'no-store',
      signal: signal ?? null,
    });
  } catch (e) {
    if ((e as Error).name === 'AbortError') throw e;
    throw new RelayError('offline', 'The wallet could not be reached. Check your connection.');
  }
  const json = (await res.json().catch(() => null)) as { error?: string; message?: string } | null;
  if (!res.ok || !json) {
    throw new RelayError(json?.error ?? 'unavailable', json?.message ?? 'This wallet host does not offer this yet.');
  }
  return json as T;
}

const ALPHABET = '23456789ABCDEFGHJKMNPQRSTVWXYZ';

export function newCode(): string {
  let out = '';
  while (out.length < 10) {
    for (const b of crypto.getRandomValues(new Uint8Array(16))) {
      // Rejection sampling keeps every letter equally likely.
      if (b < 240 && out.length < 10) out += ALPHABET[b % 30];
    }
  }
  return out;
}

export const showCode = (c: string) => `${c.slice(0, 5)}-${c.slice(5)}`;

export function readCode(text: string): string {
  const c = (text.includes('#') ? text.slice(text.lastIndexOf('#') + 1) : text)
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '');
  if (c.length !== 10 || [...c].some((x) => !ALPHABET.includes(x))) {
    throw new RelayError('bad-code', 'That is not a link code. It has ten letters and numbers.');
  }
  return c;
}

export interface LinkKeys {
  readonly id: string;
  readonly key: CryptoKey;
}

/** The mailbox id and the encryption key a code stands for. */
export async function linkKeys(code: string): Promise<LinkKeys> {
  const base = await crypto.subtle.importKey('raw', new TextEncoder().encode(code), 'PBKDF2', false, ['deriveBits']);
  const bits = new Uint8Array(
    await crypto.subtle.deriveBits(
      { name: 'PBKDF2', hash: 'SHA-256', salt: new TextEncoder().encode('tenzro/wallet/link'), iterations: 200_000 },
      base,
      384,
    ),
  );
  const key = await crypto.subtle.importKey('raw', bits.slice(16, 48), 'AES-GCM', false, ['encrypt', 'decrypt']);
  return { id: toHex(bits.slice(0, 16)), key };
}

export async function seal(key: CryptoKey, value: unknown): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const data = new TextEncoder().encode(JSON.stringify(value));
  const box = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, data));
  return toBase64Url(new Uint8Array([...iv, ...box]));
}

export async function unseal<T>(key: CryptoKey, box: string): Promise<T> {
  const raw = fromBase64Url(box);
  try {
    const data = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: raw.slice(0, 12) as BufferSource },
      key,
      raw.slice(12) as BufferSource,
    );
    return JSON.parse(new TextDecoder().decode(data)) as T;
  } catch {
    throw new RelayError('mismatch', 'This code does not match. Ask for a new one.');
  }
}

export type LinkState = 'open' | 'asked' | 'approved' | 'held' | 'refused' | 'cancelled';

export interface LinkView {
  readonly v: number;
  readonly state: LinkState;
  readonly invite: string;
  readonly request: string | null;
  readonly answer: string | null;
  readonly expiresAt: number;
}

export const randomHex = (n = 32) => toHex(crypto.getRandomValues(new Uint8Array(n)));

export const openLink = (id: string, box: string, token: string, channel: string) =>
  relayFetch<{ expiresAt: number }>(`link/${id}`, { box, token, channel: channel });
export const readLink = (id: string, since: number, signal?: AbortSignal) =>
  relayFetch<LinkView>(`link/${id}?v=${since}`, undefined, signal);
export const askLink = (id: string, box: string, token: string) => relayFetch(`link/${id}/ask`, { box, token });
export const answerLink = (id: string, state: LinkState, token: string, box?: string) =>
  relayFetch(`link/${id}/answer`, { state, token, box });
export const cancelLink = (id: string, token: string) =>
  relayFetch(`link/${id}/cancel`, { token }).catch(() => undefined);

/** Follows a link until it reaches a final state; each read waits at the host. */
export async function followLink(
  id: string,
  signal: AbortSignal,
  on: (view: LinkView) => void,
): Promise<void> {
  let v = 0;
  while (!signal.aborted) {
    const view = await readLink(id, v, signal);
    if (view.v > v) on(view);
    v = view.v;
    if (view.state !== 'open' && view.state !== 'asked') return;
  }
}

// ── The account's notices ───────────────────────────────────────────

const CHANNEL_KEY = 'wallet.channel';

/** The secret the account's devices share to hear about each other. */
export function channelSecret(): string {
  let s = localStorage.getItem(CHANNEL_KEY);
  if (!s) {
    s = randomHex();
    localStorage.setItem(CHANNEL_KEY, s);
  }
  return s;
}
export const joinChannel = (secret: string) => localStorage.setItem(CHANNEL_KEY, secret);

/** What the host files notices under: derived, so the secret itself is not sent at link creation. */
export async function channelOf(secret: string): Promise<string> {
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`tenzro-channel|${secret}`));
  return toHex(d);
}

export interface Notice {
  readonly id: string;
  readonly at: number;
  readonly type: string;
  readonly ref?: string;
}

export const readNotices = (since: number, wait = false, signal?: AbortSignal) =>
  relayFetch<{ notices: Notice[] }>(
    `notices/${channelSecret()}?since=${since}${wait ? '&wait=1' : ''}`,
    undefined,
    signal,
  ).then((r) => r.notices);

export const postNotice = (type: string, ref?: string) =>
  relayFetch(`notices/${channelSecret()}`, { type, ref }).catch(() => undefined);
