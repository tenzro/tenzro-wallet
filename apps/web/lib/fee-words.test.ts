import { describe, expect, it } from 'vitest';
import { WORDS, langOf, sponsorMessage } from './fee-words';

describe('fee words', () => {
  it('picks Finnish only for Finnish', () => {
    expect(langOf('fi-FI')).toBe('fi');
    expect(langOf('en-GB')).toBe('en');
    expect(langOf(undefined)).toBe('en');
  });
  it('both languages say the same things', () => {
    expect(Object.keys(WORDS.fi).sort()).toEqual(Object.keys(WORDS.en).sort());
  });
  it('names the limit and the empty sponsor plainly', () => {
    expect(sponsorMessage(429)).toMatch(/most it allows/);
    expect(sponsorMessage(503)).toMatch(/no funds left/);
    expect(sponsorMessage(500, 'fi')).toMatch(/Sponsori/);
  });
});
