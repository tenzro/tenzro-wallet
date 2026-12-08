/**
 * A passkey authenticator made of page script, so two "devices" can be driven
 * in Chromium, Firefox and WebKit (only Chromium has a virtual authenticator).
 * It answers create and get with the PRF the wallet derives its keys from.
 * Credentials live in the browser context's storage: one context, one device.
 */
import type { BrowserContext } from '@playwright/test';

/** The public network answers only the wallet's own origin, so a preview on localhost has its calls relayed. */
export async function relayNetwork(context: BrowserContext) {
  await context.route(/^https:\/\/[a-z0-9.-]*tenzro\.(com|xyz|network)\//, async (route) => {
    const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': 'GET, POST, OPTIONS' };
    const request = route.request();
    if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
    const response = await route.fetch({ headers: { 'content-type': 'application/json' }, timeout: 120_000 }).catch(() => null);
    if (!response) return route.abort();
    return route.fulfill({ status: response.status(), body: await response.body(), headers: { ...cors, 'content-type': response.headers()['content-type'] ?? 'application/json' } });
  });
}

export async function shimAuthenticator(context: BrowserContext, opts: { needsTap?: boolean } = {}) {
  await relayNetwork(context);
  await context.addInitScript(({ needsTap }) => {
    const enc = new TextEncoder();
    const b64 = (u: Uint8Array) => btoa(String.fromCharCode(...u));
    const unb64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
    const load = (): { id: string; secret: string; rp: string }[] => JSON.parse(localStorage.getItem('shim.creds') ?? '[]');
    let tapped = false;
    addEventListener('pointerdown', () => { tapped = true; }, true);
    const sha = async (u: BufferSource) => new Uint8Array(await crypto.subtle.digest('SHA-256', u));
    const prfOf = async (secret: string, salt: BufferSource) => {
      const k = await crypto.subtle.importKey('raw', unb64(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
      return crypto.subtle.sign('HMAC', k, salt);
    };
    const authData = async (rp: string, id?: Uint8Array) => {
      const head = [...(await sha(enc.encode(rp))), id ? 0x5d : 0x1d, 0, 0, 0, 1];
      if (!id) return new Uint8Array(head);
      const xy = (n: number) => crypto.getRandomValues(new Uint8Array(n));
      const cose = [0xa5, 1, 2, 3, 0x26, 0x20, 1, 0x21, 0x58, 32, ...xy(32), 0x22, 0x58, 32, ...xy(32)];
      return new Uint8Array([...head, ...new Uint8Array(16), 0, id.length, ...id, ...cose]);
    };
    const credential = (id: Uint8Array, response: object, prf: ArrayBuffer | undefined) => ({
      id: b64(id).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''),
      rawId: id.buffer,
      type: 'public-key',
      response,
      getClientExtensionResults: () => (prf ? { prf: { enabled: true, results: { first: prf } } } : { prf: { enabled: true } }),
    });
    const api = {
      async create({ publicKey }: any) {
        if (needsTap && !tapped) throw new DOMException('needs a tap', 'NotAllowedError');
        const id = crypto.getRandomValues(new Uint8Array(32));
        const secret = b64(crypto.getRandomValues(new Uint8Array(32)));
        localStorage.setItem('shim.creds', JSON.stringify([...load(), { id: b64(id), secret, rp: publicKey.rp.id }]));
        const data = await authData(publicKey.rp.id, id);
        const salt = publicKey.extensions?.prf?.eval?.first;
        return credential(id, { getAuthenticatorData: () => data.buffer, attestationObject: new ArrayBuffer(0), clientDataJSON: new ArrayBuffer(0), getTransports: () => ['internal'] }, salt ? await prfOf(secret, salt) : undefined);
      },
      async get({ publicKey }: any) {
        const wanted = (publicKey.allowCredentials ?? []).map((c: any) => b64(new Uint8Array(c.id)));
        const found = load().find((c) => c.rp === publicKey.rpId && (!wanted.length || wanted.includes(c.id)));
        if (!found) throw new DOMException('no passkey here', 'NotAllowedError');
        localStorage.setItem('shim.prompts', String(Number(localStorage.getItem('shim.prompts') ?? 0) + 1));
        const salt = publicKey.extensions?.prf?.eval?.first ?? publicKey.extensions?.prf?.evalByCredential;
        const data = await authData(publicKey.rpId);
        return credential(unb64(found.id), { authenticatorData: data.buffer, signature: new ArrayBuffer(64), clientDataJSON: new ArrayBuffer(0), userHandle: null }, salt ? await prfOf(found.secret, salt) : undefined);
      },
    };
    Object.defineProperty(navigator, 'credentials', { value: api, configurable: true });
    if (!('PublicKeyCredential' in window)) (window as any).PublicKeyCredential = class {};
  }, { needsTap: opts.needsTap ?? false });
}
