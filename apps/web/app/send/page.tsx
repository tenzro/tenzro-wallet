'use client';

import { Button, Input, formatAmount } from '@tenzro/ui';
import { useEffect, useMemo, useState } from 'react';
import type { TypedTransaction } from 'tenzro-sdk';

import { Effects } from '@/components/effects';
import { Field, Mono, Notice, Section, useAction } from '@/components/ui';
import { useBalances, useBook } from '@/components/use-book';
import { useWallet } from '@/components/wallet-context';
import { signerOf } from '@/lib/account';
import { parseTnzo } from '@/lib/bytes';
import { roots } from '@/lib/keystore';
import { sendFromAccount, transfer } from '@/lib/send';

export default function Send() {
  const { wallet, net, view, balance, refresh } = useWallet();
  const [to, setTo] = useState('');
  const [amount, setAmount] = useState('');
  const [review, setReview] = useState<TypedTransaction | null>(null);
  // The browser extension opens this page with the draft in the fragment.
  useEffect(() => {
    const h = new URLSearchParams(window.location.hash.slice(1));
    if (h.get('to')) setTo(h.get('to') as string);
    if (h.get('amount')) setAmount(h.get('amount') as string);
    if (h.get('from')) setFrom(h.get('from') as string);
  }, []);
  const [from, setFrom] = useState('');
  const book = useBook();
  const [effectsOk, setEffectsOk] = useState(false);
  const [sent, setSent] = useState<string | null>(null);
  const { pending, error, setError, run } = useAction();

  const draft = useMemo(() => {
    try {
      return { tx: transfer(to.trim(), parseTnzo(amount)), problem: null };
    } catch (e) {
      return { tx: null, problem: to && amount ? (e as Error).message : null };
    }
  }, [to, amount]);

  const wallets = wallet
    ? [{ name: 'Main', account: wallet.account }, ...book.wallets, ...book.identities.flatMap((i) => i.wallets)]
    : [];
  const source = wallets.find((w) => w.account === from)?.account ?? wallet?.account ?? '';
  const balances = useBalances(wallets.map((w) => w.account));
  if (!wallet || !net) return <Notice>Sign in first.</Notice>;
  const r = view && source === wallet.account ? roots(view) : null;
  const available = source === wallet.account ? balance : (balances[source] ?? null);

  if (sent) {
    return (
      <Section title="Sent">
        <Notice tone="success">
          The transfer is on its way. <Mono>{sent}</Mono>
        </Notice>
        <Button
          variant="secondary"
          onClick={() => {
            setSent(null);
            setReview(null);
            setTo('');
            setAmount('');
          }}
        >
          Send another
        </Button>
      </Section>
    );
  }

  return (
    <Section
      title="Send TNZO"
      description={available === null ? undefined : `Available: ${formatAmount(available)} TNZO`}
    >
      {r && !r.maySpend ? (
        <Notice tone="warning">
          Spending needs two independent passkeys on this account. Link a second device first.
        </Notice>
      ) : null}
      {wallets.length > 1 ? (
        <Field label="From">
          <select
            className="h-10 w-full rounded-sm border border-border-default bg-background px-2 text-sm"
            value={source}
            onChange={(e) => {
              setFrom(e.target.value);
              setReview(null);
            }}
          >
            {wallets.map((w) => (
              <option key={w.account} value={w.account}>
                {w.name}
              </option>
            ))}
          </select>
        </Field>
      ) : null}
      <Field label="To">
        <Input
          value={to}
          onChange={(e) => {
            setTo(e.target.value);
            setReview(null);
          }}
          placeholder="0x..."
          spellCheck={false}
        />
      </Field>
      <Field label="Amount" hint="TNZO">
        <Input
          value={amount}
          onChange={(e) => {
            setAmount(e.target.value);
            setReview(null);
          }}
          inputMode="decimal"
          placeholder="0.0"
        />
      </Field>
      {draft.problem ? <Notice tone="warning">{draft.problem}</Notice> : null}
      {review ? (
        <>
          <Effects net={net} tx={review} from={source} onReady={setEffectsOk} />
          {error ? <Notice tone="danger">{error}</Notice> : null}
          <div className="flex gap-2">
            <Button
              pending={pending}
              disabled={!effectsOk || pending}
              onClick={() =>
                run(async () => {
                  setSent(await sendFromAccount(net.rpc, signerOf(wallet), source, review));
                  await refresh();
                })
              }
            >
              Approve with passkey
            </Button>
            <Button variant="ghost" onClick={() => setReview(null)}>
              Change
            </Button>
          </div>
        </>
      ) : (
        <Button
          disabled={!draft.tx || (r !== null && !r.maySpend)}
          onClick={() => {
            setError(null);
            setReview(draft.tx);
          }}
        >
          Review
        </Button>
      )}
    </Section>
  );
}
