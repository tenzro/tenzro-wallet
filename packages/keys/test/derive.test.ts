import { readFileSync } from 'node:fs';
import { ml_dsa65 } from '@noble/post-quantum/ml-dsa.js';
import { slh_dsa_shake_192s } from '@noble/post-quantum/slh-dsa.js';
import { describe, expect, it } from 'vitest';
import {
  ACCOUNT_KEY_LABEL,
  LABEL_MLDSA65,
  LABEL_SLH_DSA,
  PrfAccountSigner,
  PrfUnsupported,
  accountLabel,
  deriveAccountKeys,
  evaluatePrf,
  prfSalt,
  toHex,
} from '../src';

const vector = JSON.parse(readFileSync(new URL('../vector.json', import.meta.url), 'utf8'));
const fromHex = (h: string) => Uint8Array.from(h.match(/../g) ?? [], (x) => Number.parseInt(x, 16));
const enc = new TextEncoder();
const cat = (...p: Uint8Array[]) => Uint8Array.from(p.flatMap((x) => [...x]));

/** The SDK's message representative, rebuilt here from the fixture rules (SHA-512 pre-hash). */
async function representative(context: Uint8Array, message: Uint8Array): Promise<Uint8Array> {
  const ph = new Uint8Array(await crypto.subtle.digest('SHA-512', message as BufferSource));
  return cat(
    enc.encode('TenzroSignature2026'),
    LABEL_MLDSA65,
    new Uint8Array([context.length]),
    context,
    ph,
  );
}

describe('derivation (shared vector with the Tenzro node)', () => {
  it('derives the node vector keys from the same PRF output', () => {
    const keys = deriveAccountKeys(fromHex(vector.prf_hex), vector.label);
    expect(toHex(keys.mlDsaPublicKey)).toBe(vector.ml_dsa_public_key_hex);
    expect(toHex(keys.slhDsaPublicKey)).toBe(vector.slh_dsa_public_key_hex);
    expect(vector.label).toBe(ACCOUNT_KEY_LABEL);
  });

  it('verifies the node vector signature legs over the account-owner representative', async () => {
    const m = await representative(
      enc.encode('tenzro/rpc/account-owner'),
      fromHex(vector.challenge_hex),
    );
    expect(
      ml_dsa65.verify(fromHex(vector.signature.ml_dsa), m, fromHex(vector.ml_dsa_public_key_hex), {
        context: LABEL_MLDSA65,
      }),
    ).toBe(true);
    expect(
      slh_dsa_shake_192s.verify(
        fromHex(vector.signature.slh_dsa),
        m,
        fromHex(vector.slh_dsa_public_key_hex),
        { context: LABEL_SLH_DSA },
      ),
    ).toBe(true);
  });

  it('is deterministic: the same PRF output gives the same keys', () => {
    const a = deriveAccountKeys(new Uint8Array(32).fill(1));
    const b = deriveAccountKeys(new Uint8Array(32).fill(1));
    expect(toHex(a.mlDsaPublicKey)).toBe(toHex(b.mlDsaPublicKey));
    expect(toHex(a.slhDsaPublicKey)).toBe(toHex(b.slhDsaPublicKey));
  });

  it('separates accounts by label and passkeys by PRF output', () => {
    const prf = new Uint8Array(32).fill(1);
    const a0 = deriveAccountKeys(prf, accountLabel(0));
    const a1 = deriveAccountKeys(prf, accountLabel(1));
    const other = deriveAccountKeys(new Uint8Array(32).fill(2));
    expect(toHex(a0.mlDsaPublicKey)).not.toBe(toHex(a1.mlDsaPublicKey));
    expect(toHex(a0.slhDsaPublicKey)).not.toBe(toHex(a1.slhDsaPublicKey));
    expect(toHex(a0.mlDsaPublicKey)).not.toBe(toHex(other.mlDsaPublicKey));
    expect(accountLabel(0)).toBe('tenzro/account/owner');
    expect(accountLabel(3)).toBe('tenzro/account/owner/3');
    expect(toHex(prfSalt(accountLabel(0)))).not.toBe(toHex(prfSalt(accountLabel(1))));
    expect(prfSalt()).toHaveLength(32);
  });

  it('rejects a PRF output that is not 32 bytes and bad indexes', () => {
    expect(() => deriveAccountKeys(new Uint8Array(31))).toThrow();
    expect(() => accountLabel(-1)).toThrow();
  });
});

describe('signing vectors from the SDK fixtures', () => {
  const lines = readFileSync(new URL('./signing-fixtures.txt', import.meta.url), 'utf8').split(
    /\r?\n/,
  );
  it('message representatives match the fixtures byte for byte', async () => {
    const reps = lines.filter((l) => l.startsWith('representative|'));
    expect(reps.length).toBeGreaterThan(2);
    for (const r of reps) {
      const [, ctx, msg, rep] = r.split('|');
      const context = ctx === undefined ? new Uint8Array() : enc.encode(ctx);
      expect(toHex(await representative(context, fromHex(msg as string)))).toBe(rep);
    }
  });

  it('a signature made over a fixture representative verifies under the SDK context rules', async () => {
    const keys = deriveAccountKeys(new Uint8Array(32).fill(3));
    const [, , msg] = (
      lines.find((l) => l.startsWith('representative|tenzro/tx|0001')) ?? ''
    ).split('|');
    const m = await representative(enc.encode('tenzro/tx'), fromHex(msg ?? '00'));
    const sig = ml_dsa65.sign(m, keys.mlDsaSecretKey, { context: LABEL_MLDSA65 });
    expect(ml_dsa65.verify(sig, m, keys.mlDsaPublicKey, { context: LABEL_MLDSA65 })).toBe(true);
    expect(ml_dsa65.verify(sig, m, keys.mlDsaPublicKey, { context: enc.encode('other') })).toBe(
      false,
    );
  });

  it('account slot fixtures match SHA-256("tenzro/account" || 0x03 || vk)[..20] + 12 zero bytes', async () => {
    const accounts = lines.filter((l) => l.startsWith('account|'));
    expect(accounts.length).toBeGreaterThan(0);
    for (const a of accounts) {
      const [, pk, slot] = a.split('|');
      const pre = cat(enc.encode('tenzro/account'), new Uint8Array([3]), fromHex(pk as string));
      const d = new Uint8Array(await crypto.subtle.digest('SHA-256', pre as BufferSource));
      expect(toHex(d.slice(0, 20)) + '00'.repeat(12)).toBe(slot);
    }
  });
});

describe('PrfAccountSigner', () => {
  const prf = () => new Uint8Array(32).fill(9);
  const keys = deriveAccountKeys(prf());
  const mPrime = enc.encode('a message representative');

  it('signs with ML-DSA only when the chain holds no SLH-DSA key', async () => {
    const s = new PrfAccountSigner(keys.mlDsaPublicKey, async () => prf());
    const legs = await s.signAccount(mPrime);
    expect(legs.slhDsa).toBeUndefined();
    expect(legs.mlDsa).toHaveLength(3309);
    expect(
      ml_dsa65.verify(legs.mlDsa, mPrime, keys.mlDsaPublicKey, { context: LABEL_MLDSA65 }),
    ).toBe(true);
  });

  it('attaches the SLH-DSA leg when enrolled', async () => {
    const s = new PrfAccountSigner(keys.mlDsaPublicKey, async () => prf(), {
      slhDsa: true,
      slhDsaKey: keys.slhDsaPublicKey,
    });
    const legs = await s.signAccount(mPrime);
    expect(legs.slhDsa).toHaveLength(16224);
    expect(
      slh_dsa_shake_192s.verify(legs.slhDsa as Uint8Array, mPrime, keys.slhDsaPublicKey, {
        context: LABEL_SLH_DSA,
      }),
    ).toBe(true);
  });

  it('refuses a passkey that derives a different key, and zero-fills the PRF output', async () => {
    const out = new Uint8Array(32).fill(5);
    const s = new PrfAccountSigner(keys.mlDsaPublicKey, async () => out);
    await expect(s.signAccount(mPrime)).rejects.toThrow(/different key/);
    expect(out.every((b) => b === 0)).toBe(true);
  });
});

describe('evaluatePrf with a passkey that cannot answer', () => {
  it('raises PrfUnsupported with the actionable text', async () => {
    const api = {
      create: async () => null,
      get: async () =>
        ({
          rawId: new ArrayBuffer(4),
          getClientExtensionResults: () => ({}),
        }) as unknown as Credential,
    };
    await expect(evaluatePrf(api, { rpId: 'tenzro.xyz' })).rejects.toBeInstanceOf(PrfUnsupported);
  });
});
