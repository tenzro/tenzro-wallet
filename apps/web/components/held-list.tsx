'use client';

import { Button } from '@tenzro/ui';
import { useEffect, useState } from 'react';

import { LIMIT, needs, payerOf } from '@/lib/registration';
import { SPONSOR_URL } from '@/lib/config';
import { type Held, drop, loadHeld } from '@/lib/held';
import { toHex } from '@/lib/bytes';
import { record } from '@/lib/journal';
import { decodeRequest, networkSender, withoutApproval, readKeystore, sendChange } from '@/lib/keystore';
import { approver } from '@/lib/submit';

import { exact, useStanding } from './network-identity';
import { CodeBox, Notice, useAction } from './ui';
import { useWallet } from './wallet-context';

export function useHeld(): Held[] {
  const { wallet } = useWallet();
  const [held, setHeld] = useState<Held[]>([]);
  const account = wallet?.account;
  useEffect(() => {
    const read = () => setHeld(account ? loadHeld(account) : []);
    read();
    window.addEventListener('wallet-held', read);
    return () => window.removeEventListener('wallet-held', read);
  }, [account]);
  return held;
}

/** Approved changes that have not reached the network, with what they wait for. */
export function HeldList({ kinds }: { kinds?: Held['kind'][] }) {
  const held = useHeld().filter((h) => !kinds || kinds.includes(h.kind));
  const { wallet, net, balance, refresh } = useWallet();
  const { pending, error, run } = useAction();
  const [shown, setShown] = useState<string | null>(null);
  const { standing } = useStanding();
  if (!held.length || !wallet || !net) return null;
  const payable = Boolean(SPONSOR_URL) || Boolean(standing && payerOf(standing, wallet.account));
  return (
    <div className="space-y-3 rounded-sm border border-warning/30 bg-warning-soft p-3">
      <p className="text-sm font-medium">Approved, not on the network yet</p>
      {payable || !standing ? null : (
        <p className="text-sm">
          Waiting for the fee: {exact(needs(LIMIT.change, standing.gasPrice))}
          each. See &ldquo;Your identity on the network&rdquo; on this page for what to send and where.
          Your approval is kept here.
        </p>
      )}
      {pending ? <p className="text-sm">Signing and sending: about two minutes. Keep this page open.</p> : null}
      {held.map((h) => (
        <div key={h.id} className="space-y-2 border-t border-border-subtle pt-2">
          <p className="text-sm">{h.what}</p>
          <div className="flex flex-wrap gap-2">
            <Button
              size="sm"
              disabled={!payable || pending}
              onClick={() =>
                run(async () => {
                  const { update } = decodeRequest(h.code);
                  const view = await readKeystore(net.rpc, wallet);
                  if (view.commitment !== update.previous_commitment) {
                    throw new Error('Your wallet changed since you approved this. Discard it and do it again.');
                  }
                  const signer = await approver(net.rpc, wallet);
                  await sendChange(
                    net.rpc,
                    networkSender(net.rpc),
                    wallet,
                    signer,
                    withoutApproval(update, toHex(signer.mlDsaPublicKey())),
                  );
                  record(h.kind === 'recovery-key' ? 'recovery' : 'device', `Sent: ${h.what}.`);
                  drop(h.id);
                  await refresh();
                })
              }
            >
              Send now
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setShown(shown === h.id ? null : h.id)}>
              Someone else sends it
            </Button>
            <Button
              size="sm"
              variant="ghost"
              onClick={() => {
                record('approval', `Discarded: ${h.what}.`);
                drop(h.id);
              }}
            >
              Discard
            </Button>
          </div>
          {shown === h.id ? <CodeBox code={h.code} /> : null}
        </div>
      ))}
      {error ? <Notice tone="danger">{error}</Notice> : null}
    </div>
  );
}
