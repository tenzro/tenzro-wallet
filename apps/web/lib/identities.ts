/**
 * A root identity (the person) owns identities; each is linked to wallets and
 * to agents or machines. Every link is approved with the root's passkey. The
 * network records agents; it has no record yet for a plain owned identity or
 * its wallet names, so those are kept on this device with the approval.
 */

import { type RpcClient, TypedTxClient, accountSignatureJson, messageRepresentative } from 'tenzro-sdk';

import { type Wallet, addWallet, signerOf } from './account';
import { type HeldAction, type Level, type Policy, answer } from './autonomy';
import { toHex } from './bytes';
import { record } from './journal';
import { fitted } from './registration';

export interface LinkedWallet {
  readonly name: string;
  readonly account: string;
  readonly salt: number;
}

export interface Assignment {
  readonly type: 'agent' | 'machine';
  readonly name: string;
  readonly policy: Policy;
  /** `waiting`: saved and approved, not on the network yet. */
  readonly status: 'waiting' | 'active' | 'paused' | 'revoked';
  readonly did?: string;
  /** For a machine: its public key, as this wallet's owner approved it. */
  readonly machineKey?: string;
  readonly waitsFor?: string;
}

export interface Identity {
  readonly id: string;
  readonly name: string;
  readonly purpose: 'agent' | 'machine';
  readonly parent?: string;
  readonly createdAt: number;
  readonly wallets: LinkedWallet[];
  readonly links: Assignment[];
  readonly revoked?: boolean;
}

export interface Book {
  /** The root's further wallets; Main is the account itself. */
  readonly wallets: LinkedWallet[];
  readonly identities: Identity[];
  readonly held: HeldAction[];
}

const EMPTY: Book = { wallets: [], identities: [], held: [] };
const key = (account: string) => `wallet.book.${account}`;

export function loadBook(account: string): Book {
  try {
    return { ...EMPTY, ...JSON.parse(localStorage.getItem(key(account)) ?? '{}') };
  } catch {
    return EMPTY;
  }
}

/** Writes the list with the time it was last changed. */
export function storeBook(account: string, book: Book, at: number): void {
  localStorage.setItem(key(account), JSON.stringify(book));
  localStorage.setItem(`${key(account)}.at`, String(at));
  window.dispatchEvent(new Event('wallet-book'));
}

export function saveBook(account: string, book: Book): void {
  storeBook(account, book, Date.now());
  window.dispatchEvent(new Event('wallet-book-changed'));
}

/** Names and links only, for a site the person agreed to show them to. */
export function sharedNames(account: string) {
  const b = loadBook(account);
  const wallets = (list: LinkedWallet[]) => list.map((w) => ({ name: w.name, account: w.account }));
  return {
    wallets: wallets(b.wallets),
    identities: b.identities
      .filter((i) => !i.revoked)
      .map((i) => ({
        name: i.name,
        purpose: i.purpose,
        wallets: wallets(i.wallets),
        links: i.links.filter((l) => l.status !== 'revoked').map((l) => ({ type: l.type, name: l.name, status: l.status })),
      })),
  };
}

export function update(account: string, f: (b: Book) => Book): void {
  saveBook(account, f(loadBook(account)));
}

export const change = (account: string, id: string, f: (i: Identity) => Identity) =>
  update(account, (b) => ({ ...b, identities: b.identities.map((i) => (i.id === id ? f(i) : i)) }));

const OWNS = new TextEncoder().encode('tenzro/wallet/owner-approval');

/** One passkey approval of a plain sentence about what is linked to what. */
export async function approve(wallet: Wallet, statement: string): Promise<string> {
  const text = JSON.stringify({ owner: wallet.did, statement, at: Date.now() });
  const legs = await signerOf(wallet, undefined, false).signAccount(
    await messageRepresentative(OWNS, new TextEncoder().encode(text)),
  );
  const signature = accountSignatureJson(legs).ml_dsa as string;
  record('approval', statement);
  return signature;
}

export async function createIdentity(wallet: Wallet, name: string, purpose: Identity['purpose']): Promise<Identity> {
  const clean = name.trim();
  if (!clean) throw new Error('Give the identity a name.');
  if (loadBook(wallet.account).identities.some((i) => !i.revoked && i.name.toLowerCase() === clean.toLowerCase())) {
    throw new Error('You already own an identity with that name.');
  }
  await approve(wallet, `I own the identity "${clean}".`);
  const identity: Identity = {
    id: toHex(crypto.getRandomValues(new Uint8Array(8))),
    name: clean,
    purpose,
    createdAt: Date.now(),
    wallets: [],
    links: [],
  };
  update(wallet.account, (b) => ({ ...b, identities: [...b.identities, identity] }));
  record('identity', `Created the identity "${clean}".`, identity.id);
  return identity;
}

/** A further wallet from the same passkey, registered with the network. */
export async function linkWallet(rpc: RpcClient, wallet: Wallet, name: string, identity?: string): Promise<LinkedWallet> {
  const clean = name.trim();
  if (!clean) throw new Error('Name the wallet.');
  const book = loadBook(wallet.account);
  const salt = 1 + Math.max(0, ...book.wallets.map((w) => w.salt), ...book.identities.flatMap((i) => i.wallets.map((w) => w.salt)));
  const made = await addWallet(rpc, wallet, salt);
  const linked = { name: clean, account: made.account, salt };
  if (identity) change(wallet.account, identity, (i) => ({ ...i, wallets: [...i.wallets, linked] }));
  else update(wallet.account, (b) => ({ ...b, wallets: [...b.wallets, linked] }));
  record('wallet', `Linked the wallet "${clean}".`, identity);
  return linked;
}

/** The nodes that run agents, if any does yet. */
export async function agentNodes(rpc: RpcClient): Promise<{ machine_did: string; operator_did: string }[]> {
  const res = await rpc
    .call<{ providers?: Record<string, unknown>[] } | Record<string, unknown>[]>('tenzro_listProviders', {})
    .catch(() => null);
  const list = Array.isArray(res) ? res : (res?.providers ?? []);
  return list
    .filter((p) => (p.capabilities as string[] | undefined)?.includes('agent_serving'))
    .filter((p) => p.machine_did && p.operator_did)
    .map((p) => ({ machine_did: String(p.machine_did), operator_did: String(p.operator_did) }));
}

export function resolveHeld(account: string, id: string, yes: boolean, now = Date.now()): void {
  update(account, (b) => ({ ...b, held: b.held.map((h) => (h.id === id ? answer(h, yes, now) : h)) }));
  record('approval', `${yes ? 'Approved' : 'Refused'} a held action.`);
}

/** Pausing and revoking take effect on the network when the agent is on it. */
export async function pauseOnNetwork(rpc: RpcClient, wallet: Wallet, agentDid: string, until: number | null) {
  await new TypedTxClient(rpc).send(await fitted(rpc, signerOf(wallet)), {
    kind: 'PauseAgent',
    from: wallet.account,
    fields: { agent_did: agentDid, controller_did: wallet.did, reason_code: 'owner', reason_text: 'Paused by its owner', until },
  } as never);
}

export const LEVEL_ORDER: Level[] = ['ask', 'limits', 'own'];

/** Agents the network itself records under this root. */
export async function networkAgents(rpc: RpcClient, did: string) {
  const bonds = await rpc
    .call<{ bonds?: { agent_did: string }[] }>('tenzro_listAgentBondsByController', { controller_did: did })
    .catch(() => null);
  return Promise.all(
    (bonds?.bonds ?? []).map(async (b) => {
      const t = await rpc
        .call<{ status?: string; updated_at_ms?: number; terms?: { agent_name?: string; expires_at_ms?: number; controller_did?: string } } | null>(
          'tenzro_getAgentTerms',
          { agent_did: b.agent_did },
        )
        .catch(() => null);
      return { did: b.agent_did, terms: t };
    }),
  ).then((list) =>
    // Ownership comes from the root's signed Terms, never from the text of a DID.
    list.filter((a) => a.terms?.terms?.controller_did === did),
  );
}
