import { describe, expect, it } from 'vitest';

import { readable } from './readable';

describe('readable', () => {
  it('never shows the browser abort message', () => {
    const e = new DOMException('signal is aborted without reason', 'AbortError');
    expect(readable(e)).toMatch(/took too long/);
  });
  it('explains a closed prompt, an unreachable node and an unknown fault', () => {
    expect(readable(new DOMException('x', 'NotAllowedError'))).toMatch(/prompt was closed/);
    expect(readable(new TypeError('Failed to fetch'))).toMatch(/could not be reached/);
    expect(readable(new DOMException('weird', 'UnknownError'))).not.toMatch(/weird/);
  });
  it('keeps the wallet’s own words', () => {
    expect(readable(new Error('The account no longer links this passkey.'))).toBe(
      'The account no longer links this passkey.',
    );
  });
});
