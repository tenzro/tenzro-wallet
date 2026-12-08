import { describe, expect, it } from 'vitest';

import { matchDigits, newCode, open, pairKeys, readCode, seal } from './pairing';

describe('adding a device by code', () => {
  it('reads codes as people type them and refuses others in words', () => {
    const code = newCode();
    expect(readCode(code.toLowerCase().replace(/-/g, ' '))).toBe(code);
    expect(() => readCode('abc')).toThrow(/twelve/);
  });
  it('seals so that only the same code opens, for the same purpose', async () => {
    const [a, b] = [await pairKeys('0000-0000-0001'), await pairKeys('0000-0000-0002')];
    expect(a.id).not.toBe(b.id);
    const msg = await seal(a, 'invite', { account: '0x1' });
    expect(await open(a, 'invite', msg)).toEqual({ account: '0x1' });
    await expect(open(b, 'invite', msg)).rejects.toThrow(/does not match/);
    await expect(open(a, 'join', msg)).rejects.toThrow(/does not match/);
  });
  it('shows the same digits for the same code and passkey, other digits for a stranger', async () => {
    const mine = await matchDigits('0000-0000-0001', 'aabb');
    expect(mine).toMatch(/^\d{3} \d{3}$/);
    expect(await matchDigits('000000000001', '0xAABB')).toBe(mine);
    expect(await matchDigits('0000-0000-0001', 'ccdd')).not.toBe(mine);
  });
});
