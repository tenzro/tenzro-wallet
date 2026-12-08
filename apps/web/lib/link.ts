/**
 * The signed-in device's side of linking a new passkey: approve with one
 * passkey prompt, send when the network can take it, and otherwise keep the
 * approved change so nothing is lost.
 */

import { type KeystoreUpdate, KeystoreClient, type RpcClient } from 'tenzro-sdk';

import { type Wallet, sameAccount, signerOf } from './account';
import { SPONSOR_URL } from './config';
import { type ChangeRequest, approvalsNeeded, decodeRequest, networkSender } from './keystore';
import type { PairResult } from './pairing';

/** The new device's request, checked: it may only link one passkey, to this account, on this wallet. */
export function readLink(request: string, wallet: Wallet) {
  const req: ChangeRequest = decodeRequest(request);
  const op = req.update.op;
  const credential = typeof op === 'object' && 'add_credential' in op ? op.add_credential.credential : null;
  if (
    req.kind !== 'approve' ||
    !credential ||
    !sameAccount(req.update.account, wallet.account) ||
    credential.rp_id !== wallet.passkey.rpId
  ) {
    throw new Error('The other device asked for something else. Nothing was approved.');
  }
  return { update: req.update, credential };
}

const KEY = 'pairing.approved';

export interface Approved {
  readonly account: string;
  readonly label: string;
  readonly update: KeystoreUpdate;
}

export function savedLink(): Approved | null {
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? 'null') as Approved | null;
  } catch {
    return null;
  }
}

export function keepLink(link: Approved | null): void {
  try {
    if (link) localStorage.setItem(KEY, JSON.stringify(link, (_k, v) => (typeof v === 'bigint' ? Number(v) : v)));
    else localStorage.removeItem(KEY);
  } catch {
    // The person can scan again; nothing on chain depends on this.
  }
}

export const WAITS_FOR_FEE =
  'Approved. The network records a new device only once this wallet holds a little test TNZO to pay the fee, and there is no way to get it from here yet. Nothing is lost: when the wallet holds some, press Finish linking under Devices.';
export const WAITS_FOR_NETWORK =
  'Approved, but the network did not take the change just now. Nothing is lost: press Finish linking under Devices to send it again.';
export const WAITS_FOR_SECOND =
  'Approved on this device. This account asks two of its passkeys to agree: open Requests on another of your devices and paste the request code shown on Devices.';

/** Approve the link and send it if it can be sent. One passkey prompt. */
export async function approveLink(
  rpc: RpcClient,
  wallet: Wallet,
  update: KeystoreUpdate,
  label: string,
  balance: bigint,
  nowMs = Date.now(),
): Promise<PairResult> {
  const client = new KeystoreClient(rpc);
  const signer = signerOf(wallet);
  const view = await client.getKeystore(wallet.account, wallet.anchor ?? undefined);
  const needsSecond = approvalsNeeded(update.op, view, nowMs) > 1;
  if (!needsSecond && balance > 0n) {
    try {
      // This passkey's signature on the transaction is its approval.
      await networkSender(rpc).fromAccount(update, signer, wallet.account);
      keepLink(null);
      return { status: 'linked' };
    } catch (e) {
      if (e instanceof DOMException) throw e;
      console.error('link not sent', e);
    }
  }
  const approved = await client.approve(update, signer);
  keepLink({ account: wallet.account, label, update: approved });
  if (needsSecond) return { status: 'waiting', reason: WAITS_FOR_SECOND };
  if (SPONSOR_URL) {
    try {
      await networkSender(rpc).sponsored(approved);
      keepLink(null);
      return { status: 'linked' };
    } catch (e) {
      console.error('sponsor did not send the link', e);
    }
  }
  return { status: 'waiting', reason: balance > 0n || SPONSOR_URL ? WAITS_FOR_NETWORK : WAITS_FOR_FEE };
}

/** Send a link approved earlier. */
export async function finishLink(rpc: RpcClient, wallet: Wallet, link: Approved): Promise<void> {
  await networkSender(rpc).fromAccount(link.update, signerOf(wallet), wallet.account);
  keepLink(null);
}

export const credentialHex = (id: string) => id.replace(/^0x/, '');

// ── The new device, while the change is not on chain ───────────────────

const PENDING = 'pairing.joining';

export interface Joining {
  readonly account: string;
  readonly passkey: Wallet['passkey'];
}

export function joining(): Joining | null {
  try {
    return JSON.parse(localStorage.getItem(PENDING) ?? 'null') as Joining | null;
  } catch {
    return null;
  }
}

export function keepJoining(j: Joining | null): void {
  try {
    if (j) localStorage.setItem(PENDING, JSON.stringify(j));
    else localStorage.removeItem(PENDING);
  } catch {
    // Scanning again makes a new passkey; nothing is lost on chain.
  }
}

/** The wallet this device now has, once the account's keystore lists its passkey. */
export async function adopt(rpc: RpcClient, j: Joining): Promise<Wallet | null> {
  const view = await new KeystoreClient(rpc).getKeystore(j.account).catch(() => null);
  const linked = view?.keystore?.credentials.some((c) => credentialHex(c.credential_id) === j.passkey.credentialId);
  if (!view?.on_chain || !view.keystore || !linked) return null;
  keepJoining(null);
  return { account: j.account, did: view.keystore.owner_did, passkey: j.passkey, anchor: null };
}
