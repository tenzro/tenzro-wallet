'use client';

import { Button } from '@tenzro/ui';
import { useEffect, useState } from 'react';
import { KeystoreClient, type KeystoreOp, type KeystoreUpdate } from 'tenzro-sdk';

import { signerOf } from '@/lib/account';
import { SPONSOR_URL } from '@/lib/config';
import { payerOf } from '@/lib/registration';
import {
  type ChangeOutcome,
  approvalsNeeded,
  approveUpdate,
  change,
  describe,
  networkSender,
  sendChange,
} from '@/lib/keystore';

import { Effects } from './effects';
import { useStanding } from './network-identity';
import { CodeBox, Mono, Notice, useAction } from './ui';
import { useWallet } from './wallet-context';

/**
 * One keystore change: what it does, what the network says it does when the
 * account pays for it, and the passkey approval. When the account needs a
 * second passkey for it, the result is a request code for the other device.
 */
export function ChangePanel({
  op,
  label,
  onDone,
  extra,
}: {
  op: KeystoreOp;
  label: string;
  onDone?(outcome: ChangeOutcome): void;
  extra?: React.ReactNode;
}) {
  const { wallet, net, view, balance, now, refresh } = useWallet();
  const [update, setUpdate] = useState<KeystoreUpdate | null>(null);
  const [effectsOk, setEffectsOk] = useState(false);
  const [approved, setApproved] = useState<KeystoreUpdate | null>(null);
  const [outcome, setOutcome] = useState<ChangeOutcome | null>(null);
  const { pending, error, run } = useAction();
  const { standing } = useStanding();
  const opKey = JSON.stringify(op);

  // biome-ignore lint/correctness/useExhaustiveDependencies: prepared once per change
  useEffect(() => {
    if (!net || !wallet) return;
    new KeystoreClient(net.rpc)
      .prepare(wallet.account, op, wallet.anchor ?? undefined)
      .then(setUpdate)
      .catch(() => setUpdate(null));
  }, [opKey, net, wallet]);

  if (!wallet || !net || !view || balance === null) return <Notice>Reading the account.</Notice>;
  const from = standing ? payerOf(standing, wallet.account) : null;
  const funded = from !== null;
  const needed = approvalsNeeded(op, view, now);

  if (outcome) {
    return 'sent' in outcome ? (
      <Notice tone="success">
        Sent. <Mono>{outcome.sent}</Mono>
      </Notice>
    ) : (
      <div className="space-y-2">
        <Notice tone="warning">
          This device approved. A second passkey of the account must approve too: open this wallet
          on another of your devices, choose Requests, and paste this code.
        </Notice>
        <CodeBox code={outcome.request} />
      </div>
    );
  }

  return (
    <div className="space-y-3">
      <p className="text-sm">{describe(op)}</p>
      {extra}
      {needed > 1 ? (
        <Notice>Two of your passkeys approve this: this device now, another one next.</Notice>
      ) : null}
      {funded && needed === 1 ? (
        approved ? (
          <Effects
            net={net}
            tx={{ kind: 'KeystoreUpdate', fields: { update: approved } }}
            from={from ?? wallet.account}
            onReady={setEffectsOk}
          />
        ) : update ? (
          <Notice>
            Approve with this passkey first. Two nodes then work out what the change does, and
            nothing is sent until you have seen it and pressed Send.
          </Notice>
        ) : (
          <Notice>Preparing the change.</Notice>
        )
      ) : needed === 1 ? (
        <Notice tone={SPONSOR_URL ? 'info' : 'warning'}>
          {SPONSOR_URL
            ? 'Nothing here can pay the fee yet, so this wallet’s sponsor pays it. It cannot change anything you do not approve.'
            : 'Nothing here can pay the network fee yet. “Your identity on the network” on the Account page says what to send and where.'}
        </Notice>
      ) : null}
      {error ? <Notice tone="danger">{error}</Notice> : null}
      {funded && needed === 1 ? (
        approved ? (
          <Button
            pending={pending}
            disabled={pending || !effectsOk}
            onClick={() =>
              run(async () => {
                const o: ChangeOutcome = {
                  sent: await sendChange(
                    net.rpc,
                    networkSender(net.rpc),
                    wallet,
                    signerOf(wallet),
                    approved,
                    balance,
                  ),
                };
                setOutcome(o);
                onDone?.(o);
                await refresh();
              })
            }
          >
            Send the approved change
          </Button>
        ) : (
          <Button
            pending={pending}
            disabled={pending || !update}
            onClick={() =>
              run(async () => {
                if (!update) return;
                setApproved(await approveUpdate(net.rpc, update, signerOf(wallet)));
              })
            }
          >
            {label}
          </Button>
        )
      ) : (
        <Button
          pending={pending}
          disabled={pending || (needed === 1 && !SPONSOR_URL) || (needed > 1 && !update)}
          onClick={() =>
            run(async () => {
              const o = await change(
                net.rpc,
                networkSender(net.rpc),
                wallet,
                signerOf(wallet),
                op,
                balance,
              );
              setOutcome(o);
              onDone?.(o);
              await refresh();
            })
          }
        >
          {label}
        </Button>
      )}
    </div>
  );
}
