/**
 * Adding a device by QR. The code only starts a request: the new device is
 * added by a passkey approval on a device already on the account, after the
 * person has seen its name and the same number on both screens.
 */

import { type AccountSigner, KeystoreClient, type KeystoreUpdate, type RpcClient } from 'tenzro-sdk';

import { type Wallet, sameAccount } from './account';
import { record } from './journal';
import {
  type ChangeRequest,
  type Sender,
  approvalsNeeded,
  decodeRequest,
  encodeRequest,
  fingerprint,
} from './keystore';
import type { Passkey } from './passkey';
import { submit } from './submit';

/** What the QR code's mailbox tells the new device. */
export interface JoinInvite {
  readonly account: string;
  readonly did: string;
  readonly anchor: Wallet['anchor'];
  /** Whose wallet, as the person named this device. */
  readonly owner: string;
  readonly channel: string;
  /** The inviting device's passkey, public: a synced copy of it also signs in. */
  readonly passkey: Passkey;
}

export interface JoinAsk {
  readonly device: string;
  readonly code: string;
}

/** Six digits both screens show, from the exact change that is approved. */
export async function matchNumber(update: KeystoreUpdate): Promise<string> {
  const n = Number.parseInt((await fingerprint(update)).slice(0, 12), 16) % 1_000_000;
  const s = String(n).padStart(6, '0');
  return `${s.slice(0, 3)} ${s.slice(3)}`;
}

export interface Checked {
  readonly req: ChangeRequest;
  readonly number: string;
  readonly label: string;
  readonly credentialId: string;
}

/** Refuses anything but "add one passkey of this wallet's domain to this account". */
export async function checkAsk(
  rpc: RpcClient,
  wallet: Wallet,
  ask: JoinAsk,
  domain: string,
): Promise<Checked> {
  const req = decodeRequest(ask.code);
  const op = req.update.op;
  if (
    req.kind !== 'approve' ||
    typeof op === 'string' ||
    !('add_credential' in op) ||
    Object.keys(op).length !== 1 ||
    req.update.approvals.length !== 0 ||
    !req.update.possession
  ) {
    throw new Error('That request asks for something other than adding a device. It was refused.');
  }
  if (!sameAccount(req.update.account, wallet.account)) {
    throw new Error('That request is for another wallet. It was refused.');
  }
  const credential = op.add_credential.credential;
  if (credential.rp_id !== domain) {
    throw new Error('That passkey was made on another website. It was refused.');
  }
  const view = await new KeystoreClient(rpc).getKeystore(wallet.account, wallet.anchor ?? undefined);
  if (view.commitment !== req.update.previous_commitment) {
    throw new Error('Your wallet changed since the code was shown. Show a new code.');
  }
  return {
    req,
    number: await matchNumber(req.update),
    label: credential.label,
    credentialId: credential.credential_id.replace(/^0x/, ''),
  };
}

export type Approved =
  | { readonly state: 'approved'; readonly tx: string }
  /** Signed and kept: it reaches the network once the fee can be paid. */
  | { readonly state: 'held' }
  /** The account asks for two passkeys: another device approves this code. */
  | { readonly state: 'second'; readonly request: string };

export async function approveAsk(
  rpc: RpcClient,
  sender: Sender,
  wallet: Wallet,
  signer: AccountSigner,
  asked: Checked,
  balance: bigint,
): Promise<Approved> {
  const client = new KeystoreClient(rpc);
  const view = await client.getKeystore(wallet.account, wallet.anchor ?? undefined);
  const { update } = asked.req;
  if (approvalsNeeded(update.op, view, Date.now()) > 1) {
    const approved = await client.approve(update, signer);
    return { state: 'second', request: encodeRequest({ kind: 'approve', update: approved }) };
  }
  const out = await submit(rpc, sender, wallet, signer, update, balance, {
    what: `Add the device "${asked.label}"`,
    kind: 'add-device',
  });
  record('device', out.state === 'approved' ? `Added the device "${asked.label}".` : `Approved the device "${asked.label}". Waiting to be sent.`);
  return out;
}
