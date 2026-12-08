#!/usr/bin/env node
// Joins this machine to a wallet:  node join-machine.mjs CODE [wallet-url]
// It makes a key that stays on this machine (tenzro-machine.key), shows a
// number, and waits for the owner to approve in the wallet. Needs Node 20+.
import { createHash, generateKeyPairSync, randomBytes, webcrypto } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { hostname } from 'node:os';

const subtle = webcrypto.subtle;
const code = String(process.argv[2] ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');
const base = (process.argv[3] ?? 'https://wallet.tenzro.com').replace(/\/$/, '');
if (code.length !== 10) {
  console.error('Usage: node join-machine.mjs CODE   (the code your wallet shows)');
  process.exit(2);
}
const enc = new TextEncoder();
const material = await subtle.importKey('raw', enc.encode(code), 'PBKDF2', false, ['deriveBits']);
const bits = new Uint8Array(await subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: enc.encode('tenzro/wallet/link'), iterations: 200000 }, material, 384));
const id = Buffer.from(bits.slice(0, 16)).toString('hex');
const key = await subtle.importKey('raw', bits.slice(16, 48), 'AES-GCM', false, ['encrypt', 'decrypt']);
const call = async (path, body) => {
  const res = await fetch(`${base}/api/${path}`, body ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : {});
  const j = await res.json();
  if (!res.ok) throw new Error(j.message ?? 'refused');
  return j;
};
try {
  await call(`link/${id}?v=0`);
  const KEY = 'tenzro-machine.key';
  if (!existsSync(KEY)) {
    const { privateKey } = generateKeyPairSync('ed25519');
    writeFileSync(KEY, privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600 });
  }
  const { createPrivateKey, createPublicKey } = await import('node:crypto');
  const publicKey = createPublicKey(createPrivateKey(readFileSync(KEY))).export({ type: 'spki', format: 'der' }).toString('hex');
  const iv = randomBytes(12);
  const box = await subtle.encrypt({ name: 'AES-GCM', iv }, key, enc.encode(JSON.stringify({ machine: hostname(), publicKey })));
  const token = randomBytes(24).toString('hex');
  await call(`link/${id}/ask`, { token, box: Buffer.concat([iv, Buffer.from(box)]).toString('base64url') });
  const n = String(Number.parseInt(createHash('sha256').update(`${publicKey}|${code}`).digest('hex').slice(0, 12), 16) % 1000000).padStart(6, '0');
  console.log(`Approve in your wallet. It should show this number: ${n.slice(0, 3)} ${n.slice(3)}`);
  for (let v = 2; ; ) {
    const view = await call(`link/${id}?v=${v}`);
    v = view.v;
    if (view.state === 'asked') continue;
    if (view.state === 'approved') {
      console.log('Linked to your wallet. The key stays in tenzro-machine.key on this machine.');
      break;
    }
    console.log(`Not linked: ${view.state}.`);
    process.exit(1);
  }
} catch (e) {
  console.error(e.message);
  process.exit(1);
}
