import { readFileSync, writeFileSync } from 'node:fs';
import { KeystoreClient, RpcClient, TypedTxClient } from 'tenzro-sdk';
import { createAccount, enrollPasskey, type Wallet } from './lib/account';
import { approveUpdate, change, decodeRequest, linkRequest, networkSender, sendChange, setRecoveryOp } from './lib/keystore';
import { createPasskey, keystoreCredential, PasskeySigner, signerOfCreated } from './lib/passkey';
import { newRecoveryKey, recoverySigner } from './lib/keyfile';
import { LIMIT, confirmed, feeAddress, hashOf, needs, register, registration, returnLeftover, standing, fitted } from './lib/registration';
import { SoftAuthenticator } from './lib/testing';
import { transfer } from './lib/send';
import { fromHex, ledgerSlot, toHex } from './lib/bytes';

const hexed = (_: string, v: unknown) => (v instanceof Uint8Array ? { $b: toHex(v) } : v);
const unhexed = (_: string, v: any) => (v && v.$b !== undefined ? fromHex(v.$b) : v);
const rpId = 'localhost';
const mode = process.argv[2];
const seedFile = process.argv[3]!;
const opts = (n: string) => ({ rpId, rpName: 'Devnet', name: n, userName: n, label: n });
const log = (...a: unknown[]) => console.log(...a);
const tnzo = (v: bigint) => (Number(v) / 1e18).toFixed(6);

async function main() {
  if (mode === 'prepare') {
    const created = await createPasskey(opts('faucet'), new SoftAuthenticator());
    writeFileSync(seedFile, JSON.stringify(created, hexed), { mode: 0o600 });
    console.log((await feeAddress({ passkey: created })).slice(2) + '0'.repeat(24));
    return;
  }

  const rpc = new RpcClient('http://127.0.0.1:18545', undefined, 60_000);
  const sender = networkSender(rpc, '');
  const step = async (name: string, f: () => Promise<unknown>) => {
    try {
      const r = await f();
      log('OK  ', name, typeof r === 'string' ? r.slice(0, 90) : '');
    } catch (e) {
      log('FAIL', name, String((e as Error).message).slice(0, 300));
    }
  };
  const landed = async (tx: string) => {
    await confirmed(rpc, tx);
    return tx;
  };

  const created = JSON.parse(readFileSync(seedFile, 'utf8'), unhexed);
  const prf = created.prf.slice();
  const made = await enrollPasskey(rpc, created, 'faucet');
  const faucet: Wallet = {
    account: made.enrolled.smart_account_address,
    did: made.enrolled.did,
    passkey: made.passkey,
    anchor: made.enrolled.anchor,
  };
  log('node own registration:', made.identityError?.slice(0, 120) ?? 'accepted');
  const fSigner = signerOfCreated({ ...made.passkey, prf } as never);
  const fK = await feeAddress(faucet);
  const pay = async (to: string, amount: bigint) =>
    confirmed(rpc, hashOf(await new TypedTxClient(rpc).send(await fitted(rpc, fSigner), { ...transfer(to, amount), from: ledgerSlot(fK) })));
  await step('faucet registers', async () => (await register(rpc, faucet, fSigner, made.passkey.slhDsaPublicKey!, 'faucet')).join(' '));

  async function person(name: string) {
    const api = new SoftAuthenticator();
    const w = await createAccount(rpc, null, { ...opts(name), deviceLabel: name, api });
    return { w, signer: () => new PasskeySigner(w.passkey, api, true), quick: () => new PasskeySigner(w.passkey, api, false) };
  }
  async function phoneAsk(w: Wallet) {
    const phone = await createPasskey(opts('phone'), new SoftAuthenticator());
    const { prf: _p, registrationAuthenticatorData: _a, ...pk } = phone;
    const code = await linkRequest(rpc, { account: w.account, anchor: w.anchor }, keystoreCredential(pk), signerOfCreated(phone, false));
    return decodeRequest(code).update;
  }
  const passkeys = async (w: Wallet) => (await new KeystoreClient(rpc).getKeystore(w.account, w.anchor ?? undefined)).keystore?.credentials.length;

  const v = await person('victim');
  const f = { did: faucet.did, name: 'other', publicKey: faucet.passkey.publicKey, slhDsaKey: faucet.passkey.slhDsaPublicKey!, address: v.w.account };
  const txs = new TypedTxClient(rpc);
  await step('another identity binds the victim account', async () =>
    landed(hashOf(await txs.send(await fitted(rpc, fSigner), { ...(await registration(f, fSigner)), from: ledgerSlot(fK), gasLimit: 100_000 }))));
  await pay((await standing(rpc, v.w)).feeAddress, needs(LIMIT.register * 2, (await standing(rpc, v.w)).gasPrice));
  await step('victim registers its own account', async () => (await register(rpc, v.w, v.signer(), v.w.passkey.slhDsaPublicKey!, 'v')).join(' '));
}

main().then(
  () => process.exit(0),
  (e) => {
    console.log('ERROR', String(e?.message ?? e).slice(0, 600));
    process.exit(1);
  },
);
