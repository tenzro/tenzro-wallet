/**
 * Where the key work runs. Deriving and above all signing with SLH-DSA take
 * from seconds to more than a minute of computing, so a page moves them to a
 * worker with {@link setCompute}; by default they run where they are called.
 */

import { type AccountKeys, deriveAccountKeys, signLegs, wipeKeys } from './derive';

export interface SignRequest {
  prf: Uint8Array;
  label: string;
  /** The ML-DSA key the account enrolled; the derived key must match it. */
  mlDsaKey: Uint8Array;
  mPrime: Uint8Array;
  slhDsa: boolean;
}

export interface Compute {
  publicKeys(
    prf: Uint8Array,
    label: string,
  ): Promise<{ mlDsaPublicKey: Uint8Array; slhDsaPublicKey: Uint8Array }>;
  sign(request: SignRequest): Promise<{ mlDsa: Uint8Array; slhDsa?: Uint8Array }>;
}

export const inlineCompute: Compute = {
  async publicKeys(prf, label) {
    const keys = deriveAccountKeys(prf, label);
    wipeKeys(keys);
    return { mlDsaPublicKey: keys.mlDsaPublicKey, slhDsaPublicKey: keys.slhDsaPublicKey };
  },
  async sign({ prf, label, mlDsaKey, mPrime, slhDsa }) {
    let keys: AccountKeys | null = null;
    try {
      keys = deriveAccountKeys(prf, label);
      if (!same(keys.mlDsaPublicKey, mlDsaKey)) {
        throw new Error(
          'This passkey derived a different key than the account enrolled. Use the device or security key that holds it.',
        );
      }
      return signLegs(keys, mPrime, slhDsa);
    } finally {
      if (keys) wipeKeys(keys);
    }
  },
};

let current: Compute = inlineCompute;

export function setCompute(compute: Compute): void {
  current = compute;
}

export function compute(): Compute {
  return current;
}

function same(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= (a[i] ?? 0) ^ (b[i] ?? 0);
  return d === 0;
}
