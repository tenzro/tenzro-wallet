/**
 * The account: a smart account whose keystore on chain lists the passkeys
 * that act for it. Creating one takes a passkey and nothing else: no seed
 * phrase, no key to write down. This device remembers only public data.
 */

import {
  ACCOUNT_OWNER_SIGNATURE_CONTEXT,
  type AccountSigner,
  type EnrollPasskeyResponse,
  type KeystoreAnchor,
  KeystoreClient,
  PasskeyRpcClient,
  type RpcClient,
  accountSignatureJson,
  messageRepresentative,
} from 'tenzro-sdk';

import { fromHex, toHex } from './bytes';
import {
  type CreatedPasskey,
  type CredentialsApi,
  type Passkey,
  PasskeySigner,
  browserCredentials,
  createPasskey,
  passkeyOf,
  slhDsaKeyOf,
  pickPasskey,
  signerOfCreated,
} from './passkey';

export interface Wallet {
  /** The account, `0x` hex as the node returns it. */
  readonly account: string;
  readonly did: string;
  /** This device's passkey. */
  readonly passkey: Passkey;
  /** The account's first passkey while its keystore is not yet on chain. */
  readonly anchor: KeystoreAnchor | null;
  /**
   * The passkey registration's authenticator data, hex. Public; the node asks
   * for it again when a further wallet is added before the keystore is on chain.
   */
  readonly registration?: string;
}

const STORE_KEY = 'wallet';

/** Where the wallet keeps its public data; tests pass a map. */
export interface WalletStore {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

function store(): WalletStore | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
}

export function loadWallet(s: WalletStore | null = store()): Wallet | null {
  const raw = s?.getItem(STORE_KEY);
  if (!raw) return null;
  try {
    return JSON.parse(raw) as Wallet;
  } catch {
    return null;
  }
}

export function saveWallet(wallet: Wallet, s: WalletStore | null = store()): void {
  s?.setItem(STORE_KEY, JSON.stringify(wallet));
}

export function forgetWallet(s: WalletStore | null = store()): void {
  s?.removeItem(STORE_KEY);
}

export function signerOf(wallet: Wallet, api?: CredentialsApi): PasskeySigner {
  return new PasskeySigner(wallet.passkey, api ?? browserCredentials());
}

/** Context of the identity registration statement the keys sign. */
const IDENTITY_REGISTRATION_CONTEXT = new TextEncoder().encode('tenzro/identity/registration');

/** A custody authorization by this device's passkey, for the challenge the node issued. */
export async function authorize(
  wallet: Wallet,
  challenge: { challenge_id: string; challenge_hex?: string },
  signer: AccountSigner = signerOf(wallet),
) {
  if (!challenge.challenge_hex) throw new Error('The node issued no challenge digest.');
  const digest = fromHex(challenge.challenge_hex);
  const legs = await signer.signAccount(
    await messageRepresentative(ACCOUNT_OWNER_SIGNATURE_CONTEXT, digest),
  );
  return {
    challenge_id: challenge.challenge_id,
    credential_id_hex: `0x${wallet.passkey.credentialId}`,
    signature: accountSignatureJson(legs),
    ...(wallet.anchor ? { anchor: wallet.anchor } : {}),
  };
}

export interface CreateAccountOptions {
  readonly rpId: string;
  readonly rpName: string;
  readonly name: string;
  readonly deviceLabel: string;
  readonly api?: CredentialsApi;
}

/**
 * A new passkey enrols with the network: it proves possession of the
 * ML-DSA-65 and SLH-DSA keys its PRF derives (both sign an `enroll_key`
 * custody challenge) and the node registers the account. A second call, with
 * the keys' signature over the registration statement, registers the
 * identity on chain. A passkey that cannot answer the PRF cannot make an
 * account: createPasskey refuses it before anything reaches the node.
 */
export async function enrollPasskey(rpc: RpcClient, created: CreatedPasskey, displayName: string) {
  const passkeys = new PasskeyRpcClient(rpc);
  const signer = signerOfCreated(created);
  try {
    // A custody challenge is single use: every enrolment call gets its own.
    const authorization = async () => {
      const challenge = await passkeys.createCustodyChallenge({
        account_address: `0x${created.publicKey}`,
        operation: 'enroll_key',
        target_hex: `0x${created.credentialId}`,
      });
      const digest = fromHex(challenge.challenge_hex);
      return {
        challenge_id: challenge.challenge_id,
        credential_id_hex: `0x${created.credentialId}`,
        signature: accountSignatureJson(
          await signer.signAccount(
            await messageRepresentative(ACCOUNT_OWNER_SIGNATURE_CONTEXT, digest),
          ),
        ),
      };
    };
    const params = {
      display_name: displayName,
      account_public_key_hex: `0x${created.publicKey}`,
      slh_dsa_public_key_hex: `0x${created.slhDsaPublicKey ?? ''}`,
      credential_id_hex: `0x${created.credentialId}`,
      registration_authenticator_data_hex: `0x${toHex(created.registrationAuthenticatorData)}`,
      rp_id: created.rpId,
      salt: 0,
    };
    let identityError: string | null = null;
    let enrolled = (await passkeys.enroll({
      ...params,
      authorization: await authorization(),
    })) as EnrollPasskeyResponse & IdentityStep;
    if (enrolled.identity_on_chain === false && enrolled.registration_statement_hex) {
      const statement = fromHex(enrolled.registration_statement_hex);
      const proof = accountSignatureJson(
        await signer.signAccount(
          await messageRepresentative(IDENTITY_REGISTRATION_CONTEXT, statement),
        ),
      );
      // The account exists once its keys are enrolled; the on-chain identity is a
      // second step the node may refuse, which is reported and does not undo the account.
      try {
        enrolled = (await passkeys.enroll({
          ...params,
          authorization: await authorization(),
          registration_proof: proof,
        })) as EnrollPasskeyResponse & IdentityStep;
      } catch (e) {
        identityError = e instanceof Error ? e.message : String(e);
      }
    }
    const { registrationAuthenticatorData: _a, prf: _p, ...made } = created;
    return { enrolled, passkey: made as Passkey, identityError };
  } finally {
    created.prf.fill(0);
  }
}

/** The identity step the node reports beside the enrolment. */
interface IdentityStep {
  identity_on_chain?: boolean;
  identity_tx?: string | null;
  registration_statement_hex?: string | null;
}

/**
 * One tap: the passkey is created, its keys prove possession of themselves
 * to the node, and the node answers the identity and account it derives. A
 * node of another operator, where there is one, must derive the same
 * account from the same passkey before the wallet accepts it.
 */
export async function createAccount(
  rpc: RpcClient,
  second: RpcClient | null,
  opts: CreateAccountOptions,
): Promise<Wallet> {
  const api = opts.api ?? browserCredentials();
  const created = await createPasskey(
    { rpId: opts.rpId, rpName: opts.rpName, userName: opts.name, label: opts.deviceLabel },
    api,
  );
  const { enrolled, passkey } = await enrollPasskey(rpc, created, opts.name);
  const anchor = enrolled.anchor;
  const check = new KeystoreClient(second ?? rpc);
  const view = await check.getKeystore(enrolled.smart_account_address, anchor ?? undefined);
  if (sameAccount(view.account, enrolled.smart_account_address) === false) {
    throw new Error('Two nodes derived different accounts for this passkey.');
  }
  return {
    account: enrolled.smart_account_address,
    did: enrolled.did,
    passkey,
    anchor,
    registration: toHex(created.registrationAuthenticatorData),
  };
}

export function sameAccount(a: string, b: string): boolean {
  const n = (x: string) =>
    x
      .replace(/^0x/, '')
      .toLowerCase()
      .replace(/(00){12}$/, '');
  return n(a) === n(b);
}

/**
 * Signing in on a device: the person picks a passkey, the network says which
 * account's keystore links it, and the keystore gives its public key.
 */
export async function signIn(
  rpc: RpcClient,
  rpId: string,
  api: CredentialsApi = browserCredentials(),
): Promise<Wallet> {
  const credentialId = await pickPasskey(rpId, api);
  const keystores = new KeystoreClient(rpc);
  const { accounts } = await keystores.resolveCredential(credentialId, rpId);
  const account = accounts[0];
  if (!account) {
    const local = loadWallet();
    if (local && local.passkey.credentialId === credentialId) return local;
    throw new Error(
      'No account on the network links this passkey yet. Open the wallet on the device that created it.',
    );
  }
  const view = await keystores.getKeystore(account);
  const credential = view.keystore?.credentials.find(
    (c) => c.credential_id.replace(/^0x/, '') === credentialId && c.rp_id === rpId,
  );
  if (!view.keystore || !credential) {
    throw new Error('The account no longer links this passkey.');
  }
  return {
    account,
    did: view.keystore.owner_did,
    passkey: passkeyOf(credential),
    anchor: null,
  };
}

/** Context of a signed message, as `tenzro_verifySignature` checks it. */
const SIGNED_MESSAGE_CONTEXT = new TextEncoder().encode('tenzro/signed-message');

/** Proof to one site that the person holds this account's key. Public data and one signature. */
export async function proveOwnership(
  wallet: Wallet,
  message: Uint8Array,
  signer: AccountSigner = signerOf(wallet),
) {
  const legs = await signer.signAccount(
    await messageRepresentative(SIGNED_MESSAGE_CONTEXT, message),
  );
  return {
    account: wallet.account,
    did: wallet.did,
    publicKey: wallet.passkey.publicKey,
    credentialId: wallet.passkey.credentialId,
    rpId: wallet.passkey.rpId,
    signature: accountSignatureJson(legs),
    anchor: wallet.anchor,
  };
}

/** A further wallet under the same identity, approved with this device's passkey. */
export async function addWallet(
  rpc: RpcClient,
  wallet: Wallet,
  salt: number,
  signer: AccountSigner = signerOf(wallet),
) {
  const passkeys = new PasskeyRpcClient(rpc);
  const { passkey } = wallet;
  const challenge = await passkeys.createCustodyChallenge({
    account_address: `0x${passkey.publicKey}`,
    operation: 'enroll_key',
    target_hex: `0x${passkey.credentialId}`,
  });
  if (!challenge.challenge_hex) throw new Error('The node issued no challenge digest.');
  const legs = await signer.signAccount(
    await messageRepresentative(ACCOUNT_OWNER_SIGNATURE_CONTEXT, fromHex(challenge.challenge_hex)),
  );
  // Known from enrolment; a device that signed in later derives it from the passkey.
  const slhDsa = passkey.slhDsaPublicKey ?? (await slhDsaKeyOf(passkey));
  const enrolled = await passkeys.enroll({
    account_public_key_hex: `0x${passkey.publicKey}`,
    slh_dsa_public_key_hex: `0x${slhDsa}`,
    credential_id_hex: `0x${passkey.credentialId}`,
    ...(wallet.registration
      ? { registration_authenticator_data_hex: `0x${wallet.registration}` }
      : {}),
    rp_id: passkey.rpId,
    salt,
    authorization: {
      challenge_id: challenge.challenge_id,
      credential_id_hex: `0x${passkey.credentialId}`,
      signature: accountSignatureJson(legs),
    },
  } as Parameters<PasskeyRpcClient['enroll']>[0]);
  return {
    account: enrolled.smart_account_address,
    did: enrolled.did,
    salt,
    anchor: enrolled.anchor ?? null,
  };
}
