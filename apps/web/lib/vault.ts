/**
 * Names of identities and wallets, kept with the account so another browser
 * shows them too. The wallet's own host stores them encrypted: the key and
 * the place they are filed under are both derived from the passkey, in this
 * browser. That derivation is one way and has its own labels, so nothing
 * here can sign, and the host reads nothing.
 */

import { fromBase64Url, toBase64Url, toHex } from './bytes';
import { type Book, loadBook, storeBook } from './identities';
import { relayFetch, seal, unseal } from './relay';

export interface Vault {
  readonly id: string;
  /** AES-GCM key, base64url. */
  readonly key: string;
}

const ownKey = (credentialId: string) => `wallet.vault.own.${credentialId}`;
const sharedKey = (account: string) => `wallet.vault.${account}`;
const atKey = (account: string) => `wallet.book.${account}.at`;

const read = (k: string): Vault | null => {
  try {
    return JSON.parse(localStorage.getItem(k) ?? 'null') as Vault | null;
  } catch {
    return null;
  }
};

export async function derive(secret: Uint8Array): Promise<Vault> {
  const base = await crypto.subtle.importKey('raw', secret as BufferSource, 'HKDF', false, ['deriveBits']);
  const bits = async (label: string) =>
    new Uint8Array(
      await crypto.subtle.deriveBits(
        { name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(), info: new TextEncoder().encode(label) },
        base,
        256,
      ),
    );
  return { id: toHex(await bits('tenzro/wallet/names/place')), key: toBase64Url(await bits('tenzro/wallet/names/key')) };
}

/** Called whenever this browser has just opened a passkey or key file. */
export async function remember(credentialId: string, secret: Uint8Array): Promise<void> {
  if (typeof localStorage === 'undefined' || read(ownKey(credentialId))) return;
  localStorage.setItem(ownKey(credentialId), JSON.stringify(await derive(secret)));
  window.dispatchEvent(new Event('wallet-vault'));
}

const aes = (v: Vault) =>
  crypto.subtle.importKey('raw', fromBase64Url(v.key) as BufferSource, 'AES-GCM', false, ['encrypt', 'decrypt']);

type Stored = { at: number; book: Book } | { use: Vault };

async function get(v: Vault): Promise<Stored | null> {
  const { box } = await relayFetch<{ box: string | null }>(`book/${v.id}`);
  return box ? unseal<Stored>(await aes(v), box) : null;
}

const put = async (v: Vault, value: Stored) => relayFetch(`book/${v.id}`, { box: await seal(await aes(v), value) });

/** The vault this account's devices share, to hand to a device being linked. */
export const sharedVault = (account: string) => read(sharedKey(account));
export const keepVault = (account: string, v: Vault) => localStorage.setItem(sharedKey(account), JSON.stringify(v));

/** Two lists of the same things: the newer wins, and nothing only one has is lost on first meeting. */
export function merge(mine: Book, theirs: Book): Book {
  const union = <T>(a: T[], b: T[], id: (x: T) => string) => [...b, ...a.filter((x) => !b.some((y) => id(y) === id(x)))];
  return {
    wallets: union(mine.wallets, theirs.wallets, (w) => w.account),
    identities: union(mine.identities, theirs.identities, (i) => i.id),
    held: union(mine.held, theirs.held, (h) => h.id),
  };
}

let running: Promise<void> = Promise.resolve();

/** Brings this browser and the stored copy to the same list. */
export function sync(account: string, credentialId: string): Promise<void> {
  running = running.then(() => once(account, credentialId)).catch(() => undefined);
  return running;
}

async function once(account: string, credentialId: string): Promise<void> {
  const own = read(ownKey(credentialId));
  let shared = read(sharedKey(account));
  if (!shared) {
    if (!own) return;
    const found = await get(own);
    shared = found && 'use' in found ? found.use : own;
    keepVault(account, shared);
  } else if (own && own.id !== shared.id && !localStorage.getItem(`wallet.vault.linked.${own.id}`)) {
    // So this device's passkey finds the names from any browser.
    await put(own, { use: shared });
    localStorage.setItem(`wallet.vault.linked.${own.id}`, '1');
  }
  const stored = await get(shared);
  const mine = loadBook(account);
  const at = Number(localStorage.getItem(atKey(account)) ?? 0);
  const empty = !mine.wallets.length && !mine.identities.length && !mine.held.length;
  if (stored && 'book' in stored && (empty || stored.at > at)) {
    storeBook(account, at || empty ? stored.book : merge(mine, stored.book), stored.at);
    if (!at && !empty) storeBook(account, loadBook(account), Date.now());
    else return;
  } else if (stored && 'book' in stored && stored.at === at) {
    return;
  }
  if (empty && !stored) return;
  await put(shared, { at: Number(localStorage.getItem(atKey(account)) ?? 0) || Date.now(), book: loadBook(account) });
}
