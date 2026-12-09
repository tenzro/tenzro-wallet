'use client';

import { Button, Input } from '@tenzro/ui';
import { useCallback, useEffect, useState } from 'react';

import { signerOf } from '@/lib/account';
import { WORDS, useLang } from '@/lib/fee-words';
import { signOnce, slhDsaKeyOf } from '@/lib/passkey';
import { record } from '@/lib/journal';
import {
  LIMIT,
  type Standing,
  isFounder,
  needs,
  register,
  registrationsLeft,
  returnLeftover,
  standing,
} from '@/lib/registration';

import { CodeBox, Field, Notice, Section, useAction } from './ui';
import { useWallet } from './wallet-context';

/** Where this wallet stands on the network; read on opening and on request. */
export function useStanding() {
  const { wallet, net, balance } = useWallet();
  const [value, setValue] = useState<Standing | null>(null);
  const read = useCallback(async () => {
    if (!wallet || !net) return;
    setValue(await standing(net.rpc, wallet).catch(() => null));
  }, [wallet, net]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: a changed balance is worth a fresh read
  useEffect(() => {
    void read();
    window.addEventListener('focus', read);
    return () => window.removeEventListener('focus', read);
  }, [read, balance]);
  return { standing: value, read };
}

export const exact = (v: bigint) => {
  const text = `${v / 10n ** 18n}.${(v % 10n ** 18n).toString().padStart(18, '0')}`;
  return `${text.replace(/\.?0+$/, '')} TNZO`;
};

/** What each step costs, what to send and where. */
export function NetworkIdentity() {
  const { wallet, net, refresh } = useWallet();
  const { standing: s, read } = useStanding();
  const [name, setName] = useState('');
  const [copied, setCopied] = useState(false);
  const { pending, error, run } = useAction();
  const w = WORDS[useLang()];
  if (!wallet || !net || !s) return null;

  const registration = s.registrationFee * BigInt(registrationsLeft(s));
  const change = needs(LIMIT.change, s.gasPrice);
  const done = registrationsLeft(s) === 0;
  const founder = isFounder(wallet);
  const all = registration + change * 2n;
  const missing = all > s.feeBalance ? all - s.feeBalance : 0n;

  if (done) {
    const movable = s.feeBound && s.feeBalance > needs(LIMIT.transfer, s.gasPrice);
    return (
      <Section title={w.title} description={w.registered}>
        <ul className="space-y-1 text-sm">
          <li>{w.after(exact(change))}</li>
          <li>{w.recoveryKeep(exact(change * 2n), exact(s.accountBalance))}</li>
        </ul>
        {s.feeBound ? (
          <>
            <p className="text-sm">{w.feeHolds(exact(s.feeBalance))}</p>
            <CodeBox code={s.feeAddress} />
          </>
        ) : null}
        <p className="text-xs text-foreground-muted">{w.why} {w.testnet}</p>
        {error ? <Notice tone="danger">{error}</Notice> : null}
        {movable ? (
          <Button
            variant="secondary"
            pending={pending}
            onClick={() =>
              run(async () => {
                await returnLeftover(net.rpc, wallet, signerOf(wallet));
                record('approval', 'Moved the fee address balance to the wallet.');
                await refresh();
                await read();
              })
            }
          >
            {w.moveBack}
          </Button>
        ) : null}
      </Section>
    );
  }

  if (!founder) {
    return (
      <Section title={w.title}>
        <p className="text-sm">{w.notFounder}</p>
      </Section>
    );
  }

  const target = missing > 0n ? missing : registration;
  const plain = exact(all).replace(' TNZO', '');
  return (
    <Section title={w.title} description={w.notRegistered}>
      <p className="text-sm">{w.why}</p>
      <ul className="space-y-1 text-sm">
        <li className="flex justify-between gap-3">
          <span>{w.rowRegister}</span>
          <span className="tabular">{exact(registration)}</span>
        </li>
        <li className="flex justify-between gap-3">
          <span>{w.rowDevice}</span>
          <span className="tabular">{exact(change)}</span>
        </li>
        <li className="flex justify-between gap-3">
          <span>{w.rowRecovery}</span>
          <span className="tabular">{exact(change)}</span>
        </li>
        <li className="flex justify-between gap-3 font-medium">
          <span>{w.rowAll}</span>
          <span className="tabular">{exact(all)}</span>
        </li>
      </ul>
      <p className="text-xs text-foreground-muted">{w.gasNote}</p>
      <h3 className="text-sm font-medium">{w.stepsTitle}</h3>
      <ol className="list-decimal space-y-1 pl-5 text-sm">
        <li>{w.step1}</li>
        <li>{w.step2(exact(missing > 0n ? missing : all))}</li>
        <li>{w.step3}</li>
        <li>{w.step4}</li>
      </ol>
      <p className="text-sm font-medium">{w.addressLabel}</p>
      <CodeBox code={s.feeAddress} />
      <div className="flex items-center gap-2 text-sm">
        <span>
          {w.amountLabel}: <span className="tabular">{exact(target)}</span>
        </span>
        <Button
          size="sm"
          variant="secondary"
          onClick={() => {
            navigator.clipboard.writeText(exact(target).replace(' TNZO', '')).then(() => setCopied(true));
          }}
        >
          {copied ? w.copiedAmount : w.copyAmount}
        </Button>
      </div>
      <p className="text-sm" aria-live="polite">
        {w.holds(exact(s.feeBalance))}
        {missing > 0n ? w.sendMore(exact(missing)) : w.enough}
      </p>
      <p className="text-xs text-foreground-muted">{w.testnet}</p>
      <Field label={w.nameLabel}>
        <Input value={name} maxLength={64} placeholder="Wallet owner" onChange={(e) => setName(e.target.value)} />
      </Field>
      {error ? <Notice tone="danger">{error}</Notice> : null}
      {pending ? <Notice>{w.waiting}</Notice> : null}
      <div className="flex gap-2">
        <Button
          pending={pending}
          disabled={pending || s.feeBalance < registration}
          onClick={() =>
            run(async () => {
              const label = name.trim() || 'Wallet owner';
              const key = wallet.passkey.slhDsaPublicKey ?? (await slhDsaKeyOf(wallet.passkey));
              if (wallet.fromKeyFile) await register(net.rpc, wallet, signerOf(wallet), key, label);
              else await signOnce(wallet.passkey, (signer) => register(net.rpc, wallet, signer, key, label));
              record('identity', 'Registered your identity on the network.');
              await refresh();
              await read();
            })
          }
        >
          {w.register}
        </Button>
        <Button variant="ghost" disabled={pending} onClick={() => run(read)}>
          {w.checkAgain}
        </Button>
      </div>
    </Section>
  );
}
