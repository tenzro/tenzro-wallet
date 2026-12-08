/** Key derivation and signing, off the page's thread. The PRF copy is wiped here. */

import { inlineCompute } from '@tenzro/keys';

const scope = self as unknown as {
  onmessage: (e: MessageEvent) => void;
  postMessage(message: unknown): void;
};

scope.onmessage = async (e: MessageEvent) => {
  const { id, op, args } = e.data;
  const prf: Uint8Array = op === 'sign' ? args[0].prf : args[0];
  try {
    const result =
      op === 'sign'
        ? await inlineCompute.sign(args[0])
        : await inlineCompute.publicKeys(args[0], args[1]);
    scope.postMessage({ id, result });
  } catch (error) {
    scope.postMessage({ id, error: (error as Error).message });
  } finally {
    prf.fill(0);
  }
};
