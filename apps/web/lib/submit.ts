/**
 * Sends a change this device approves, or keeps it. One passkey approval
 * either way: with a balance the account pays; without one the sponsor does;
 * with neither, the approved change waits on this device.
 */

import { type AccountSigner, KeystoreClient, type KeystoreUpdate, type RpcClient } from 'tenzro-sdk';

import { type Wallet, signerOf } from './account';
import { SPONSOR_URL } from './config';
import { type Held, hold } from './held';
import { type Sender, encodeRequest, hasApproved } from './keystore';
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
  balance: bigint,
  keep: Pick<Held, 'what' | 'kind'>,
): Promise<Submitted> {
  if (balance > 0n) {
    return { state: 'approved', tx: await sender.fromAccount(update, signer, wallet.account) };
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
