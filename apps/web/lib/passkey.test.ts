import { ml_dsa65 } from '@noble/post-quantum/ml-dsa.js';
import { LABEL_MLDSA65, PrfUnsupported, deriveAccountKeys } from '@tenzro/keys';
import { messageRepresentative } from 'tenzro-sdk';
import { describe, expect, it } from 'vitest';

import { fromHex, toHex } from './bytes';
import {
  PasskeySigner,
  createPasskey,
  keystoreCredential,
  passkeyOf,
  pickPasskey,
  signerOfCreated,
} from './passkey';
import { SoftAuthenticator } from './testing';

const RP = 'wallet.example';

async function make(api = new SoftAuthenticator()) {
  const created = await createPasskey(
    { rpId: RP, rpName: 'Example', userName: 'alex', label: 'Laptop' },
    api,
  );
  return { api, created };
}

describe('passkey', () => {
  it('derives the account key from the PRF the passkey answers, and records only public facts', async () => {
    const { api, created } = await make();
    expect(created.rpId).toBe(RP);
    expect(created.publicKey).toHaveLength(1952 * 2);
    expect(created.slhDsaPublicKey).toHaveLength(48 * 2);
    const prf = created.prf.slice();
    const keys = deriveAccountKeys(prf);
    expect(toHex(keys.mlDsaPublicKey)).toBe(created.publicKey);
    expect(api.keys).toHaveLength(1);
  });

  it('records the provider domain on the keystore credential and leaves timing to the chain', async () => {
    const { created } = await make();
    const c = keystoreCredential(created);
    expect(c.rp_id).toBe(RP);
    expect(c.public_key).toBe(created.publicKey);
    expect(c.counts_as_root_from_ms).toBe(0);
    expect(c).not.toHaveProperty('added_at_ms');
    expect(passkeyOf(c).publicKey).toBe(created.publicKey);
  });

  it('re-derives the same key at every signature and signs ML-DSA-65 under the SDK representative', async () => {
    const { api, created } = await make();
    const { prf: _p, registrationAuthenticatorData: _a, ...passkey } = created;
    const signer = new PasskeySigner(passkey, api, false);
    const mPrime = await messageRepresentative(
      new TextEncoder().encode('tenzro/tx'),
      new Uint8Array(32).fill(7),
    );
    const a = await signer.signAccount(mPrime);
    const b = await signer.signAccount(mPrime);
    expect(a.slhDsa).toBeUndefined();
    expect(a.mlDsa).toHaveLength(3309);
    for (const legs of [a, b]) {
      expect(
        ml_dsa65.verify(legs.mlDsa, mPrime, fromHex(passkey.publicKey), { context: LABEL_MLDSA65 }),
      ).toBe(true);
    }
    expect(api.assertions.length).toBe(3);
  });

  it('attaches the SLH-DSA leg only when the chain holds that key', async () => {
    const { api, created } = await make();
    const { prf: _p, registrationAuthenticatorData: _a, ...passkey } = created;
    const m = new Uint8Array(40).fill(1);
    expect((await new PasskeySigner(passkey, api, false).signAccount(m)).slhDsa).toBeUndefined();
    expect((await new PasskeySigner(passkey, api, true).signAccount(m)).slhDsa).toHaveLength(16224);
  });

  it('signs with a created passkey without a second ceremony, from a copy of its PRF output', async () => {
    const { created } = await make();
    const signer = signerOfCreated(created, false);
    await signer.signAccount(new Uint8Array(40));
    await signer.signAccount(new Uint8Array(40));
    expect(created.prf.some((b) => b !== 0)).toBe(true);
  });

  it('refuses a passkey that derives a different key than the account enrolled', async () => {
    const { api, created } = await make();
    const other = await make(api);
    const { prf: _p, registrationAuthenticatorData: _a, ...passkey } = created;
    const wrong = new PasskeySigner({ ...passkey, publicKey: other.created.publicKey }, api, false);
    await expect(wrong.signAccount(new Uint8Array(40))).rejects.toThrow(/different key/);
  });

  it('refuses to create an account with a passkey that cannot answer the PRF', async () => {
    const api = new SoftAuthenticator(false, false);
    await expect(
      createPasskey({ rpId: RP, rpName: 'Example', userName: 'alex', label: 'Laptop' }, api),
    ).rejects.toBeInstanceOf(PrfUnsupported);
  });

  it('picks a passkey on this device by its credential id', async () => {
    const { api, created } = await make();
    expect(await pickPasskey(RP, api)).toBe(created.credentialId);
  });
});
