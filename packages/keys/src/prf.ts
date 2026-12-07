/** One WebAuthn ceremony that returns a passkey's PRF output for a label. */

import { ACCOUNT_KEY_LABEL, prfSalt } from './derive';

/** The part of `navigator.credentials` this module uses; tests pass their own. */
export interface CredentialsApi {
  create(options: CredentialCreationOptions): Promise<Credential | null>;
  get(options: CredentialRequestOptions): Promise<Credential | null>;
}

/** The passkey cannot answer the PRF: the account cannot be made or unlocked with it. */
export class PrfUnsupported extends Error {
  constructor() {
    super(
      'This passkey cannot unlock Tenzro keys: it does not answer the WebAuthn PRF extension. ' +
        'Use a passkey from Apple Passwords, Google Password Manager or Windows Hello (February 2026 update or later), or a YubiKey 5 over USB. ' +
        'There is no seed phrase to fall back on.',
    );
    this.name = 'PrfUnsupported';
  }
}

type PrfClientResults = { prf?: { enabled?: boolean; results?: { first?: ArrayBuffer } } };

function first(credential: PublicKeyCredential): Uint8Array | null {
  const r = (credential.getClientExtensionResults?.() as PrfClientResults | undefined)?.prf?.results
    ?.first;
  return r ? new Uint8Array(r) : null;
}

/**
 * The PRF output of the passkey `credentialId` for `label`: one assertion
 * with user verification. The caller zero-fills the result after use.
 * `challenge` is a random value; the assertion's signature is not used.
 */
export async function evaluatePrf(
  api: CredentialsApi,
  opts: { rpId: string; credentialId?: Uint8Array; label?: string },
): Promise<{ prf: Uint8Array; credentialId: Uint8Array }> {
  const label = opts.label ?? ACCOUNT_KEY_LABEL;
  const credential = (await api.get({
    publicKey: {
      challenge: crypto.getRandomValues(new Uint8Array(32)),
      rpId: opts.rpId,
      userVerification: 'required',
      extensions: {
        prf: { eval: { first: prfSalt(label) as BufferSource } },
      } as AuthenticationExtensionsClientInputs,
      ...(opts.credentialId
        ? {
            allowCredentials: [
              { type: 'public-key' as const, id: opts.credentialId as BufferSource },
            ],
          }
        : {}),
    },
  })) as PublicKeyCredential | null;
  if (!credential) throw new Error('The passkey did not answer.');
  const prf = first(credential);
  if (!prf) throw new PrfUnsupported();
  return { prf, credentialId: new Uint8Array(credential.rawId) };
}

/** What a passkey registration gave: the credential and, when the authenticator answers at creation, its PRF output. */
export interface Registration {
  credential: PublicKeyCredential;
  prf: Uint8Array | null;
}

/** Registers a passkey asking for the PRF; if it answers only on `get`, the caller evaluates once more. */
export async function registerWithPrf(
  api: CredentialsApi,
  options: PublicKeyCredentialCreationOptions,
  label: string = ACCOUNT_KEY_LABEL,
): Promise<Registration> {
  const credential = (await api.create({
    publicKey: {
      ...options,
      extensions: {
        ...options.extensions,
        prf: { eval: { first: prfSalt(label) as BufferSource } },
      } as AuthenticationExtensionsClientInputs,
    },
  })) as PublicKeyCredential | null;
  if (!credential) throw new Error('No passkey was created.');
  return { credential, prf: first(credential) };
}
