/**
 * Writing the identity to the network, and who pays for a change.
 *
 * The wallet builds the registration itself and sends it from the passkey's
 * own address (the fee address), which its one key controls. It registers that
 * address first and the account second, so that fees can be paid from either.
 * Nothing here is sponsored: the fee address must hold TNZO.
 */

import {
  type AccountSigner,
  KeystoreClient,
  type RpcClient,
  type TypedTransaction,
  TypedTxClient,
  accountAddress,
  accountSignatureJson,
  messageRepresentative,
} from 'tenzro-sdk';

import type { Wallet } from './account';
import { fromHex, ledgerSlot, toHex, weiJson } from './bytes';

/** Gas of each transaction, as the network charges it. */
export const GAS = { register: 100_000, change: 120_000, transfer: 21_000 } as const;

/** The gas limit each transaction is sent with, and so what must be held to send it. */
export const LIMIT = { register: 100_000, change: 120_000, transfer: 21_000 } as const;

const CONTEXT = new TextEncoder().encode('tenzro/identity/registration');

/** The passkey's own address: the one its key controls without a keystore. */
export async function feeAddress(wallet: Pick<Wallet, 'passkey'>): Promise<string> {
  return `0x${toHex((await accountAddress(fromHex(wallet.passkey.publicKey))).slice(0, 20))}`;
}

/** Whether this device's passkey is the one the account and identity were made from. */
export function isFounder(wallet: Wallet): boolean {
  return Boolean(wallet.anchor) && wallet.anchor?.public_key.replace(/^0x/, '') === wallet.passkey.publicKey;
}

export interface Standing {
  readonly feeAddress: string;
  readonly feeBalance: bigint;
  readonly accountBalance: bigint;
  readonly gasPrice: bigint;
  /** One registration: the network's fixed price plus its gas. */
  readonly registrationFee: bigint;
  /** The fee address is registered and may send. */
  readonly feeBound: boolean;
  /** The account is registered and may send. */
  readonly accountBound: boolean;
}

const quantity = async (rpc: RpcClient, method: string, params: unknown[]) =>
  BigInt(await rpc.call<string | number>(method, params));

/**
 * The network's fixed price of one registration, set in US dollars and paid in
 * TNZO at the rate in force.
 */
async function postedFee(rpc: RpcClient): Promise<bigint> {
  const [params, rate] = await Promise.all([
    rpc.call<{ params?: { key: string; value: string }[] }>('tenzro_getNetworkParams', {}).catch(() => null),
    rpc.call<{ rate_nano_usd?: string }>('tenzro_getFeeRate', {}).catch(() => null),
  ]);
  const microUsd = params?.params?.find((p) => p.key === 'fees.identity_register_micro_usd')?.value;
  // One cent at ten cents a TNZO, should the node not say.
  if (!microUsd || !rate?.rate_nano_usd) return 10n ** 17n;
  return (BigInt(microUsd) * 10n ** 21n) / BigInt(rate.rate_nano_usd);
}

async function registrationsFrom(rpc: RpcClient, address: string): Promise<number> {
  const res = await rpc.call<{ transactions?: { type: string; status?: string | null; direction?: string }[] }>(
    'tenzro_getTransactionHistory',
    { address: ledgerSlot(address), limit: 100 },
  );
  return (res.transactions ?? []).filter(
    (t) => /register.?identity/i.test(t.type) && t.status !== 'reverted' && t.direction !== 'in',
  ).length;
}

export async function standing(rpc: RpcClient, wallet: Wallet): Promise<Standing> {
  const fee = await feeAddress(wallet);
  const keystores = new KeystoreClient(rpc);
  const [feeBalance, accountBalance, gasPrice, posted, sent, enrolled, view] = await Promise.all([
    quantity(rpc, 'eth_getBalance', [fee, 'latest']),
    quantity(rpc, 'eth_getBalance', [wallet.account, 'latest']),
    quantity(rpc, 'eth_gasPrice', []),
    postedFee(rpc),
    registrationsFrom(rpc, fee),
    keystores.accountSigningKey(wallet.passkey.publicKey, fee).catch(() => null),
    keystores.getKeystore(wallet.account, wallet.anchor ?? undefined).catch(() => null),
  ]);
  // A registration the network made itself names the account only. A device
  // added later did not register anything: a keystore on chain shows the
  // account already sends.
  const byNetwork = sent === 0 && isFounder(wallet) && Boolean(enrolled?.slh_dsa);
  return {
    feeAddress: fee,
    feeBalance,
    accountBalance,
    gasPrice,
    registrationFee: posted + needs(LIMIT.register, gasPrice),
    feeBound: sent >= 1,
    accountBound: sent >= 2 || byNetwork || (!isFounder(wallet) && Boolean(view?.on_chain)),
  };
}

/** What a transaction of this gas limit needs the sender to hold. */
export const needs = (gas: number, gasPrice: bigint) => BigInt(gas) * gasPrice;

export const registrationsLeft = (s: Standing) =>
  s.accountBound ? 0 : s.feeBound ? 1 : 2;

/** The address that can pay a keystore change now, if one can. */
export function payerOf(s: Standing, account: string): string | null {
  const need = needs(LIMIT.change, s.gasPrice);
  if (s.feeBound && s.feeBalance >= need) return s.feeAddress;
  if (s.accountBound && s.accountBalance >= need) return account;
  return null;
}

/**
 * `signer` as the network will take it now: it signs with the second
 * (SLH-DSA) key only once the network holds that key for it. Sending it
 * before, or leaving it out after, is refused.
 */
export async function fitted(rpc: RpcClient, signer: AccountSigner): Promise<AccountSigner> {
  const publicKey = signer.mlDsaPublicKey();
  // Asked about the key's own address, which it controls whatever the account's keystore says.
  const own = `0x${toHex((await accountAddress(publicKey)).slice(0, 20))}`;
  const enrolled = await new KeystoreClient(rpc).accountSigningKey(toHex(publicKey), own).catch(() => null);
  if (enrolled?.slh_dsa) return signer;
  const quick = (signer as { firstOnly?: () => AccountSigner }).firstOnly;
  if (quick) return quick.call(signer);
  return {
    mlDsaPublicKey: () => publicKey,
    signAccount: async (m: Uint8Array) => ({ mlDsa: (await signer.signAccount(m)).mlDsa }),
  } as AccountSigner;
}

// ── Registering ────────────────────────────────────────────────────────

const bytes = (hex: string) => Array.from(fromHex(hex.replace(/^0x/, '')));

interface Fields {
  did: string;
  name: string;
  publicKey: string;
  slhDsaKey: string;
  /** 20 bytes, `0x` hex: the address this registration binds to the identity. */
  address: string;
}

/** The digest the identity's keys sign, as the network computes it. */
export async function registrationStatement(f: Fields): Promise<Uint8Array> {
  const text = (s: string) => new TextEncoder().encode(s);
  const u64 = (n: number) => {
    const out = new Uint8Array(8);
    new DataView(out.buffer).setBigUint64(0, BigInt(n), true);
    return out;
  };
  const fields = [
    text(f.did),
    text('human'),
    text(f.name),
    new Uint8Array(bytes(f.publicKey)),
    text('ML-DSA-65'),
    text(f.address),
    new Uint8Array(bytes(ledgerSlot(f.address))),
    new Uint8Array(bytes(f.slhDsaKey)),
  ];
  const parts = [CONTEXT, ...fields.flatMap((b) => [u64(b.length), b]), u64(0)];
  const all = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  parts.reduce((at, p) => {
    all.set(p, at);
    return at + p.length;
  }, 0);
  return new Uint8Array(await crypto.subtle.digest('SHA-256', all));
}

export async function registration(f: Fields, signer: AccountSigner): Promise<TypedTransaction> {
  const signature = accountSignatureJson(
    await signer.signAccount(await messageRepresentative(CONTEXT, await registrationStatement(f))),
  );
  return {
    kind: 'RegisterIdentity',
    fields: {
      did: f.did,
      identity_type: 'human',
      display_name: f.name,
      controller_pubkey: bytes(f.publicKey),
      key_type: 'ML-DSA-65',
      wallet_id: f.address,
      wallet_address: bytes(ledgerSlot(f.address)),
      slh_dsa_verifying_key: bytes(f.slhDsaKey),
      metadata: {},
      proof: { Hardware: { signature } },
    },
  };
}

/** Waits for the network to include `hash`; throws what it says if it refused it. */
export async function confirmed(rpc: RpcClient, hash: string, waitMs = 60_000): Promise<void> {
  for (const end = Date.now() + waitMs; Date.now() < end; ) {
    const receipt = await rpc.call<{ status?: string; revertReason?: string } | null>(
      'eth_getTransactionReceipt',
      [hash],
    );
    if (receipt) {
      if (receipt.status === '0x1') return;
      throw new Error(receipt.revertReason || 'The network refused the transaction.');
    }
    await new Promise((r) => setTimeout(r, 1000));
  }
  throw new Error('Sent, but the network has not confirmed it yet. Look again in a minute.');
}

export function hashOf(result: unknown): string {
  if (typeof result === 'string') return result;
  const r = result as { tx_hash?: string; transaction_hash?: string; hash?: string } | null;
  return r?.tx_hash ?? r?.transaction_hash ?? r?.hash ?? '';
}

/**
 * Registers the identity, paid from the fee address. `signer` signs with both
 * keys; its `slhDsaPublicKey` is the key the registration enrols.
 */
export async function register(
  rpc: RpcClient,
  wallet: Wallet,
  signer: AccountSigner,
  slhDsaKey: string,
  name: string,
): Promise<string[]> {
  const s = await standing(rpc, wallet);
  const left = registrationsLeft(s);
  if (!left) return [];
  if (!isFounder(wallet)) {
    throw new Error('Only the device that created this wallet can register its identity.');
  }
  if (s.feeBalance < s.registrationFee * BigInt(left)) {
    throw new Error('The fee address does not hold enough TNZO yet.');
  }
  const txs = new TypedTxClient(rpc);
  const sent: string[] = [];
  for (const address of [s.feeAddress, wallet.account].slice(2 - left)) {
    const tx = await registration(
      { did: wallet.did, name, publicKey: wallet.passkey.publicKey, slhDsaKey, address },
      signer,
    );
    const hash = hashOf(
      await txs.send(await fitted(rpc, signer), { ...tx, from: ledgerSlot(s.feeAddress), gasLimit: LIMIT.register }),
    );
    await confirmed(rpc, hash);
    sent.push(hash);
  }
  return sent;
}

/** Moves what the fee address holds, less this transfer's fee, to the account. */
export async function returnLeftover(rpc: RpcClient, wallet: Wallet, signer: AccountSigner): Promise<string> {
  const s = await standing(rpc, wallet);
  const amount = s.feeBalance - needs(LIMIT.transfer, s.gasPrice);
  if (!s.feeBound || amount <= 0n) throw new Error('There is nothing to move.');
  const hash = hashOf(
    await new TypedTxClient(rpc).send(await fitted(rpc, signer), {
      kind: 'Transfer',
      from: ledgerSlot(s.feeAddress),
      to: ledgerSlot(wallet.account),
      fields: { amount: weiJson(amount) },
      gasLimit: LIMIT.transfer,
      gasPrice: Number(s.gasPrice),
    }),
  );
  await confirmed(rpc, hash);
  return hash;
}
