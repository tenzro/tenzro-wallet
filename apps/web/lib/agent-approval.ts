/**
 * Approving, as an agent's owner, what a site asks about the agent: a new
 * agent, new limits, revoking it, or one action held for the owner.
 *
 * A site never chooses what is signed. For a change to an agent the wallet
 * asks its own node for the challenge of exactly the change it shows. For a
 * held action it computes the digest itself from the action it shows, and
 * refuses when that is not what the serving node asked for.
 */

import {
  ACCOUNT_OWNER_SIGNATURE_CONTEXT,
  type AccountSigner,
  type RpcClient,
  accountSignatureJson,
  messageRepresentative,
} from 'tenzro-sdk';

import { type Wallet, authorize } from './account';
import { fromHex, toHex } from './bytes';
import { agentNodes } from './identities';

export const NO_AGENT_NODE =
  'No node on the Tenzro test network runs agents yet, so there is nothing to approve. Nothing was signed.';

export type AgentApproval =
  | { readonly kind: 'delegate'; readonly terms: Terms }
  | { readonly kind: 'update'; readonly agentDid: string; readonly terms: Terms; readonly rotate: boolean }
  | { readonly kind: 'revoke'; readonly agentDid: string }
  | { readonly kind: 'step_up'; readonly stepUp: StepUp; readonly action: Action };

export interface Terms {
  readonly controller_did: string;
  readonly agent_name: string;
  readonly delegation_scope: Record<string, unknown>;
  readonly expires_at_ms?: number | null;
  readonly [k: string]: unknown;
}

export interface StepUp {
  readonly account: string;
  readonly nonce: string;
  readonly challenge_hex: string;
}

export interface Action {
  readonly agent_did: string;
  readonly machine_did: string;
  readonly operation: string;
  readonly counterparty?: string;
  readonly amount?: string | number;
  readonly asset?: string | null;
  readonly usd_e6?: number;
  readonly chain?: string;
  readonly payment_protocol?: string | null;
  readonly model?: string | null;
  readonly nonce?: number;
  readonly tainted?: boolean;
  readonly [k: string]: unknown;
}

/** Parts of an action this wallet cannot show in full, so will not sign. */
const UNSHOWN = ['payment', 'calls', 'escrow', 'remote_grant', 'ballot', 'veto_signal'] as const;

const text = (s: string) => new TextEncoder().encode(s);

function concat(parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

function be(value: bigint, bytes: number): Uint8Array {
  if (value < 0n || value >= 1n << BigInt(bytes * 8)) throw new Error('A number in the request is out of range.');
  const out = new Uint8Array(bytes);
  let v = value;
  for (let i = bytes - 1; i >= 0; i--) {
    out[i] = Number(v & 0xffn);
    v >>= 8n;
  }
  return out;
}

const field = (b: Uint8Array) => concat([be(BigInt(b.length), 4), b]);
const sha256 = async (b: Uint8Array) => new Uint8Array(await crypto.subtle.digest('SHA-256', b as BufferSource));

function whole(v: unknown): bigint {
  if (v === undefined || v === null) return 0n;
  // A large number that lost precision on the way gives another digest, which is refused below.
  return BigInt(v as string | number);
}

export async function actionDigest(a: Action): Promise<Uint8Array> {
  for (const k of UNSHOWN) {
    const v = a[k];
    if (v !== undefined && v !== null && !(Array.isArray(v) && v.length === 0)) {
      throw new Error('This action holds details this wallet cannot show, so it will not sign it.');
    }
  }
  const s = (v: string | null | undefined) => field(text(v ?? ''));
  return sha256(
    concat([
      text('tenzro/agent-action/v2'),
      s(a.agent_did),
      s(a.machine_did),
      s(a.operation),
      s(a.counterparty),
      be(whole(a.amount), 16),
      s(a.asset),
      be(whole(a.usd_e6), 8),
      field(new Uint8Array()),
      s(a.chain),
      s(a.payment_protocol),
      s(a.model),
      field(Uint8Array.of(0)),
      field(new Uint8Array()),
      field(new Uint8Array()),
      be(whole(a.nonce), 8),
      Uint8Array.of(a.tainted ? 1 : 0),
    ]),
  );
}

export async function custodyDigest(
  chainId: number,
  account: Uint8Array,
  operation: string,
  target: Uint8Array,
  nonce: Uint8Array,
): Promise<Uint8Array> {
  return sha256(
    concat([
      text('tenzro/custody-challenge/v3'),
      be(BigInt(chainId), 8),
      field(account),
      field(text(operation)),
      field(target),
      nonce,
    ]),
  );
}

/** What an owner signs to revoke `did`; the reason is fixed so a site cannot choose it. */
export const REVOCATION_REASON = 'revoked by its root';
export const revocationTarget = (did: string) =>
  sha256(concat([text('tenzro/identity-revocation/v1'), field(text(did)), field(text(REVOCATION_REASON))]));

const bare = (h: string) => h.replace(/^0x/, '').toLowerCase();

/** Reads what a site sent; refuses anything else. */
export function readApproval(params: unknown): AgentApproval {
  const p = params as Record<string, unknown> | null;
  const bad = () => new Error('The site sent a request the wallet cannot read.');
  const str = (v: unknown) => typeof v === 'string' && v.length > 0 && v.length < 300;
  const terms = p?.terms as Terms | undefined;
  const termsOk = () =>
    terms && str(terms.controller_did) && str(terms.agent_name) && typeof terms.delegation_scope === 'object';
  if (p?.kind === 'delegate' && termsOk()) return { kind: 'delegate', terms: terms as Terms };
  if (p?.kind === 'update' && termsOk() && str(p.agentDid)) {
    return { kind: 'update', agentDid: p.agentDid as string, terms: terms as Terms, rotate: p.rotate !== false };
  }
  if (p?.kind === 'revoke' && str(p.agentDid)) return { kind: 'revoke', agentDid: p.agentDid as string };
  const stepUp = p?.stepUp as StepUp | undefined;
  const action = p?.action as Action | undefined;
  if (
    p?.kind === 'step_up' &&
    stepUp &&
    /^(0x)?[0-9a-f]{40}([0-9a-f]{24})?$/i.test(stepUp.account) &&
    /^(0x)?[0-9a-f]{32}$/i.test(stepUp.nonce) &&
    /^(0x)?[0-9a-f]{64}$/i.test(stepUp.challenge_hex) &&
    action &&
    str(action.agent_did) &&
    str(action.machine_did) &&
    str(action.operation)
  ) {
    return { kind: 'step_up', stepUp, action };
  }
  throw bad();
}

/** What the person is approving, in plain lines. */
export function describeApproval(a: AgentApproval): [string, string][] {
  const tnzo = (v: unknown) => `${Number(whole(v)) / 1e18} TNZO`;
  if (a.kind === 'revoke') return [['Revoke the agent', a.agentDid]];
  if (a.kind === 'step_up') {
    const x = a.action;
    const lines: [string, string][] = [
      ['Allow once', x.operation],
      ['Agent', x.agent_did],
    ];
    if (whole(x.amount)) lines.push(['Amount', x.asset ? `${whole(x.amount)} of ${x.asset}` : tnzo(x.amount)]);
    if (x.counterparty) lines.push(['To', x.counterparty]);
    if (x.model) lines.push(['Model', x.model]);
    if (x.chain) lines.push(['Chain', x.chain]);
    return lines;
  }
  const lines: [string, string][] = [
    [a.kind === 'delegate' ? 'New agent' : 'Change the limits of', a.terms.agent_name],
  ];
  for (const [k, v] of Object.entries(a.terms.delegation_scope)) {
    if (v === null || v === undefined || (Array.isArray(v) && v.length === 0)) continue;
    lines.push([k.replace(/_/g, ' '), Array.isArray(v) ? v.join(', ') : String(v)]);
  }
  const nodes = (a.terms.serving_nodes ?? []) as { operator_did?: string }[];
  if (nodes.length) lines.push(['Run by', nodes.map((n) => String(n.operator_did)).join(', ')]);
  const capabilities = (a.terms.capabilities ?? []) as string[];
  if (capabilities.length) lines.push(['Capabilities', capabilities.join(', ')]);
  lines.push(['Ends', a.terms.expires_at_ms ? new Date(a.terms.expires_at_ms).toLocaleString() : 'No end date']);
  return lines;
}

/** Signs the approval with the owner's passkey. Sends nothing. */
export async function approveAgent(
  rpc: RpcClient,
  wallet: Wallet,
  a: AgentApproval,
  signer: AccountSigner,
) {
  // Revoking stays possible whatever the network runs.
  if (a.kind !== 'revoke' && (await agentNodes(rpc)).length === 0) throw new Error(NO_AGENT_NODE);
  if (a.kind === 'step_up') {
    const chainId = Number(BigInt(await rpc.call<string>('eth_chainId', [])));
    const account = fromHex(bare(a.stepUp.account));
    const digest = await custodyDigest(
      chainId,
      account,
      'agent_step_up',
      await actionDigest(a.action),
      fromHex(bare(a.stepUp.nonce)),
    );
    if (toHex(digest) !== bare(a.stepUp.challenge_hex)) {
      throw new Error('What the site shows is not what it asks you to sign. Nothing was signed.');
    }
    const legs = await signer.signAccount(await messageRepresentative(ACCOUNT_OWNER_SIGNATURE_CONTEXT, digest));
    return {
      step_up: {
        account: bare(a.stepUp.account),
        nonce: bare(a.stepUp.nonce),
        root_public_key: wallet.passkey.publicKey,
        signature: accountSignatureJson(legs),
      },
    };
  }
  if (a.kind !== 'revoke' && a.terms.controller_did !== wallet.did) {
    throw new Error('These limits name another owner.');
  }
  const challenge = await rpc.call<{ challenge_id: string; challenge_hex?: string }>('tenzro_createCustodyChallenge', {
    account_address: wallet.account,
    ...(a.kind === 'delegate'
      ? { operation: 'delegate_agent', delegation: a.terms }
      : a.kind === 'update'
        ? { operation: 'update_agent_terms', agent_did: a.agentDid, delegation: a.terms, rotate_tokens: a.rotate }
        : { operation: 'revoke_identity', target_hex: `0x${toHex(await revocationTarget(a.agentDid))}` }),
  });
  return { authorization: await authorize(wallet, challenge, signer) };
}
