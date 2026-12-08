import { describe, expect, it } from 'vitest';

import { HOLD_LAPSES_MS, type HeldAction, type Policy, answer, decide, heldState, narrowed, networkScope } from './autonomy';
import { openKeyFile, parseKeyFile, sealKeyFile, strength } from './keyfile';
import { toCsv } from './ledger';

const policy = (level: Policy['level'], over: Partial<Policy> = {}): Policy => ({
  level,
  scope: { uses: 'pay', perAction: 5, perDay: 10, payees: ['0xaa'] },
  expiresAt: 10_000,
  keepGuard: true,
  ...over,
});
const ctx = { spentToday: 0, walletBalance: 100, status: 'active' as const, now: 1 };
const pay = { kind: 'pay' as const, amount: 2, payee: '0xaa' };

describe('autonomy levels', () => {
  it('ask holds every action', () => {
    expect(decide(policy('ask'), pay, ctx).verdict).toBe('ask');
    expect(decide(policy('ask'), { kind: 'model', amount: 0 }, ctx).verdict).toBe('ask');
    expect(networkScope(policy('ask')).step_up_above).toBe('0');
  });
  it('limits allows inside and steps up outside', () => {
    expect(decide(policy('limits'), pay, ctx).verdict).toBe('allow');
    expect(decide(policy('limits'), { ...pay, amount: 6 }, ctx).verdict).toBe('ask');
    expect(decide(policy('limits'), { ...pay, payee: '0xbb' }, ctx).verdict).toBe('ask');
    expect(decide(policy('limits'), pay, { ...ctx, spentToday: 9 }).verdict).toBe('ask');
    expect(networkScope(policy('limits')).max_daily_spend).toBe('10000000');
  });
  it('on its own still keeps guarded actions, and pause wins over any level', () => {
    expect(decide(policy('own'), { ...pay, amount: 90 }, ctx).verdict).toBe('allow');
    expect(decide(policy('own'), { kind: 'raise-limits', amount: 0 }, ctx).verdict).toBe('ask');
    expect(decide(policy('own'), { ...pay, amount: 101 }, ctx).verdict).toBe('refuse');
    expect(decide(policy('own'), pay, { ...ctx, status: 'paused' }).verdict).toBe('refuse');
    expect(decide(policy('own'), pay, { ...ctx, now: 10_000 }).verdict).toBe('refuse');
  });
  it('a held action is approved, refused or lapses', () => {
    const h: HeldAction = { id: '1', identity: 'a', action: pay, why: '', at: 0, state: 'waiting' };
    expect(answer(h, true, 1).state).toBe('approved');
    expect(answer(h, false, 1).state).toBe('refused');
    expect(heldState(h, HOLD_LAPSES_MS)).toBe('lapsed');
    expect(() => answer(h, true, HOLD_LAPSES_MS)).toThrow('lapsed');
    expect(() => answer(answer(h, false, 1), true, 2)).toThrow('Already refused');
  });
  it('a child is never wider or longer than its parent', () => {
    const c = narrowed(policy('ask'), policy('own', { expiresAt: 99_999, keepGuard: false }));
    expect(c.level).toBe('ask');
    expect(c.expiresAt).toBe(10_000);
    expect(c.keepGuard).toBe(true);
  });
});

describe('key files', () => {
  const cheap = { m: 19_456, t: 2, p: 1 };
  const facts = { kind: 'recovery' as const, account: '0x1', did: 'did:x', anchor: null, publicKey: 'ab' };
  it('round trips, refuses a wrong passphrase and a changed file', async () => {
    const secret = new Uint8Array(32).fill(7);
    const file = parseKeyFile(JSON.stringify(await sealKeyFile(facts, secret, 'correct horse battery', cheap)));
    expect(await openKeyFile(file, 'correct horse battery')).toEqual(secret);
    await expect(openKeyFile(file, 'wrong horse battery')).rejects.toThrow('Wrong passphrase');
    await expect(openKeyFile({ ...file, account: '0x2' }, 'correct horse battery')).rejects.toThrow();
    await expect(openKeyFile({ ...file, kdf: { ...file.kdf, m: 8 } }, 'x')).rejects.toThrow('damaged');
    expect(JSON.stringify(file)).not.toContain('correct');
  }, 60_000);
  it('rates passphrases', () => {
    expect(strength('short').ok).toBe(false);
    expect(strength('aaaaaaaaaaaaaaa').ok).toBe(false);
    expect(strength('river candle orbit maple stone').words).toBe('Strong.');
  });
});

it('CSV cells cannot start a formula', () => {
  const row = { at: 0, kind: 'device' as const, what: '=HYPERLINK(1)', who: '', wallet: '', identity: '', amount: '-5', fee: '0', record: '', source: 'network' as const, pending: false };
  expect(toCsv([row])).toContain(`"'=HYPERLINK(1)"`);
  expect(toCsv([row])).toContain('"-5"');
});
