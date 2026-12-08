/**
 * Adding a device by scanning a code.
 *
 * The signed-in device makes a random code and shows it as a QR code, a link
 * and text. Each side leaves one message for the other in a small mailbox,
 * sealed with a key derived from the code, which the mailbox never sees. Both
 * screens then show the same six digits, worked out from the code and the new
 * passkey, so a stranger who saw the QR code cannot be approved by mistake.
 * Nothing secret about either account or passkey is in any message.
 */

import type { KeystoreAnchor } from 'tenzro-sdk';

import { fromBase64Url, toBase64Url, toHex } from './bytes';

const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const SALT = new TextEncoder().encode('tenzro-wallet/pair/v1');

/** Twelve characters, 60 bits: short enough to type, and the code lives five minutes. */
export function newCode(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(12));
  return group(Array.from(bytes, (b) => ALPHABET[b % 32]).join(''));
}

const group = (s: string) => s.match(/.{4}/g)?.join('-') ?? s;

/** The code as typed or scanned, or an error in plain words. */
export function readCode(text: string): string {
  const raw = text
    .toUpperCase()
    .replace(/[^0-9A-Z]/g, '')
    .replace(/O/g, '0')
    .replace(/[IL]/g, '1');
  if (raw.length !== 12 || [...raw].some((c) => !ALPHABET.includes(c))) {
    throw new Error('A code has twelve letters and digits, like ABCD-1234-EFGH.');
  }
  return group(raw);
}

export interface PairKeys {
  readonly id: string;
  readonly key: CryptoKey;
}

export async function pairKeys(code: string): Promise<PairKeys> {
  const base = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(readCode(code)),
    'PBKDF2',
    false,
    ['deriveBits'],
  );
  const bits = new Uint8Array(
    await crypto.subtle.deriveBits(
      { name: 'PBKDF2', hash: 'SHA-256', salt: SALT, iterations: 200_000 },
      base,
      512,
    ),
  );
  const key = await crypto.subtle.importKey('raw', bits.slice(32), 'AES-GCM', false, [
    'encrypt',
    'decrypt',
  ]);
  return { id: toHex(bits.slice(0, 32).buffer), key };
}

export async function seal(keys: PairKeys, kind: string, value: unknown): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const data = new Uint8Array(
    await crypto.subtle.encrypt(
      { name: 'AES-GCM', iv, additionalData: new TextEncoder().encode(kind) },
      keys.key,
      new TextEncoder().encode(JSON.stringify(value)),
    ),
  );
  return `${toBase64Url(iv)}.${toBase64Url(data)}`;
}

export async function open<T>(keys: PairKeys, kind: string, text: string): Promise<T> {
  const [iv, data] = text.split('.');
  try {
    const plain = await crypto.subtle.decrypt(
      {
        name: 'AES-GCM',
        iv: new Uint8Array(fromBase64Url(iv ?? '')),
        additionalData: new TextEncoder().encode(kind),
      },
      keys.key,
      new Uint8Array(fromBase64Url(data ?? '')),
    );
    return JSON.parse(new TextDecoder().decode(plain)) as T;
  } catch {
    throw new Error('That code does not match this request. Show a new code and try again.');
  }
}

/** The six digits both screens show: this code with this new passkey. */
export async function matchDigits(code: string, publicKey: string): Promise<string> {
  const d = new Uint8Array(
    await crypto.subtle.digest(
      'SHA-256',
      new TextEncoder().encode(`${readCode(code)}\n${publicKey.replace(/^0x/, '').toLowerCase()}`),
    ),
  );
  const n = new DataView(d.buffer).getUint32(0) % 1_000_000;
  return String(n).padStart(6, '0').replace(/(\d{3})/, '$1 ');
}

export interface PairInvite {
  readonly account: string;
  readonly anchor: KeystoreAnchor | null;
  readonly name: string;
}

export interface PairJoin {
  /** The change that links the new passkey, with its proof of possession (a request code). */
  readonly request: string;
  readonly label: string;
}

export type PairResult =
  | { readonly status: 'linked' }
  | { readonly status: 'waiting'; readonly reason: string };

export interface Mailbox {
  readonly state: 'waiting' | 'joined' | 'done' | 'cancelled';
  readonly invite: string;
  readonly join: string | null;
  readonly result: string | null;
  readonly expires_in: number;
}

export class PairingError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

export function mailbox(base: string, f: typeof fetch = (...a) => fetch(...a)) {
  async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
    let res: Response;
    try {
      res = await f(`${base.replace(/\/$/, '')}/pair${path}`, {
        method,
        ...(body ? { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : {}),
      });
    } catch {
      throw new PairingError('offline', 'The service that connects the two devices cannot be reached. Try again.');
    }
    const out = (await res.json().catch(() => null)) as (T & { error?: { code: string; message: string } }) | null;
    if (!res.ok || !out) {
      throw new PairingError(out?.error?.code ?? 'unavailable', out?.error?.message ?? 'Adding a device is not available just now. Try again.');
    }
    return out;
  }
  return {
    open: (id: string, invite: string) => call<{ expires_in: number }>('POST', '', { id, invite }),
    read: (id: string) => call<Mailbox>('GET', `/${id}`),
    join: (id: string, msg: string) => call('POST', `/${id}/join`, { msg }),
    result: (id: string, msg: string) => call('POST', `/${id}/result`, { msg }),
    cancel: (id: string) => call('DELETE', `/${id}`),
  };
}
