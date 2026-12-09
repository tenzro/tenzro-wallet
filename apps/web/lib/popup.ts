/**
 * Sites use the wallet through a popup at `/approve`. The site opens it,
 * waits for `ready`, and posts one request at a time; the wallet answers to
 * that site's exact origin only. Every request is shown to the person, with
 * the site's origin, before a passkey signs anything.
 *
 * Request:  { protocol, type: 'request', id, method, params? }
 * Response: { protocol, type: 'response', id, result? | error? }
 */

import type { TypedTransaction } from 'tenzro-sdk';

export const POPUP_PROTOCOL = 'tenzro-wallet/popup/v1';

export type PopupMethod =
  | 'tenzro_connect'
  | 'tenzro_addWallet'
  | 'tenzro_sendTransaction'
  | 'tenzro_approveAgent'
  | 'tenzro_disconnect';

export interface PopupRequest {
  readonly id: string;
  readonly method: PopupMethod;
  readonly params?: unknown;
}

export interface PopupError {
  readonly code: number;
  readonly message: string;
}

export const USER_REJECTED: PopupError = { code: 4001, message: 'The person declined.' };
export const UNSUPPORTED: PopupError = { code: 4200, message: 'The wallet does not offer this.' };

/** Devices are linked in the wallet itself, never at a site's request. */
export const LINK_DEVICE_HERE: PopupError = {
  code: 4200,
  message: 'Devices are added in the wallet itself: open this wallet and choose Devices.',
};

const METHODS: readonly string[] = [
  'tenzro_connect',
  'tenzro_addWallet',
  'tenzro_sendTransaction',
  'tenzro_approveAgent',
  'tenzro_disconnect',
];

/** A request from the opener, or the error to answer it with, or null to ignore the message. */
export function readRequest(
  data: unknown,
): { request: PopupRequest } | { id: string; error: PopupError } | null {
  const m = data as { protocol?: unknown; type?: unknown; id?: unknown; method?: unknown };
  if (!m || m.protocol !== POPUP_PROTOCOL || m.type !== 'request' || typeof m.id !== 'string') {
    return null;
  }
  if (typeof m.method !== 'string' || !METHODS.includes(m.method)) {
    return { id: m.id, error: m.method === 'tenzro_linkDevice' ? LINK_DEVICE_HERE : UNSUPPORTED };
  }
  return {
    request: {
      id: m.id,
      method: m.method as PopupMethod,
      params: (data as { params?: unknown }).params,
    },
  };
}

/** The one-time code a site asks the wallet to prove ownership over, if any. */
export function readChallenge(params: unknown): string | null {
  const c = (params as { challenge?: unknown } | null | undefined)?.challenge;
  if (c === undefined) return null;
  if (typeof c !== 'string' || !/^[0-9a-f]{32,128}$/.test(c)) {
    throw new Error('The site sent a code the wallet cannot read.');
  }
  return c;
}

/** The further wallet a site asks for: its number under this identity. */
export function readSalt(params: unknown): number {
  const salt = (params as { salt?: unknown } | null | undefined)?.salt;
  if (typeof salt !== 'number' || !Number.isInteger(salt) || salt < 1 || salt > 1000) {
    throw new Error('The site did not say which wallet to add.');
  }
  return salt;
}

/** What a proof signs. It names the asking site, so it is useless anywhere else. */
export function proofMessage(origin: string, challenge: string): Uint8Array {
  return new TextEncoder().encode(`tenzro-wallet ownership proof\n${origin}\n${challenge}`);
}

/** The transaction a site asks the wallet to send, checked for shape. */
export function readTransaction(params: unknown): TypedTransaction {
  const tx = params as Partial<TypedTransaction> | null;
  if (!tx || typeof tx.kind !== 'string' || (tx.fields !== null && typeof tx.fields !== 'object')) {
    throw new Error('The site sent a transaction the wallet cannot read.');
  }
  if (tx.from !== undefined) throw new Error('A site cannot choose the sending account.');
  return {
    kind: tx.kind,
    fields: tx.fields ?? null,
    ...(tx.to ? { to: tx.to } : {}),
    ...(tx.gasLimit ? { gasLimit: tx.gasLimit } : {}),
  } as TypedTransaction;
}

export function response(id: string, body: { result: unknown } | { error: PopupError }) {
  return { protocol: POPUP_PROTOCOL, type: 'response' as const, id, ...body };
}
