import { describe, expect, it } from 'vitest';

import { recentActivity } from './history';
import { scriptedRpc } from './testing';

describe('activity', () => {
  it('reads the indexed history of the ledger slot, newest first as the node lists it', async () => {
    const { rpc, calls } = scriptedRpc({
      tenzro_getTransactionHistory: () => ({
        transactions: [
          {
            hash: '0xaa',
            block_height: 9,
            direction: 'out',
            type: 'Transfer',
            from: '0x01',
            to: '0x02',
            value: '5',
            status: 'success',
          },
          { hash: '0xbb', block_height: 8, direction: 'in', type: 'Transfer', value: 7 },
        ],
      }),
    });
    const items = await recentActivity(rpc, `0x${'ab'.repeat(20)}`);
    expect(calls[0]!.params).toEqual({
      address: `0x${'ab'.repeat(20)}${'00'.repeat(12)}`,
      limit: 20,
    });
    expect(items.map((i) => [i.hash, i.direction, i.value, i.status])).toEqual([
      ['0xaa', 'out', '5', 'success'],
      ['0xbb', 'in', '7', null],
    ]);
  });
});
