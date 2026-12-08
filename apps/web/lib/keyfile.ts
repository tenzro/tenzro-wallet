/**
 * Key files a person keeps themselves. Made, encrypted and opened in the
 * browser; neither the file nor the passphrase is ever sent anywhere.
 *
 *   key  = Argon2id(passphrase, salt, m = 64 MiB, t = 3, p = 1)
 *   body = AES-256-GCM(key, iv, secret), the file's public part as AAD
 *
 * "recovery": a key of its own, registered on the account as a recovery
 * signer: it starts a recovery, which waits and can be cancelled.
 * "wallet": the key this wallet signs with. It acts at once.
 */

import { argon2idAsync } from '@noble/hashes/argon2.js';
import { hkdf } from '@noble/hashes/hkdf.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { ACCOUNT_KEY_LABEL, PrfAccountSigner, compute } from '@tenzro/keys';
import type { KeystoreAnchor, RecoverySigner } from 'tenzro-sdk';

import { fromBase64Url, toBase64Url, toHex } from './bytes';
import type { Passkey } from './passkey';

export const KDF = { name: 'argon2id', m: 65_536, t: 3, p: 1 } as const;

export interface KeyFile {
  readonly format: 'tenzro-key-file/1';
  readonly kind: 'recovery' | 'wallet';
  readonly created: string;
  readonly account: string;
  readonly did: string;
  readonly anchor: KeystoreAnchor | null;
  /** The ML-DSA-65 key the secret derives, hex. */
  readonly publicKey: string;
  /** For a wallet key: the passkey's public facts, to sign in with the file. */
  readonly passkey?: Passkey;
  readonly kdf: { name: 'argon2id'; m: number; t: number; p: number; salt: string };
  readonly iv: string;
  readonly secret: string;
}

export interface Strength {
  readonly ok: boolean;
  readonly words: string;
}

export function strength(p: string): Strength {
  const kinds = [/[a-z]/, /[A-Z]/, /\d/, /[^A-Za-z0-9]/].filter((r) => r.test(p)).length;
  const words = p.trim().split(/[\s-]+/).filter((w) => w.length > 2).length;
  const distinct = new Set(p).size;
  if (p.length < 12) return { ok: false, words: `Too short: ${12 - p.length} more characters.` };
  if (distinct < 6 || /^(password|qwerty|123456)/i.test(p)) {
    return { ok: false, words: 'Too easy to guess. Use several unrelated words.' };
  }
  if (p.length >= 20 || words >= 5 || (p.length >= 16 && kinds >= 3)) return { ok: true, words: 'Strong.' };
  return { ok: true, words: 'Fair. Longer is stronger: add another word.' };
}

/** A passphrase of 25 random characters in five groups (about 122 bits). */
export function suggestPassphrase(): string {
  const a = 'abcdefghjkmnpqrstuvwxyz23456789';
  let out = '';
  while (out.length < 25) {
    for (const b of crypto.getRandomValues(new Uint8Array(32))) {
      if (b < 248 && out.length < 25) out += a[b % 31];
    }
  }
  return (out.match(/.{5}/g) as string[]).join('-');
}

const header = (f: Omit<KeyFile, 'secret'>) =>
  new TextEncoder().encode(
    JSON.stringify([f.format, f.kind, f.created, f.account, f.did, f.anchor, f.publicKey, f.passkey ?? null, f.kdf, f.iv]),
  );

async function aesKey(passphrase: string, kdf: KeyFile['kdf']): Promise<CryptoKey> {
  // A file cannot ask for less work than this wallet writes, nor exhaust the page.
  if (kdf.name !== 'argon2id' || kdf.m < 19_456 || kdf.m > 262_144 || kdf.t < 2 || kdf.t > 10) {
    throw new Error('This key file is damaged.');
  }
  const raw = await argon2idAsync(passphrase.normalize('NFKC'), fromBase64Url(kdf.salt), {
    m: kdf.m,
    t: kdf.t,
    p: kdf.p,
    dkLen: 32,
  });
  const key = await crypto.subtle.importKey('raw', raw as BufferSource, 'AES-GCM', false, ['encrypt', 'decrypt']);
  raw.fill(0);
  return key;
}

export async function sealKeyFile(
  facts: Pick<KeyFile, 'kind' | 'account' | 'did' | 'anchor' | 'publicKey' | 'passkey'>,
  secret: Uint8Array,
  passphrase: string,
  params: { m: number; t: number; p: number } = KDF,
): Promise<KeyFile> {
  const head = {
    format: 'tenzro-key-file/1' as const,
    ...facts,
    created: new Date().toISOString(),
    kdf: {
      name: 'argon2id' as const,
      m: params.m,
      t: params.t,
      p: params.p,
      salt: toBase64Url(crypto.getRandomValues(new Uint8Array(16))),
    },
    iv: toBase64Url(crypto.getRandomValues(new Uint8Array(12))),
  };
  const body = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv: fromBase64Url(head.iv) as BufferSource, additionalData: header(head) },
    await aesKey(passphrase, head.kdf),
    secret as BufferSource,
  );
  return { ...head, secret: toBase64Url(new Uint8Array(body)) };
}

export function parseKeyFile(text: string): KeyFile {
  try {
    const f = JSON.parse(text.trim()) as KeyFile;
    if (f.format === 'tenzro-key-file/1' && f.account && typeof f.publicKey === 'string' && f.kdf && f.iv && f.secret) return f;
  } catch {
    // fall through
  }
  throw new Error('This is not a wallet key file.');
}

/** The 32 secret bytes; the caller wipes them. */
export async function openKeyFile(file: KeyFile, passphrase: string): Promise<Uint8Array> {
  const key = await aesKey(passphrase, file.kdf);
  try {
    const out = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: fromBase64Url(file.iv) as BufferSource, additionalData: header(file) },
      key,
      fromBase64Url(file.secret) as BufferSource,
    );
    return new Uint8Array(out);
  } catch {
    throw new Error('Wrong passphrase, or the file was changed. Nothing was opened.');
  }
}

/** A new recovery key: random bytes, and the public key they derive. */
export async function newRecoveryKey(): Promise<{ secret: Uint8Array; publicKey: string }> {
  const secret = crypto.getRandomValues(new Uint8Array(32));
  const keys = await compute().publicKeys(secret.slice(), ACCOUNT_KEY_LABEL);
  return { secret, publicKey: toHex(keys.mlDsaPublicKey) };
}

export function keyFileSigner(secret: Uint8Array, publicKey: string): PrfAccountSigner {
  const pk = Uint8Array.from(publicKey.replace(/^0x/, '').match(/../g) ?? [], (h) => Number.parseInt(h, 16));
  return new PrfAccountSigner(pk, async () => secret.slice(), { slhDsa: false });
}

export const RECOVERY_LABEL = 'Recovery key file';

export function recoverySigner(publicKey: string, domain: string): RecoverySigner {
  return {
    rp_id: domain,
    public_key: publicKey,
    aaguid: '00000000000000000000000000000000',
    backup_eligible: true,
    backup_state: true,
    role: 'recovery_key',
    label: `${RECOVERY_LABEL}, ${new Date().toISOString().slice(0, 10)}`,
  };
}

/**
 * The ML-DSA-65 key of an exported wallet key in the standard PKCS#8 "seed"
 * form (RFC 9881), for use outside this wallet.
 */
export function pkcs8Pem(secret: Uint8Array): string {
  const enc = new TextEncoder();
  const info = new Uint8Array([
    ...enc.encode('tenzro/device-key/derive\0'),
    ...enc.encode('ml-dsa-65'),
    0,
    ...enc.encode(ACCOUNT_KEY_LABEL),
  ]);
  const seed = hkdf(sha256, secret, enc.encode('tenzro/device-key/derive/passkey-prf'), info, 32);
  const der = new Uint8Array([
    0x30, 0x34, 0x02, 0x01, 0x00,
    0x30, 0x0b, 0x06, 0x09, 0x60, 0x86, 0x48, 0x01, 0x65, 0x03, 0x04, 0x03, 0x12,
    0x04, 0x22, 0x80, 0x20, ...seed,
  ]);
  seed.fill(0);
  const b64 = btoa(String.fromCharCode(...der));
  return `-----BEGIN PRIVATE KEY-----\n${(b64.match(/.{1,64}/g) as string[]).join('\n')}\n-----END PRIVATE KEY-----\n`;
}
