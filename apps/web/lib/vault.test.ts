import { describe, expect, it } from 'vitest';

import { derive, merge } from './vault';

describe('names kept with the account', () => {
  it('files them under a place and a key that differ and never repeat the secret', async () => {
    const secret = new Uint8Array(32).fill(7);
    const a = await derive(secret);
    expect(a).toEqual(await derive(secret.slice()));
    expect(a.id).toMatch(/^[0-9a-f]{64}$/);
    expect(Buffer.from(a.key, 'base64url').toString('hex')).not.toBe(a.id);
    expect(a.id).not.toBe(Buffer.from(secret).toString('hex'));
  });

  it('loses nothing when two lists meet for the first time', () => {
    const wallet = (account: string, name: string) => ({ account, name, salt: 1 });
    const out = merge(
      { wallets: [wallet('a', 'old'), wallet('b', 'mine')], identities: [], held: [] },
      { wallets: [wallet('a', 'new')], identities: [], held: [] },
    );
    expect(out.wallets.map((w) => w.name)).toEqual(['new', 'mine']);
  });
});
