import { describe, expect, it } from 'vitest';

import {
  NO_AGENT_NODE,
  actionDigest,
  approveAgent,
  custodyDigest,
  readApproval,
  revocationTarget,
} from './agent-approval';
import { fromHex, toHex } from './bytes';
import { scriptedRpc } from './testing';

// Expected values are the 0.2.4 network's own encodings of the same inputs.
const action = {
  agent_did: 'did:tenzro:agent:a:b',
  machine_did: 'did:tenzro:machine:m',
  operation: 'transfer',
  counterparty: '0xab',
  amount: '500000000000000000',
  chain: 'tenzro',
  model: 'm1',
  nonce: 3,
};
const account = fromHex('896f1344bd840e89231102ed230e099800888607');
const nonce = fromHex('000102030405060708090a0b0c0d0e0f');

describe('agent approvals', () => {
  it('computes the digest of a held action as the network does', async () => {
    expect(toHex(await actionDigest(action))).toBe(
      'a6dfe56ca8db21dafc604fb20a20104ac66ce01cb75df4566d56a38d9a27877a',
    );
  });

  it('computes custody digests as the network does', async () => {
    const target = fromHex(`aa${'00'.repeat(31)}`);
    expect(toHex(await custodyDigest(1337, account, 'agent_step_up', target, nonce))).toBe(
      'a1b8447aaf6e590b138e52995212458ae30cf5880ebdfede0407cee192c439dc',
    );
    const revoke = await revocationTarget('did:tenzro:agent:a:b');
    expect(toHex(await custodyDigest(1337, account, 'revoke_identity', revoke, nonce))).toBe(
      'c662eafa602a86b7675bff2c135ef0cdfeb9cceaebde53a7fc1a20a5720c7742',
    );
  });

  it('will not sign details it cannot show', async () => {
    await expect(actionDigest({ ...action, calls: [{}] })).rejects.toThrow(/cannot show/);
  });

  it('refuses plainly while no node runs agents', async () => {
    const { rpc } = scriptedRpc({ tenzro_listProviders: () => ({ providers: [] }) });
    const wallet = { account: '0x00', did: 'd', passkey: { publicKey: '00' } } as never;
    const request = readApproval({
      kind: 'step_up',
      stepUp: { account: toHex(account), nonce: toHex(nonce), challenge_hex: '00'.repeat(32) },
      action,
    });
    await expect(approveAgent(rpc, wallet, request, {} as never)).rejects.toThrow(
      NO_AGENT_NODE,
    );
  });

  it('refuses a challenge that is not for what is shown, and signs nothing', async () => {
    const { rpc } = scriptedRpc({
      tenzro_listProviders: () => ({ providers: [{ capabilities: ['agent_serving'], machine_did: 'm', operator_did: 'o' }] }),
      eth_chainId: () => '0x539',
    });
    let signed = false;
    const signer = { signAccount: async () => ((signed = true), {}) } as never;
    const request = readApproval({
      kind: 'step_up',
      stepUp: { account: toHex(account), nonce: toHex(nonce), challenge_hex: '11'.repeat(32) },
      action,
    });
    const wallet = { account: '0x00', did: 'd', passkey: { publicKey: '00' } } as never;
    await expect(
      approveAgent(rpc, wallet, request, signer),
    ).rejects.toThrow(/not what it asks/);
    expect(signed).toBe(false);
  });
});
