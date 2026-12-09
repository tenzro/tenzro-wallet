'use client';

import { Button } from '@tenzro/ui';
import { useEffect, useState } from 'react';

import { SPONSOR_URL } from '@/lib/config';
import { type Held, drop, loadHeld } from '@/lib/held';
import { record } from '@/lib/journal';
import { decodeRequest, networkSender, readKeystore, sendChange } from '@/lib/keystore';
import { approver } from '@/lib/submit';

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
  if (!held.length || !wallet || !net) return null;
  const payable = (balance ?? 0n) > 0n || Boolean(SPONSOR_URL);
  return (
    <div className="space-y-3 rounded-sm border border-warning/30 bg-warning-soft p-3">
      <p className="text-sm font-medium">Approved, not on the network yet</p>
      {payable ? null : (
        <p className="text-sm">
          The network fee needs a little TNZO in this wallet. Receive some on Account, then send.
          Your approval is kept here. The network may also ask for your identity to be written to
          it first, which waits on a network fix.
        </p>
      )}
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
                  await sendChange(net.rpc, networkSender(net.rpc), wallet, await approver(net.rpc, wallet), update, balance ?? 0n);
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
