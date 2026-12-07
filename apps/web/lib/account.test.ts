import { ml_dsa65 } from '@noble/post-quantum/ml-dsa.js';
import { slh_dsa_shake_192s } from '@noble/post-quantum/slh-dsa.js';
import { LABEL_MLDSA65, LABEL_SLH_DSA, deriveAccountKeys } from '@tenzro/keys';
import { ACCOUNT_OWNER_SIGNATURE_CONTEXT, messageRepresentative } from 'tenzro-sdk';
import { describe, expect, it } from 'vitest';

import { authorize, createAccount, sameAccount, signIn, signerOf } from './account';
import { fromHex } from './bytes';
import { SoftAuthenticator, scriptedRpc } from './testing';

const RP = 'wallet.example';
const ACCOUNT = `0x${'ab'.repeat(20)}`;
const DIGEST = Array.from({ length: 32 }, (_, i) => i.toString(16).padStart(2, '0')).join('');
const REGISTRATION_STATEMENT = '5a'.repeat(32);
const REGISTRATION_CONTEXT = new TextEncoder().encode('tenzro/identity/registration');

type Sig = { ml_dsa: string; slh_dsa?: string };

/** What the node does with a two-leg signature: verifies both legs under the key's context. */
async function legsVerify(
  ctx: Uint8Array,
  digest: Uint8Array,
  mlKey: string,
  slhKey: string,
  sig: Sig,
) {
  const m = await messageRepresentative(ctx, digest);
  const ml = ml_dsa65.verify(fromHex(sig.ml_dsa), m, fromHex(mlKey), { context: LABEL_MLDSA65 });
  const slh =
    sig.slh_dsa !== undefined &&
    slh_dsa_shake_192s.verify(fromHex(sig.slh_dsa), m, fromHex(slhKey), { context: LABEL_SLH_DSA });
  return { ml, slh };
}

function node(account = ACCOUNT) {
  const enrolled: Record<string, unknown>[] = [];
  const checks: { challenge: boolean; proof: boolean }[] = [];
  const { rpc, calls } = scriptedRpc({
    tenzro_createCustodyChallenge: () => ({
      challenge_id: 'c1',
      challenge_hex: `0x${DIGEST}`,
    }),
    tenzro_enrollAccountKey: async (p) => {
      const q = p as {
        account_public_key_hex: string;
        slh_dsa_public_key_hex: string;
        credential_id_hex: string;
        authorization: { signature: Sig };
        registration_proof?: Sig;
      };
      enrolled.push(q as unknown as Record<string, unknown>);
      const ml = q.account_public_key_hex.slice(2);
      const slh = q.slh_dsa_public_key_hex.slice(2);
      const c = await legsVerify(
        ACCOUNT_OWNER_SIGNATURE_CONTEXT,
        fromHex(DIGEST),
        ml,
        slh,
        q.authorization.signature,
      );
      const proofOk = q.registration_proof
        ? await legsVerify(
            REGISTRATION_CONTEXT,
            fromHex(REGISTRATION_STATEMENT),
            ml,
            slh,
            q.registration_proof,
          )
        : null;
      checks.push({ challenge: c.ml && c.slh, proof: proofOk ? proofOk.ml && proofOk.slh : false });
      return {
        did: 'did:tenzro:human:alex',
        smart_account_address: account,
        credential_id_hex: q.credential_id_hex,
        anchor: {
          rp_id: RP,
          credential_id: q.credential_id_hex.slice(2),
          public_key: ml,
          aaguid: 'aa'.repeat(16),
          backup_eligible: false,
          backup_state: false,
          salt: 0,
        },
        identity_on_chain: Boolean(q.registration_proof),
        registration_statement_hex: REGISTRATION_STATEMENT,
      };
    },
    tenzro_getKeystore: (p) => ({ account: (p as { account: string }).account, on_chain: false }),
  });
  return { rpc, calls, enrolled, checks };
}

function second(account: string) {
  return scriptedRpc({ tenzro_getKeystore: () => ({ account, on_chain: false }) }).rpc;
}

const opts = (api: SoftAuthenticator) => ({
  rpId: RP,
  rpName: 'Example',
  name: 'Alex',
  deviceLabel: 'Laptop',
  api,
});

describe('account', () => {
  it('creates an account from one passkey: both derived keys prove possession and register the identity', async () => {
    const api = new SoftAuthenticator();
    const { rpc, calls, enrolled, checks } = node();
    const w = await createAccount(rpc, second(ACCOUNT), opts(api));
    expect(w.account).toBe(ACCOUNT);
    expect(w.did).toBe('did:tenzro:human:alex');
    expect(w.anchor?.public_key).toBe(w.passkey.publicKey);
    expect(w.passkey.publicKey).toHaveLength(1952 * 2);
    expect(w.passkey).not.toHaveProperty('registrationAuthenticatorData');
    expect(w.passkey).not.toHaveProperty('prf');
    const challenge = calls.find((c) => c.method === 'tenzro_createCustodyChallenge')!.params as {
      operation: string;
      target_hex: string;
    };
    expect(challenge.operation).toBe('enroll_key');
    expect(challenge.target_hex).toBe(`0x${w.passkey.credentialId}`);
    // First call proves possession; the second carries the identity registration proof.
    expect(enrolled).toHaveLength(2);
    expect(enrolled[0]!.rp_id).toBe(RP);
    expect(enrolled[0]!.registration_authenticator_data_hex).toMatch(/^0x[0-9a-f]+$/);
    expect(checks[0]!.challenge).toBe(true);
    expect(checks[1]).toEqual({ challenge: true, proof: true });
  });

  it('derives the same account key from the same passkey and a different one per account index', async () => {
    const api = new SoftAuthenticator();
    const { rpc } = node();
    const w = await createAccount(rpc, null, opts(api));
    const key = api.keys[0]!;
    const signer = signerOf(w, api);
    expect(Buffer.from(signer.mlDsaPublicKey()).toString('hex')).toBe(w.passkey.publicKey);
    expect(key.rpId).toBe(RP);
    const other = deriveAccountKeys(new Uint8Array(32).fill(1));
    expect(Buffer.from(other.mlDsaPublicKey).toString('hex')).not.toBe(w.passkey.publicKey);
  });

  it('refuses a passkey that cannot answer the PRF, before anything reaches the node', async () => {
    const api = new SoftAuthenticator(false, false);
    const { rpc, calls } = node();
    await expect(createAccount(rpc, null, opts(api))).rejects.toThrow(/PRF/);
    expect(calls).toHaveLength(0);
  });

  it('refuses an account a second node does not derive from the same passkey', async () => {
    const api = new SoftAuthenticator();
    const { rpc } = node();
    await expect(createAccount(rpc, second(`0x${'cd'.repeat(20)}`), opts(api))).rejects.toThrow(
      /different accounts/,
    );
  });

  it('signs in from any passkey the account links, through the network', async () => {
    const api = new SoftAuthenticator();
    const { rpc: creator } = node();
    const made = await createAccount(creator, null, opts(api));
    const { rpc } = scriptedRpc({
      tenzro_resolveCredential: (p) => {
        expect(p).toEqual({ credential_id: made.passkey.credentialId, rp_id: RP });
        return { accounts: [ACCOUNT] };
      },
      tenzro_getKeystore: () => ({
        account: ACCOUNT,
        on_chain: true,
        keystore: {
          owner_did: 'did:tenzro:human:alex',
          credentials: [
            {
              rp_id: RP,
              credential_id: made.passkey.credentialId,
              public_key: made.passkey.publicKey,
              aaguid: made.passkey.aaguid,
              backup_eligible: false,
              backup_state: false,
              counts_as_root_from_ms: 0,
              label: 'Laptop',
            },
          ],
        },
      }),
    });
    const w = await signIn(rpc, RP, api);
    expect(w.account).toBe(ACCOUNT);
    expect(w.passkey.publicKey).toBe(made.passkey.publicKey);
    expect(w.anchor).toBeNull();
  });

  it('carries the anchor in custody authorizations until the keystore is on chain', async () => {
    const api = new SoftAuthenticator();
    const { rpc } = node();
    const w = await createAccount(rpc, null, opts(api));
    const { PasskeySigner } = await import('./passkey');
    const auth = await authorize(
      w,
      { challenge_id: 'c2', challenge_hex: `0x${DIGEST}` },
      new PasskeySigner(w.passkey, api),
    );
    expect(auth.credential_id_hex).toBe(`0x${w.passkey.credentialId}`);
    expect(auth).toHaveProperty('anchor');
    const v = await legsVerify(
      ACCOUNT_OWNER_SIGNATURE_CONTEXT,
      fromHex(DIGEST),
      w.passkey.publicKey,
      w.passkey.slhDsaPublicKey ?? '',
      auth.signature,
    );
    expect(v).toEqual({ ml: true, slh: true });
    const settled = await authorize(
      { ...w, anchor: null },
      { challenge_id: 'c3', challenge_hex: `0x${DIGEST}` },
      new PasskeySigner(w.passkey, api, false),
    );
    expect(settled).not.toHaveProperty('anchor');
    expect(settled.signature.slh_dsa).toBeUndefined();
  });

  it('compares 20-byte accounts with their 32-byte ledger slots', () => {
    expect(sameAccount(ACCOUNT, `${ACCOUNT}${'00'.repeat(12)}`)).toBe(true);
    expect(sameAccount(ACCOUNT, `0x${'cd'.repeat(20)}`)).toBe(false);
  });
});
