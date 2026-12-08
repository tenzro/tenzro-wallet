/**
 * What happened, for the root and everything it owns. The network's records
 * come first; what only this device knows (approvals, drafts) is marked.
 */

import type { RpcClient } from 'tenzro-sdk';

import { ledgerSlot } from './bytes';
import { type Entry, journal } from './journal';

export interface Source {
  readonly account: string;
  readonly name: string;
  /** Absent for the root's own wallets. */
  readonly identity?: string;
  readonly identityName?: string;
}

export interface Row {
  readonly at: number | null;
  readonly kind: 'money in' | 'money out' | 'network change' | Entry['kind'];
  readonly what: string;
  readonly who: string;
  readonly wallet: string;
  readonly identity: string;
  /** Base units of TNZO, signed. */
  readonly amount: string;
  readonly fee: string;
  readonly record: string;
  readonly source: 'network' | 'this device';
  readonly pending: boolean;
}

interface Tx {
  hash: string;
  block_height: number;
  direction: string;
  type: string;
  from?: string;
  to?: string;
  value?: string | number;
  status?: string;
  fee_paid?: string | number;
}

const times = new Map<number, number | null>();

async function timeOf(rpc: RpcClient, height: number): Promise<number | null> {
  if (!times.has(height)) {
    const block = await rpc
      .call<{ timestamp?: string }>('eth_getBlockByNumber', [`0x${height.toString(16)}`, false])
      .catch(() => null);
    const t = block?.timestamp ? Number(block.timestamp) : null;
    times.set(height, t === null ? null : t < 10_000_000_000 ? t * 1000 : t);
  }
  return times.get(height) ?? null;
}

const short = (a?: string) => (a ? `${a.slice(0, 10)}…` : 'unknown');
const CHANGE: Record<string, string> = {
  KeystoreUpdate: 'Wallet security changed (devices or recovery)',
  RegisterIdentity: 'Identity registered',
  SetAgentTerms: 'Agent linked or its limits changed',
  AgentAct: 'An agent acted',
  PauseAgent: 'Agent paused',
  RevokeIdentity: 'Identity revoked',
  PostAgentBond: 'Agent bond posted',
};

export async function networkRows(rpc: RpcClient, sources: Source[]): Promise<Row[]> {
  const rows: Row[] = [];
  for (const s of sources) {
    let cursor: string | null = null;
    for (let page = 0; page < 5; page++) {
      const res: { transactions: Tx[]; cursor: string | null } = await rpc.call('tenzro_getTransactionHistory', {
        address: ledgerSlot(s.account),
        limit: 100,
        ...(cursor ? { cursor } : {}),
      });
      for (const t of res.transactions) {
        const incoming = t.direction === 'received';
        const money = t.type === 'Transfer';
        const failed = t.status === 'reverted';
        const value = BigInt(t.value ?? 0);
        rows.push({
          at: await timeOf(rpc, t.block_height),
          kind: money ? (incoming ? 'money in' : 'money out') : 'network change',
          what: `${money ? (incoming ? `Received from ${short(t.from)}` : `Sent to ${short(t.to)}`) : (CHANGE[t.type] ?? t.type)}${failed ? ' (refused by the network)' : ''}`,
          who: incoming ? short(t.from) : (s.identityName ?? 'You'),
          wallet: s.name,
          identity: s.identity ?? '',
          amount: money && !failed ? String(incoming ? value : -value) : '0',
          fee: incoming ? '0' : String(t.fee_paid ?? 0),
          record: t.hash,
          source: 'network',
          pending: false,
        });
      }
      cursor = res.cursor;
      if (!cursor) break;
    }
  }
  return rows;
}

export function deviceRows(names: Map<string, string>): Row[] {
  return journal().map((e) => ({
    at: e.at,
    kind: e.kind,
    what: e.what,
    who: 'You',
    wallet: '',
    identity: e.identity ?? '',
    amount: '0',
    fee: '0',
    record: e.identity ? (names.get(e.identity) ?? '') : '',
    source: 'this device',
    pending: /waiting/i.test(e.what),
  }));
}

export interface Filter {
  readonly identity?: string;
  readonly wallet?: string;
  readonly kind?: string;
  readonly from?: string;
  readonly to?: string;
  readonly text?: string;
}

export function filterRows(rows: Row[], f: Filter): Row[] {
  const from = f.from ? Date.parse(`${f.from}T00:00:00`) : null;
  const to = f.to ? Date.parse(`${f.to}T23:59:59.999`) : null;
  const text = f.text?.toLowerCase();
  return rows
    .filter(
      (r) =>
        (!f.identity || (f.identity === 'you' ? r.identity === '' : r.identity === f.identity)) &&
        (!f.wallet || r.wallet === f.wallet) &&
        (!f.kind || r.kind === f.kind) &&
        (from === null || (r.at ?? 0) >= from) &&
        (to === null || (r.at ?? 0) <= to) &&
        (!text || `${r.what} ${r.who} ${r.wallet} ${r.record}`.toLowerCase().includes(text)),
    )
    .sort((a, b) => (b.at ?? 0) - (a.at ?? 0));
}

export function totals(rows: Row[]) {
  const by = new Map<string, { in: bigint; out: bigint; fees: bigint }>();
  for (const r of rows) {
    if (!r.wallet) continue;
    const t = by.get(r.wallet) ?? { in: 0n, out: 0n, fees: 0n };
    const a = BigInt(r.amount);
    if (a > 0n) t.in += a;
    else t.out -= a;
    t.fees += BigInt(r.fee);
    by.set(r.wallet, t);
  }
  return [...by.entries()].map(([wallet, t]) => ({ wallet, ...t }));
}

export function toCsv(rows: Row[]): string {
  const cell = (v: string) => {
    // A cell that starts like a formula is written as text.
    const safe = /^[=+\-@\t\r]/.test(v) && !/^-\d+$/.test(v) ? `'${v}` : v;
    return `"${safe.replace(/"/g, '""')}"`;
  };
  const head = ['date', 'kind', 'what', 'who', 'wallet', 'amount_wei', 'fee_wei', 'record', 'source'];
  return [
    head.join(','),
    ...rows.map((r) =>
      [r.at ? new Date(r.at).toISOString() : '', r.kind, r.what, r.who, r.wallet, r.amount, r.fee, r.record, r.source]
        .map(cell)
        .join(','),
    ),
  ].join('\r\n');
}
