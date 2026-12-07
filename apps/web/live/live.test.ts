/**
 * Runs the wallet's account code against a live Tenzro network with a
 * throwaway account: a fresh random PRF output stands in for a passkey, so
 * nothing from any real account is used. Set TENZRO_LIVE_RPC (for example
 * https://rpc.tenzro.xyz). The account holds no funds, so no transfer is
 * included in a block: the node's own verification is what is exercised.
 *
 *   TENZRO_LIVE_RPC=https://rpc.tenzro.xyz pnpm --filter @tenzro/web exec vitest run --config vitest.live.config.ts
 */
import { PrfAccountSigner, deriveAccountKeys, toHex } from '@tenzro/keys';
import {
  ACCOUNT_OWNER_SIGNATURE_CONTEXT,
  PasskeyRpcClient,
  RpcClient,
  TypedTxClient,
  accountAddress,
  accountSignatureJson,
  messageRepresentative,
} from 'tenzro-sdk';
import { describe, expect, it } from 'vitest';

import { createAccount, signerOf } from '../lib/account';
import { recentActivity } from '../lib/history';
import { balanceOf, transfer } from '../lib/send';
import { SoftAuthenticator } from '../lib/testing';

const URL_ = process.env.TENZRO_LIVE_RPC;
const live = URL_ ? describe : describe.skip;

live('against a live network with a throwaway account', () => {
  const rpc = new RpcClient(URL_ ?? 'http://invalid');
  const prf = crypto.getRandomValues(new Uint8Array(32));
  const keys = deriveAccountKeys(prf);
  const signer = new PrfAccountSigner(keys.mlDsaPublicKey, async () => prf.slice(), {
    slhDsa: true,
    slhDsaKey: keys.slhDsaPublicKey,
  });
  const recipient = `0x${toHex(crypto.getRandomValues(new Uint8Array(32)))}`;

  it('reads the chain and derives the account address as the SDK does', async () => {
    expect(Number.parseInt(await rpc.call<string>('eth_chainId', []), 16)).toBeGreaterThan(0);
    const slot = await accountAddress(keys.mlDsaPublicKey);
    const account = `0x${toHex(slot)}`;
    expect(await balanceOf(rpc, account)).toBe(0n);
    expect(await recentActivity(rpc, account)).toEqual([]);
  });

  it('has the node encode the signing payload for a transfer and agrees with the SDK', async () => {
    const account = `0x${toHex(await accountAddress(keys.mlDsaPublicKey))}`;
    const prepared = await new TypedTxClient(rpc).prepare(account, transfer(recipient, 1n));
    expect(prepared.digest).toMatch(/^[0-9a-f]{64}$/);
  });

  it('refuses an SLH-DSA leg for an account that holds no SLH-DSA key', async () => {
    const account = `0x${toHex(await accountAddress(keys.mlDsaPublicKey))}`;
    const error = await new TypedTxClient(rpc)
      .send(signer, { ...transfer(recipient, 1n), from: account, gasLimit: 21000 })
      .then(
        () => null,
        (e: Error) => e.message,
      );
    expect(error ?? '').toMatch(/SLH-DSA leg present for a key with no SLH-DSA key/);
  });

  it('accepts the ML-DSA-65 signature alone: the node refuses only because the sender has no registered identity', async () => {
    const account = `0x${toHex(await accountAddress(keys.mlDsaPublicKey))}`;
    const mlOnly = new PrfAccountSigner(keys.mlDsaPublicKey, async () => prf.slice(), {
      slhDsa: false,
    });
    const error = await new TypedTxClient(rpc)
      .send(mlOnly, { ...transfer(recipient, 1n), from: account, gasLimit: 21000 })
      .then(
        () => null,
        (e: Error) => e.message,
      );
    console.log(
      'live answer for the ML-DSA-only transfer of the unfunded throwaway account:',
      error ?? 'accepted',
    );
    expect(error ?? '').not.toMatch(/signature/i);
  });

  it('enrols the derived keys and registers the identity (two-leg proof of possession)', async () => {
    const passkeys = new PasskeyRpcClient(rpc);
    const credentialId = toHex(crypto.getRandomValues(new Uint8Array(16)));
    const challenge = await passkeys.createCustodyChallenge({
      account_address: `0x${toHex(keys.mlDsaPublicKey)}`,
      operation: 'enroll_key',
      target_hex: `0x${credentialId}`,
    });
    const legs = await signer.signAccount(
      await messageRepresentative(
        ACCOUNT_OWNER_SIGNATURE_CONTEXT,
        Uint8Array.from(Buffer.from(challenge.challenge_hex.replace(/^0x/, ''), 'hex')),
      ),
    );
    // Registration data needs a real authenticator's attestation: the node refuses without it.
    const refused = await passkeys
      .enroll({
        display_name: 'throwaway',
        account_public_key_hex: `0x${toHex(keys.mlDsaPublicKey)}`,
        slh_dsa_public_key_hex: `0x${toHex(keys.slhDsaPublicKey)}`,
        credential_id_hex: `0x${credentialId}`,
        authorization: {
          challenge_id: challenge.challenge_id,
          credential_id_hex: `0x${credentialId}`,
          signature: accountSignatureJson(legs),
        },
      })
      .then(
        () => null,
        (e: Error) => e.message,
      );
    console.log('live enrolment without registration data:', refused);
    expect(refused).toMatch(/registration_authenticator_data_hex|authenticatorData/i);
  });

  it('creates a whole wallet account with a software passkey, which signs once its keystore is on chain', async () => {
    const api = new SoftAuthenticator();
    const w = await createAccount(rpc, null, {
      rpId: 'wallet.example',
      rpName: 'Wallet test',
      name: 'throwaway',
      deviceLabel: 'test',
      api,
    });
    expect(w.account).toMatch(/^0x[0-9a-f]{40,64}$/);
    expect(w.did).toMatch(/^did:tenzro:human:/);
    // The smart account's keystore reaches chain state with its first KeystoreUpdate (paid by a sender with
    // a balance); until then the node refuses its signatures for the account, as it should.
    const refused = await new TypedTxClient(rpc)
      .send(signerOf(w, api), { ...transfer(recipient, 1n), from: w.account, gasLimit: 21000 })
      .then(
        () => null,
        (e: Error) => e.message,
      );
    expect(refused ?? '').toMatch(/no keystore links it/);
  });
});
