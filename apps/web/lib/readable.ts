/** Every failure in plain words, with what to do next. Never a browser's own message. */

const SLOW =
  'The Tenzro network took too long to answer. Check your connection, then press the button again.';
const UNREACHABLE =
  'The Tenzro network could not be reached. Check your connection, then press the button again.';

export function readable(e: unknown): string {
  const name = (e as { name?: string } | null)?.name ?? '';
  const message =
    e instanceof Error ? e.message : String((e as { message?: string })?.message ?? e);
  if (name === 'NotAllowedError') {
    return 'The passkey prompt was closed or timed out. Press the button to try again.';
  }
  if (
    name === 'AbortError' ||
    name === 'TimeoutError' ||
    /\baborted\b|timed out after/i.test(message)
  ) {
    return SLOW;
  }
  if (name === 'InvalidStateError') {
    return 'This device already holds a passkey for this account. Use "Sign in with a passkey".';
  }
  if (name === 'SecurityError' || name === 'NotSupportedError') {
    return 'This browser cannot use a passkey here. Open the wallet in an up-to-date Chrome, Safari, Edge or Firefox.';
  }
  if (
    (name === 'TypeError' && /fetch|load failed|networkerror/i.test(message)) ||
    /: HTTP \d{3}|^RPC HTTP error/.test(message)
  ) {
    return UNREACHABLE;
  }
  if (name === 'RpcCallError' || /^RPC error/i.test(message)) {
    return `The Tenzro network refused this step. Try again in a few minutes. (Network's answer: ${message})`;
  }
  // The wallet's own messages are plain Errors; anything else is a browser's or a fault.
  if (name === 'Error' || name === 'PrfUnsupported' || name === 'RelayError') return message;
  return 'This step did not finish. Reload the page and try again.';
}
