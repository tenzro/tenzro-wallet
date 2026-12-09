/**
 * Passkeys through WebAuthn. A passkey is a login and unlock factor and
 * carries no authority on Tenzro: the account's ML-DSA-65 (and SLH-DSA) keys
 * derive from the passkey's PRF output (`@tenzro/keys`, the derivation the
 * node and CLI use), exist for one signature and are zero-filled after it.
 * The wallet holds only public data: credential id, the derived public keys
 * and flags.
 */

import {
  ACCOUNT_KEY_LABEL,
  type CredentialsApi,
  PrfAccountSigner,
  compute,
  evaluatePrf,
  registerWithPrf,
} from '@tenzro/keys';

import { remember } from './vault';
import { type KeystoreCredential, registrationFacts } from 'tenzro-sdk';

import { fromHex, toHex } from './bytes';

export type { CredentialsApi } from '@tenzro/keys';

export function browserCredentials(): CredentialsApi {
  if (typeof navigator === 'undefined' || !navigator.credentials) {
    throw new Error('This browser cannot use passkeys.');
  }
  return navigator.credentials;
}

/** A passkey's public facts: everything the keystore records about it. */
export interface Passkey {
  readonly rpId: string;
  /** Hex, no prefix. */
  readonly credentialId: string;
  /** The ML-DSA-65 key (1952 bytes) this passkey's PRF derives, hex, no prefix. */
  readonly publicKey: string;
  /** The SLH-DSA-SHAKE-192s key (48 bytes) it derives, hex, when known. */
  readonly slhDsaPublicKey?: string;
  readonly aaguid: string;
  readonly backupEligible: boolean;
  readonly backupState: boolean;
  readonly label: string;
}

/**
 * A new passkey plus the registration's authenticator data (the node checks
 * it once) and its PRF output, which the caller zero-fills when the
 * enrolment is done.
 */
export interface CreatedPasskey extends Passkey {
  readonly registrationAuthenticatorData: Uint8Array;
  readonly prf: Uint8Array;
}

export interface CreateOptions {
  readonly rpId: string;
  readonly rpName: string;
  readonly userName: string;
  readonly label: string;
  /** A roaming security key rather than this device's platform authenticator. */
  readonly securityKey?: boolean;
}

/**
 * A passkey the person made whose account is not finished yet: public data
 * only. A further try continues with it instead of making a second passkey.
 */
export interface UnfinishedPasskey {
  readonly rpId: string;
  readonly userName: string;
  readonly credentialId: Uint8Array;
  readonly authenticatorData: Uint8Array;
}

export async function createPasskey(
  opts: CreateOptions,
  api: CredentialsApi = browserCredentials(),
  unfinished: { current: UnfinishedPasskey | null } = { current: null },
): Promise<CreatedPasskey> {
  let held = unfinished.current;
  let atCreate: Uint8Array | null = null;
  if (!held || held.rpId !== opts.rpId || held.userName !== opts.userName) {
    const userId = crypto.getRandomValues(new Uint8Array(16));
    const registered = await registerWithPrf(api, {
      rp: { id: opts.rpId, name: opts.rpName },
      user: { id: userId, name: opts.userName, displayName: opts.userName },
      challenge: crypto.getRandomValues(new Uint8Array(32)),
      pubKeyCredParams: [
        { type: 'public-key', alg: -7 },
        { type: 'public-key', alg: -8 },
      ],
      authenticatorSelection: {
        residentKey: 'required',
        userVerification: 'required',
        ...(opts.securityKey ? { authenticatorAttachment: 'cross-platform' as const } : {}),
      },
      attestation: 'none',
    });
    const response = registered.credential.response as AuthenticatorAttestationResponse;
    atCreate = registered.prf;
    held = {
      rpId: opts.rpId,
      userName: opts.userName,
      credentialId: new Uint8Array(registered.credential.rawId),
      authenticatorData: new Uint8Array(response.getAuthenticatorData()),
    };
    unfinished.current = held;
  }
  const facts = registrationFacts(held.authenticatorData);
  // Most authenticators answer the PRF only at an assertion: ask once more.
  const prf =
    atCreate ?? (await opened(api, { rpId: opts.rpId, credentialId: held.credentialId })).prf;
  const keys = await compute().publicKeys(prf, ACCOUNT_KEY_LABEL);
  return {
    rpId: opts.rpId,
    credentialId: toHex(held.credentialId),
    publicKey: toHex(keys.mlDsaPublicKey),
    slhDsaPublicKey: toHex(keys.slhDsaPublicKey),
    aaguid: facts.aaguid,
    backupEligible: facts.backupEligible,
    backupState: facts.backupState,
    label: opts.label,
    registrationAuthenticatorData: held.authenticatorData,
    prf,
  };
}

/** The passkey's PRF output; also lets this browser find the account's names. */
async function opened(...args: Parameters<typeof evaluatePrf>) {
  const result = await evaluatePrf(...args);
  const id = args[1].credentialId ?? (result as { credentialId?: Uint8Array }).credentialId;
  if (id) await remember(toHex(id), result.prf).catch(() => undefined);
  return result;
}

/** The keystore entry for `passkey`. The chain sets its timing fields. */
export function keystoreCredential(passkey: Passkey): KeystoreCredential {
  return {
    rp_id: passkey.rpId,
    credential_id: passkey.credentialId,
    public_key: passkey.publicKey,
    aaguid: passkey.aaguid,
    backup_eligible: passkey.backupEligible,
    backup_state: passkey.backupState,
    counts_as_root_from_ms: 0,
    label: passkey.label,
  };
}

/** A passkey as the keystore lists it, back in the wallet's form. */
export function passkeyOf(credential: KeystoreCredential): Passkey {
  return {
    rpId: credential.rp_id,
    credentialId: credential.credential_id.replace(/^0x/, ''),
    publicKey: credential.public_key.replace(/^0x/, ''),
    aaguid: credential.aaguid,
    backupEligible: credential.backup_eligible,
    backupState: credential.backup_state,
    label: credential.label,
  };
}

/**
 * A passkey as the SDK's account signer: each signature asks the passkey
 * (user verification) for its PRF output, derives the keys, signs and wipes
 * them. The SLH-DSA leg is attached when the chain holds an SLH-DSA key for
 * the account (`slhDsa`, true for every account this wallet enrols).
 */
export class PasskeySigner extends PrfAccountSigner {
  constructor(
    readonly passkey: Passkey,
    api: CredentialsApi = browserCredentials(),
    slhDsa = true,
  ) {
    super(
      fromHex(passkey.publicKey),
      async () =>
        (
          await opened(api, {
            rpId: passkey.rpId,
            credentialId: fromHex(passkey.credentialId),
          })
        ).prf,
      {
        slhDsa,
        ...(passkey.slhDsaPublicKey ? { slhDsaKey: fromHex(passkey.slhDsaPublicKey) } : {}),
      },
    );
  }
}

/**
 * One passkey prompt for several signatures of one action: the PRF output is
 * kept until `use` returns, then wiped.
 */
export async function signOnce<T>(
  passkey: Passkey,
  use: (signer: PrfAccountSigner) => Promise<T>,
  api: CredentialsApi = browserCredentials(),
): Promise<T> {
  let held: Uint8Array | null = null;
  const prf = async () => {
    held ??= (await opened(api, { rpId: passkey.rpId, credentialId: fromHex(passkey.credentialId) })).prf;
    return held.slice();
  };
  try {
    return await use(
      new PrfAccountSigner(fromHex(passkey.publicKey), prf, {
        slhDsa: true,
        ...(passkey.slhDsaPublicKey ? { slhDsaKey: fromHex(passkey.slhDsaPublicKey) } : {}),
      }),
    );
  } finally {
    (held as Uint8Array | null)?.fill(0);
  }
}

/** A signer for a passkey that was just created: it reuses the PRF output the creation produced. */
export function signerOfCreated(created: CreatedPasskey, slhDsa = true): PrfAccountSigner {
  return new PrfAccountSigner(fromHex(created.publicKey), async () => created.prf.slice(), {
    slhDsa,
    ...(created.slhDsaPublicKey ? { slhDsaKey: fromHex(created.slhDsaPublicKey) } : {}),
  });
}

/** Which passkey the person picks on this device, for signing in. */
export async function pickPasskey(
  rpId: string,
  api: CredentialsApi = browserCredentials(),
): Promise<string> {
  const { prf, credentialId } = await opened(api, { rpId });
  prf.fill(0);
  return toHex(credentialId);
}

/** The SLH-DSA public key a passkey derives, hex. */
export async function slhDsaKeyOf(
  passkey: Passkey,
  api: CredentialsApi = browserCredentials(),
): Promise<string> {
  const { prf } = await opened(api, {
    rpId: passkey.rpId,
    credentialId: fromHex(passkey.credentialId),
  });
  try {
    return toHex((await compute().publicKeys(prf, ACCOUNT_KEY_LABEL)).slhDsaPublicKey);
  } finally {
    prf.fill(0);
  }
}
