'use client';

import { Button, Input } from '@tenzro/ui';
import { useCallback, useEffect, useState } from 'react';

import { signerOf } from '@/lib/account';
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
  const { pending, error, run } = useAction();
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
      <Section title="Your identity on the network" description="Registered.">
        <ul className="space-y-1 text-sm">
          <li>
            Adding or removing a device, or changing recovery: {exact(change)} each. Paid from the fee
            address below if it holds that much, otherwise from your wallet.
          </li>
          <li>
            Recovering with a lost device is paid by your wallet address: keep at least{' '}
            {exact(change * 2n)} there. It holds {exact(s.accountBalance)}.
          </li>
        </ul>
        {s.feeBound ? (
          <>
            <p className="text-sm">
              Fee address, holding {exact(s.feeBalance)}. Only this device&rsquo;s passkey controls it:
              send what fees need, not savings.
            </p>
            <CodeBox code={s.feeAddress} />
          </>
        ) : null}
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
            Move what is left to my wallet
          </Button>
        ) : null}
      </Section>
    );
  }

  if (!founder) {
    return (
      <Section title="Your identity on the network">
        <p className="text-sm">
          Not registered yet. Open this wallet on the device that created it to register it.
        </p>
      </Section>
    );
  }

  return (
    <Section
      title="Your identity on the network"
      description="Not registered yet. Until it is, devices and recovery you approve are kept here but do not count."
    >
      <ul className="space-y-1 text-sm">
        <li className="flex justify-between gap-3">
          <span>Register your identity (once)</span>
          <span className="tabular">{exact(registration)}</span>
        </li>
        <li className="flex justify-between gap-3">
          <span>Add a device (each)</span>
          <span className="tabular">{exact(change)}</span>
        </li>
        <li className="flex justify-between gap-3">
          <span>Register recovery</span>
          <span className="tabular">{exact(change)}</span>
        </li>
        <li className="flex justify-between gap-3 font-medium">
          <span>All three</span>
          <span className="tabular">{exact(all)}</span>
        </li>
      </ul>
      <p className="text-xs text-foreground-muted">
        Registering is two network entries, one for the fee address and one for your wallet, at a
        fixed price each plus gas. Gas moves a little: sending slightly more is safe.
      </p>
      <p className="text-sm">
        Send test TNZO to this fee address, not to your wallet address: only the fee address can pay
        the first step. Only this device&rsquo;s passkey controls it.
      </p>
      <CodeBox code={s.feeAddress} />
      <p className="text-sm">
        It holds {exact(s.feeBalance)}.{missing > 0n ? ` Send ${exact(missing)} more to cover all three.` : ' Enough for all three.'}
      </p>
      <Field label="Public name (anyone can read it on the network)">
        <Input value={name} maxLength={64} placeholder="Wallet owner" onChange={(e) => setName(e.target.value)} />
      </Field>
      {error ? <Notice tone="danger">{error}</Notice> : null}
      {pending ? (
        <Notice>
          Registering. The second signature is slow by design: this takes about three minutes. Keep
          this page open.
        </Notice>
      ) : null}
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
          Register identity
        </Button>
        <Button variant="ghost" disabled={pending} onClick={() => run(read)}>
          Check again
        </Button>
      </div>
    </Section>
  );
}
