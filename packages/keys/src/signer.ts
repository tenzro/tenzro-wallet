import {
  ACCOUNT_KEY_LABEL,
  type AccountKeys,
  deriveAccountKeys,
  signLegs,
  wipeKeys,
} from './derive';

/** The signing legs of an account signature (structurally the SDK's `AccountSignatureLegs`). */
export interface Legs {
  mlDsa: Uint8Array;
  slhDsa?: Uint8Array | null;
}

/**
 * An SDK `AccountSigner` whose keys exist only inside one `signAccount`
 * call: `unlock` runs a passkey ceremony that returns the PRF output, the
 * keys derive from it, sign, and are zero-filled before the call returns.
 * The ML-DSA public key (public data) is supplied up front and the derived
 * key must match it.
 */
export class PrfAccountSigner {
  constructor(
    private readonly mlDsaKey: Uint8Array,
    private readonly unlock: () => Promise<Uint8Array>,
    private readonly opts: {
      label?: string;
      /** Attach the SLH-DSA leg: set when the chain holds an SLH-DSA key for the account. */
      slhDsa?: boolean;
      slhDsaKey?: Uint8Array;
    } = {},
  ) {}

  mlDsaPublicKey(): Uint8Array {
    return this.mlDsaKey;
  }

  slhDsaPublicKey(): Uint8Array | null {
    return this.opts.slhDsaKey ?? null;
  }

  async signAccount(mPrime: Uint8Array): Promise<Legs> {
    const prf = await this.unlock();
    let keys: AccountKeys | null = null;
    try {
      keys = deriveAccountKeys(prf, this.opts.label ?? ACCOUNT_KEY_LABEL);
      if (!same(keys.mlDsaPublicKey, this.mlDsaKey)) {
        throw new Error(
          'This passkey derived a different key than the account enrolled. Use the device or security key that holds it.',
        );
      }
      return signLegs(keys, mPrime, this.opts.slhDsa ?? false);
    } finally {
      prf.fill(0);
      if (keys) wipeKeys(keys);
    }
  }
}

function same(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= (a[i] ?? 0) ^ (b[i] ?? 0);
  return d === 0;
}
