/**
 * Changes this device approved that cannot reach the network yet, usually
 * because the account holds nothing to pay the fee with. They hold public
 * data and signatures, and apply once.
 */

const KEY = 'wallet.held';

export interface Held {
  readonly id: string;
  readonly account: string;
  /** What it does, in words. */
  readonly what: string;
  readonly kind: 'add-device' | 'recovery-key' | 'remove' | 'other';
  /** The signed change, as a request code. */
  readonly code: string;
  readonly at: number;
}

export function loadHeld(account: string): Held[] {
  try {
    const all = JSON.parse(localStorage.getItem(KEY) ?? '[]') as Held[];
    return all.filter((h) => h.account === account);
  } catch {
    return [];
  }
}

function all(): Held[] {
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? '[]') as Held[];
  } catch {
    return [];
  }
}

function write(list: Held[]) {
  localStorage.setItem(KEY, JSON.stringify(list));
  window.dispatchEvent(new Event('wallet-held'));
}

export function hold(h: Omit<Held, 'id' | 'at'>): Held {
  const full = { ...h, id: crypto.randomUUID(), at: Date.now() };
  write([...all(), full]);
  return full;
}

export const drop = (id: string) => write(all().filter((h) => h.id !== id));
