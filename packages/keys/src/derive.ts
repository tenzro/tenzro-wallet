/**
 * Account keys from a passkey's WebAuthn PRF output. This is the derivation
 * of `tenzro-device-key` (`DerivationRoot::from_passkey_prf`) and of the
 * Tenzro node's enrolment page, byte for byte: one passkey gives one account
 * on every Tenzro client.
 *
 *   prf.eval.first = SHA-256("tenzro/device-key/prf-salt\0" || label)
 *   seed(tag)      = HKDF-SHA-256(salt "tenzro/device-key/derive/passkey-prf",
 *                                 ikm PRF output,
 *                                 info "tenzro/device-key/derive\0" || tag || 0x00 || label, 32)
 *   ML-DSA-65      = FIPS 204 key generation from seed("ml-dsa-65")
 *   SLH-DSA-SHAKE-192s = FIPS 205 key generation from the first 24 bytes of
 *                        seed("...-sk-seed"), seed("...-sk-prf"), seed("...-pk-seed")
 */

import { hkdf } from '@noble/hashes/hkdf.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { ml_dsa65 } from '@noble/post-quantum/ml-dsa.js';
import { slh_dsa_shake_192s } from '@noble/post-quantum/slh-dsa.js';

const enc = new TextEncoder();

/** Derivation label of account 0: shared with the node, the CLI and every Tenzro wallet. */
export const ACCOUNT_KEY_LABEL = 'tenzro/account/owner';
export const PRF_OUTPUT_LEN = 32;
const HKDF_SALT = enc.encode('tenzro/device-key/derive/passkey-prf');
const SLH_N = 24;

const cat = (...parts: Uint8Array[]): Uint8Array => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
};

/**
 * The label of account `index` of one passkey. Index 0 is the label every
 * Tenzro client uses; a higher index is a different label and so an
 * unrelated key from the same passkey.
 */
export function accountLabel(index = 0): string {
  if (!Number.isInteger(index) || index < 0 || index > 0xffff_ffff) {
    throw new Error('an account index is a whole number from 0 to 4294967295');
  }
  return index === 0 ? ACCOUNT_KEY_LABEL : `${ACCOUNT_KEY_LABEL}/${index}`;
}

/** The `prf.eval.first` value that evaluates a passkey for `label`. */
export function prfSalt(label: string = ACCOUNT_KEY_LABEL): Uint8Array {
  if (label.length === 0 || enc.encode(label).length > 200 || label.includes('\0')) {
    throw new Error('a derivation label is 1 to 200 bytes with no NUL');
  }
  return sha256(cat(enc.encode('tenzro/device-key/prf-salt\0'), enc.encode(label)));
}

function seed(prf: Uint8Array, tag: string, label: string): Uint8Array {
  const info = cat(
    enc.encode('tenzro/device-key/derive\0'),
    enc.encode(tag),
    new Uint8Array([0]),
    enc.encode(label),
  );
  return hkdf(sha256, prf, HKDF_SALT, info, 32);
}

export interface AccountKeys {
  readonly mlDsaPublicKey: Uint8Array;
  readonly slhDsaPublicKey: Uint8Array;
  readonly mlDsaSecretKey: Uint8Array;
  readonly slhDsaSecretKey: Uint8Array;
}

/** Both account key pairs from one 32-byte PRF output. Wipe the result with {@link wipeKeys}. */
export function deriveAccountKeys(prf: Uint8Array, label: string = ACCOUNT_KEY_LABEL): AccountKeys {
  if (prf.length !== PRF_OUTPUT_LEN) throw new Error('the passkey PRF output must be 32 bytes');
  prfSalt(label);
  const mlSeed = seed(prf, 'ml-dsa-65', label);
  const ml = ml_dsa65.keygen(mlSeed);
  mlSeed.fill(0);
  const parts = ['sk-seed', 'sk-prf', 'pk-seed'].map((k) =>
    seed(prf, `slh-dsa-shake-192s-${k}`, label).slice(0, SLH_N),
  );
  const slhSeed = cat(...parts);
  for (const p of parts) p.fill(0);
  const slh = slh_dsa_shake_192s.keygen(slhSeed);
  slhSeed.fill(0);
  return {
    mlDsaPublicKey: ml.publicKey,
    slhDsaPublicKey: slh.publicKey,
    mlDsaSecretKey: ml.secretKey,
    slhDsaSecretKey: slh.secretKey,
  };
}

/** Zero-fills the secret halves of `keys`. */
export function wipeKeys(keys: AccountKeys): void {
  keys.mlDsaSecretKey.fill(0);
  keys.slhDsaSecretKey.fill(0);
}

export const LABEL_MLDSA65 = enc.encode('TENZRO-MLDSA65-SHA512');
export const LABEL_SLH_DSA = enc.encode('TENZRO-SLHDSA-SHAKE192S-SHA512');

export const toHex = (b: Uint8Array): string =>
  Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');

/** ML-DSA-65 (and, with `withSlhDsa`, SLH-DSA) legs over the message representative `mPrime`. */
export function signLegs(
  keys: AccountKeys,
  mPrime: Uint8Array,
  withSlhDsa: boolean,
): { mlDsa: Uint8Array; slhDsa?: Uint8Array } {
  const mlDsa = ml_dsa65.sign(mPrime, keys.mlDsaSecretKey, { context: LABEL_MLDSA65 });
  if (!withSlhDsa) return { mlDsa };
  return {
    mlDsa,
    slhDsa: slh_dsa_shake_192s.sign(mPrime, keys.slhDsaSecretKey, { context: LABEL_SLH_DSA }),
  };
}
