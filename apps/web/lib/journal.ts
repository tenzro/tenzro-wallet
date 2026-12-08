/**
 * What the person did on this device that the network does not record:
 * approvals given and refused, drafts, device requests. The ledger shows
 * these beside the network's records and says which is which.
 */

const KEY = 'wallet.journal';

export interface Entry {
  readonly at: number;
  readonly kind: 'device' | 'recovery' | 'identity' | 'agent' | 'machine' | 'wallet' | 'approval';
  readonly what: string;
  /** The identity it touched; absent for the person's own. */
  readonly identity?: string;
}

export function journal(): Entry[] {
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? '[]') as Entry[];
  } catch {
    return [];
  }
}

export function record(kind: Entry['kind'], what: string, identity?: string): void {
  try {
    localStorage.setItem(
      KEY,
      JSON.stringify([...journal(), { at: Date.now(), kind, what, identity }].slice(-500)),
    );
  } catch {
    // A full store loses history, never an action.
  }
}
