/**
 * Sends a change this device approves, or keeps it. One passkey approval
 * either way: whoever holds the fee pays; if nobody does, the sponsor does;
 * with neither, the approved change waits on this device.
 */

import { type AccountSigner, KeystoreClient, type KeystoreUpdate, type RpcClient } from 'tenzro-sdk';

import { type Wallet, signerOf } from './account';
import { SPONSOR_URL } from './config';
import { type Held, hold } from './held';
import { type Sender, encodeRequest, hasApproved, sendChange } from './keystore';
import { payerOf, standing } from './registration';
import { toHex } from './bytes';

/**
 * Whether a keystore approval by this passkey must carry the second (SLH-DSA)
 * signature: only once the network holds that key. Sending it before is
 * refused, and signing without it is also much quicker.
 */
export async function approver(rpc: RpcClient, wallet: Wallet) {
  const key = await new KeystoreClient(rpc)
    .accountSigningKey(wallet.passkey.publicKey, wallet.account)
    .catch(() => null);
  return signerOf(wallet, undefined, Boolean(key?.slh_dsa));
}

export type Submitted = { readonly state: 'approved'; readonly tx: string } | { readonly state: 'held' };

export async function submit(
  rpc: RpcClient,
  sender: Sender,
  wallet: Wallet,
  signer: AccountSigner,
  update: KeystoreUpdate,
  _balance: bigint,
  keep: Pick<Held, 'what' | 'kind'>,
): Promise<Submitted> {
  const from = payerOf(await standing(rpc, wallet), wallet.account);
  if (from) {
    return { state: 'approved', tx: await sendChange(rpc, sender, wallet, signer, update) };
  }
  const approved = hasApproved(update, toHex(signer.mlDsaPublicKey()))
    ? update
    : await new KeystoreClient(rpc).approve(update, signer);
  if (SPONSOR_URL) {
    try {
      return { state: 'approved', tx: await sender.sponsored(approved) };
    } catch {
      // The sponsor is not paying today: the approval is not lost.
    }
  }
  hold({ account: wallet.account, ...keep, code: encodeRequest({ kind: 'approve', update: approved }) });
  return { state: 'held' };
}
