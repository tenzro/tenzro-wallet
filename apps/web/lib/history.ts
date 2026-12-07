/** The account's recent transactions, read from the node's transaction index. */

import type { RpcClient } from 'tenzro-sdk';

import { ledgerSlot } from './bytes';

export interface Activity {
  readonly hash: string;
  readonly height: number;
  readonly direction: 'in' | 'out' | string;
  readonly kind: string;
  readonly from: string | null;
  readonly to: string | null;
  /** Base units, decimal text; null when the transaction moves no TNZO. */
  readonly value: string | null;
  readonly status: 'success' | 'reverted' | null;
}

interface Raw {
  hash: string;
  block_height: number;
  direction: string;
  type: string;
  from?: string | null;
  to?: string | null;
  value?: string | number | null;
  status?: 'success' | 'reverted' | null;
}

export async function recentActivity(
  rpc: RpcClient,
  account: string,
  limit = 20,
): Promise<Activity[]> {
  const res = await rpc.call<{ transactions: Raw[] }>('tenzro_getTransactionHistory', {
    address: ledgerSlot(account),
    limit,
  });
  return res.transactions.map((t) => ({
    hash: t.hash,
    height: t.block_height,
    direction: t.direction,
    kind: t.type,
    from: t.from ?? null,
    to: t.to ?? null,
    value: t.value === undefined || t.value === null ? null : String(t.value),
    status: t.status ?? null,
  }));
}
