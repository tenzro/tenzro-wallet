import { compute } from './compute';
import { ACCOUNT_KEY_LABEL } from './derive';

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

  /** The same key signing with ML-DSA only: much quicker, and all a network without its second key takes. */
  firstOnly(): PrfAccountSigner {
    return new PrfAccountSigner(this.mlDsaKey, this.unlock, { ...this.opts, slhDsa: false });
  }

  async signAccount(mPrime: Uint8Array): Promise<Legs> {
    const prf = await this.unlock();
    try {
      return await compute().sign({
        prf,
        label: this.opts.label ?? ACCOUNT_KEY_LABEL,
        mlDsaKey: this.mlDsaKey,
        mPrime,
        slhDsa: this.opts.slhDsa ?? false,
      });
    } finally {
      prf.fill(0);
    }
  }
}
