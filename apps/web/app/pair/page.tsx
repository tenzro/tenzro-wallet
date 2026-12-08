'use client';

import { Button, Input } from '@tenzro/ui';
import { useCallback, useEffect, useRef, useState } from 'react';

import { Notice, Section, readable } from '@/components/ui';
import { useWallet } from '@/components/wallet-context';
import { PAIR_URL, WALLET_NAME, rpId } from '@/lib/config';
import { deviceLabel } from '@/lib/device';
import { linkRequest } from '@/lib/keystore';
import { adopt, joining, keepJoining } from '@/lib/link';
import { createPasskey, keystoreCredential, signerOfCreated } from '@/lib/passkey';
import {
  type PairInvite,
  type PairKeys,
  type PairResult,
  PairingError,
  mailbox,
  matchDigits,
  open,
  pairKeys,
  readCode,
  seal,
} from '@/lib/pairing';

type Step =
  | { at: 'type' }
  | { at: 'reading' }
  | { at: 'ready'; code: string; keys: PairKeys; invite: PairInvite }
  | { at: 'making'; code: string; keys: PairKeys; invite: PairInvite }
  | { at: 'sent'; keys: PairKeys; digits: string; name: string }
  | { at: 'done'; result: PairResult; name: string }
  | { at: 'ended'; why: string };

/** The new device: opened by scanning the code on a signed-in one. */
export default function Pair() {
  const { net, wallet, setWallet } = useWallet();
  const [step, setStep] = useState<Step>({ at: 'reading' });
  const [typed, setTyped] = useState('');
  const [error, setError] = useState<string | null>(null);
  const box = useRef(mailbox(PAIR_URL));
  const tried = useRef(false);
  const busy = useRef(false);

  const load = useCallback(async (text: string) => {
    setError(null);
    setStep({ at: 'reading' });
    try {
      const code = readCode(text);
      const keys = await pairKeys(code);
      const m = await box.current.read(keys.id);
      if (m.state !== 'waiting') {
        throw new Error(
          m.state === 'cancelled'
            ? 'This code was cancelled. Show a new one on your signed-in device.'
            : 'This code was already used. Show a new one on your signed-in device.',
        );
      }
      setStep({ at: 'ready', code, keys, invite: await open<PairInvite>(keys, 'invite', m.invite) });
    } catch (e) {
      setStep({ at: 'type' });
      setError(readable(e));
    }
  }, []);

  useEffect(() => {
    // The code leaves the address bar so it is not kept in history.
    const take = () => {
      const code = window.location.hash.slice(1);
      if (!code) return false;
      window.history.replaceState(null, '', window.location.pathname);
      load(code);
      return true;
    };
    if (!take()) setStep((s) => (s.at === 'reading' && !tried.current ? { at: 'type' } : s));
    tried.current = true;
    // A second code opened in the same tab.
    window.addEventListener('hashchange', take);
    return () => window.removeEventListener('hashchange', take);
  }, [load]);

  const add = useCallback(
    async (ready: Extract<Step, { at: 'ready' }>, byItself: boolean) => {
      // One attempt at a time: a tap while the first prompt is opening must not start another.
      if (!net || busy.current) return;
      busy.current = true;
      setError(null);
      setStep({ ...ready, at: 'making' });
      try {
        const created = await createPasskey({
          rpId: rpId(),
          rpName: WALLET_NAME,
          userName: ready.invite.name,
          label: deviceLabel(),
        });
        try {
          const { prf: _prf, registrationAuthenticatorData: _auth, ...passkey } = created;
          const request = await linkRequest(
            net.rpc,
            ready.invite,
            keystoreCredential(passkey),
            signerOfCreated(created, false),
          );
          await box.current.join(ready.keys.id, await seal(ready.keys, 'join', { request, label: passkey.label }));
          keepJoining({ account: ready.invite.account, passkey });
          setStep({ at: 'sent', keys: ready.keys, digits: await matchDigits(ready.code, passkey.publicKey), name: ready.invite.name });
        } finally {
          created.prf.fill(0);
        }
      } catch (e) {
        if (e instanceof PairingError && e.code !== 'offline') {
          setStep({ at: 'ended', why: e.message });
          return;
        }
        setStep({ ...ready, at: 'ready' });
        // Most browsers want a tap before the first passkey prompt: just show the button.
        if (!byItself) setError(readable(e));
      } finally {
        busy.current = false;
      }
    },
    [net],
  );

  // Try at once; where the browser needs a tap, the button is already there.
  const auto = useRef('');
  useEffect(() => {
    if (step.at === 'ready' && net && !wallet && auto.current !== step.code) {
      auto.current = step.code;
      add(step, true);
    }
  }, [step, net, wallet, add]);

  useEffect(() => {
    if (step.at !== 'sent') return;
    const t = setInterval(async () => {
      try {
        const m = await box.current.read(step.keys.id);
        if (m.state === 'cancelled') {
          keepJoining(null);
          setStep({ at: 'ended', why: 'Your other device cancelled this. Nothing was added.' });
        } else if (m.state === 'done' && m.result) {
          setStep({ at: 'done', result: await open<PairResult>(step.keys, 'result', m.result), name: step.name });
        }
      } catch (e) {
        if (e instanceof PairingError && e.code === 'offline') return;
        keepJoining(null);
        setStep({ at: 'ended', why: 'This request expired before it was approved. Show a new code and scan again.' });
      }
    }, 2_000);
    return () => clearInterval(t);
  }, [step]);

  // Once the network lists this passkey, this device is signed in.
  const [linked, setLinked] = useState(false);
  useEffect(() => {
    if (step.at !== 'done' || !net) return;
    const check = async () => {
      const j = joining();
      const w = j && (await adopt(net.rpc, j));
      if (w) {
        setWallet(w);
        setLinked(true);
      }
    };
    check();
    const t = setInterval(check, 5_000);
    return () => clearInterval(t);
  }, [step, net, setWallet]);

  if (step.at === 'reading') return <Notice>Reading the code.</Notice>;

  if (step.at === 'ready' || step.at === 'making') {
    return (
      <Section title={`Add this phone to ${step.invite.name}’s Tenzro wallet`}>
        {wallet && wallet.account !== step.invite.account ? (
          <Notice tone="warning">This browser is signed in to another wallet. Adding signs it out here once linked.</Notice>
        ) : null}
        {error ? <Notice tone="danger">{error}</Notice> : null}
        <Button
          width="full"
          size="lg"
          pending={step.at === 'making'}
          disabled={step.at === 'making' || !net}
          onClick={() => step.at === 'ready' && add(step, false)}
        >
          Add this phone
        </Button>
      </Section>
    );
  }

  if (step.at === 'sent') {
    return (
      <Section title="Now approve on your other device">
        <p className="text-sm">It should show this same number. Approving there can take a few minutes; keep this page open.</p>
        <p className="text-center font-mono text-3xl tracking-widest" data-testid="match">
          {step.digits}
        </p>
        <Button
          variant="ghost"
          onClick={() => {
            box.current.cancel(step.keys.id).catch(() => undefined);
            keepJoining(null);
            setStep({ at: 'ended', why: 'Cancelled. Nothing was added.' });
          }}
        >
          Cancel
        </Button>
      </Section>
    );
  }

  if (step.at === 'done') {
    const done = linked || step.result.status === 'linked';
    return (
      <Section title={done ? 'This phone is linked' : 'Approved, not linked yet'}>
        {done ? (
          <Notice tone="success">
            {linked ? 'You are signed in here. ' : 'The network is recording it; this takes a moment. '}
            This phone can now open the wallet and approve. Sending is enabled once a second device
            counts.
          </Notice>
        ) : (
          <Notice tone="warning">
            Your other device approved this phone. It waits there to be recorded by the network.
            Nothing is lost: keep this passkey, and open this wallet here again once the other device
            says linked.
          </Notice>
        )}
        <Button asChild variant="secondary">
          <a href="/">Open the wallet</a>
        </Button>
      </Section>
    );
  }

  if (step.at === 'ended') {
    return (
      <Section title="Not added">
        <Notice>{step.why}</Notice>
        <Button variant="secondary" onClick={() => setStep({ at: 'type' })}>
          Type a code
        </Button>
      </Section>
    );
  }

  return (
    <Section title="Add this device" description="Type the code your signed-in device shows under Devices, Add a device.">
      <Input value={typed} onChange={(e) => setTyped(e.target.value)} placeholder="ABCD-1234-EFGH" aria-label="Code" autoCapitalize="characters" />
      {error ? <Notice tone="danger">{error}</Notice> : null}
      <Button width="full" disabled={!typed.trim()} onClick={() => load(typed)}>
        Continue
      </Button>
    </Section>
  );
}
