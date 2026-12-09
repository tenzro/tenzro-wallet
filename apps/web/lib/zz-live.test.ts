import { it } from 'vitest';
import { RpcClient } from 'tenzro-sdk';
import { createPasskey } from './passkey';
import { enrollPasskey } from './account';
import { SoftAuthenticator } from './testing';

it('live registration', async () => {
  const url = process.env.U as string;
  const rpc = new RpcClient(url, undefined, 90_000);
  const api = new SoftAuthenticator();
  const created = await createPasskey({ rpId: 'wallet.tenzro.com', rpName: 'Tenzro', userName: 'align-test', label: 'test' }, api);
  const { enrolled, identityError } = await enrollPasskey(rpc, created, 'align-test throwaway');
  const e = enrolled as unknown as Record<string, unknown>;
  console.log('OUT', url, 'did', e.did, 'onchain', e.identity_on_chain, 'tx', e.identity_tx, 'err', identityError?.slice(0, 300));
  await new Promise((r) => setTimeout(r, 20_000));
  const r = await rpc.call('tenzro_resolveIdentity', { did: e.did }).then((x) => JSON.stringify(x).slice(0, 200), (x) => 'ERR ' + String(x.message).slice(0, 200));
  console.log('OUT resolve', r);
  if (e.identity_tx) console.log('OUT receipt', JSON.stringify(await rpc.call('eth_getTransactionReceipt', [e.identity_tx])).slice(0, 200));
}, 240_000);
