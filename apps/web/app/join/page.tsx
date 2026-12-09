'use client';

import { Button, Input } from '@tenzro/ui';
import { useCallback, useEffect, useRef, useState } from 'react';
import { KeystoreClient } from 'tenzro-sdk';

import { Field, Notice, Section, useAction } from '@/components/ui';
import { useWallet } from '@/components/wallet-context';
import { WALLET_NAME, rpId } from '@/lib/config';
import { deviceLabel } from '@/lib/device';
import { type JoinInvite, matchNumber } from '@/lib/join';
import { decodeRequest, linkRequest } from '@/lib/keystore';
import { type CreatedPasskey, createPasskey, keystoreCredential, pickPasskey, signerOfCreated } from '@/lib/passkey';
import { readable } from '@/lib/readable';
import {
  type LinkKeys,
  askLink,
  cancelLink,
  followLink,
  joinChannel,
  linkKeys,
  randomHex,
  readCode,
  readLink,
  seal,
  unseal,
} from '@/lib/relay';
import { type Vault, keepVault } from '@/lib/vault';

type Step =
  | { at: 'code' }
  | { at: 'reading' }
  | { at: 'ready' }
  | { at: 'waiting'; number: string }
  | { at: 'done'; state: 'approved' | 'held' }
  | { at: 'over'; why: string };

export default function JoinPage() {
  const { net, wallet, setWallet } = useWallet();
  const [step, setStep] = useState<Step>({ at: 'reading' });
  const [typed, setTyped] = useState('');
  const [invite, setInvite] = useState<JoinInvite | null>(null);
  const link = useRef<(LinkKeys & { token: string }) | null>(null);
  const stop = useRef<AbortController | null>(null);
  const made = useRef<CreatedPasskey | null>(null);
  const auto = useRef(false);
  const { pending, error, setError, run } = useAction();

  const open = useCallback(
    async (text: string) => {
      setStep({ at: 'reading' });
      try {
        const keys = await linkKeys(readCode(text));
        const view = await readLink(keys.id, 0);
        if (view.state !== 'open') throw new Error('This code was already used. Ask for a new one.');
        setInvite(await unseal<JoinInvite>(keys.key, view.invite));
        link.current = { ...keys, token: randomHex() };
        setStep({ at: 'ready' });
      } catch (e) {
        setError(readable(e));
        setStep({ at: 'code' });
      }
    },
    [setError],
  );

  useEffect(() => {
    const code = window.location.hash.slice(1);
    // The code leaves the address bar and history at once.
    if (code) window.history.replaceState(null, '', window.location.pathname);
    if (code) void open(code);
    else setStep((s) => (s.at === 'reading' && !link.current ? { at: 'code' } : s));
    return () => stop.current?.abort();
  }, [open]);

  const add = useCallback(
    (quiet: boolean) =>
      run(async () => {
        const l = link.current;
        if (!net || !invite || !l) return;
        try {
          made.current ??= await createPasskey({
            rpId: rpId(),
            rpName: WALLET_NAME,
            userName: `${invite.owner} (${WALLET_NAME})`,
            label: deviceLabel(),
          });
        } catch (e) {
          // A browser that wants a tap first: the button does it.
          if (quiet) return;
          throw e;
        }
        const created = made.current;
        const { prf: _p, registrationAuthenticatorData: _a, ...passkey } = created;
        const code = await linkRequest(
          net.rpc,
          { account: invite.account, anchor: invite.anchor },
          keystoreCredential(passkey),
          signerOfCreated(created, false),
        );
        await askLink(l.id, await seal(l.key, { device: passkey.label, code }), l.token);
        created.prf.fill(0);
        setStep({ at: 'waiting', number: await matchNumber(decodeRequest(code).update) });
        stop.current = new AbortController();
        followLink(l.id, stop.current.signal, async (view) => {
          if (view.state === 'approved' || view.state === 'held') {
            joinChannel(invite.channel);
            if (view.answer) {
              const shared = await unseal<{ vault: Vault }>(l.key, view.answer).catch(() => null);
              if (shared?.vault) keepVault(invite.account, shared.vault);
            }
            localStorage.setItem('wallet.joining', JSON.stringify({ account: invite.account, passkey }));
            setStep({ at: 'done', state: view.state });
          } else if (view.state === 'refused') {
            setStep({ at: 'over', why: 'Your other device refused. This phone was not added.' });
          } else if (view.state === 'cancelled') {
            setStep({ at: 'over', why: 'The request was cancelled. This phone was not added.' });
          }
        }).catch((e: unknown) => setStep({ at: 'over', why: readable(e) }));
      }),
    [net, invite, run],
  );

  useEffect(() => {
    if (step.at === 'ready' && net && invite && !auto.current) {
      auto.current = true;
      void add(true);
    }
  }, [step, net, invite, add]);

  /** Finishes once the network lists this phone's passkey. */
  const finish = () =>
    run(async () => {
      const passkey = made.current;
      if (!net || !invite || !passkey) return;
      const view = await new KeystoreClient(net.rpc).getKeystore(invite.account);
      const linked = view.keystore?.credentials.some(
        (c) => c.credential_id.replace(/^0x/, '') === passkey.credentialId,
      );
      if (!view.on_chain || !view.keystore || !linked) {
        setError('The network does not list this phone yet. Try again in a moment.');
        return;
      }
      const { prf: _p, registrationAuthenticatorData: _a, ...facts } = passkey;
      setWallet({ account: invite.account, did: view.keystore.owner_did, passkey: facts, anchor: null });
      window.location.assign('/devices');
    });

  /** A phone that already syncs the other device's passkey can use the wallet at once. */
  const useSynced = () =>
    run(async () => {
      if (!invite) return;
      const got = await pickPasskey(rpId()).catch(() => null);
      if (got !== invite.passkey.credentialId) {
        throw new Error('This phone does not have that passkey. It joins when the change reaches the network.');
      }
      setWallet({ account: invite.account, did: invite.did, passkey: invite.passkey, anchor: invite.anchor });
      window.location.assign('/devices');
    });

  if (step.at === 'code') {
    return (
      <Section title="Join a wallet" description="Scan the QR code on your other device, or type its code here.">
        <Field label="Code">
          <Input value={typed} onChange={(e) => setTyped(e.target.value)} placeholder="ABCDE-23456" autoCapitalize="characters" />
        </Field>
        {error ? <Notice tone="danger">{error}</Notice> : null}
        <Button disabled={!typed.trim()} onClick={() => open(typed)}>
          Continue
        </Button>
        <p className="text-xs text-foreground-muted">
          Only use a code you are looking at on your own device. Nobody from support will ever send
          you one.
        </p>
      </Section>
    );
  }
  if (step.at === 'reading') return <p role="status">Reading the code…</p>;
  if (step.at === 'ready' && invite) {
    return (
      <div className="space-y-4">
        <p className="text-lg">
          This phone is joining <strong>{invite.owner}</strong>’s wallet.
        </p>
        {wallet ? <Notice tone="warning">This browser is signed in to another wallet. Adding replaces it here.</Notice> : null}
        {error ? <Notice tone="danger">{error}</Notice> : null}
        <Button width="full" size="lg" pending={pending} disabled={!net} onClick={() => add(false)}>
          Add this phone
        </Button>
      </div>
    );
  }
  if (step.at === 'waiting') {
    return (
      <Section title="Check the number">
        <p className="text-sm">Your other device should show this same number. Approve there.</p>
        <p className="text-center font-mono text-3xl" data-testid="match-number">
          {step.number}
        </p>
        <p role="status" className="text-sm text-foreground-muted">
          Waiting for your other device…
        </p>
        <Button
          variant="ghost"
          onClick={() => {
            stop.current?.abort();
            if (link.current) void cancelLink(link.current.id, link.current.token);
            setStep({ at: 'over', why: 'Cancelled. This phone was not added.' });
          }}
        >
          Cancel
        </Button>
      </Section>
    );
  }
  if (step.at === 'done') {
    return (
      <Section title={step.state === 'approved' ? 'This phone is linked' : 'Approved, waiting for the network'}>
        <Notice tone={step.state === 'approved' ? 'success' : 'warning'}>
          {step.state === 'approved'
            ? 'You have two devices. Sending needs both to have waited out the 48 hours.'
            : 'Your other device approved. The change reaches the network once that wallet holds a little TNZO for the fee. Nothing is lost.'}
        </Notice>
        {error ? <Notice tone="danger">{error}</Notice> : null}
        <div className="flex flex-wrap gap-2">
          <Button pending={pending} onClick={finish}>
            Open the wallet
          </Button>
          {step.state === 'held' && invite?.passkey.backupState ? (
            <Button variant="secondary" pending={pending} onClick={useSynced}>
              My passkey is already on this phone
            </Button>
          ) : null}
        </div>
      </Section>
    );
  }
  return (
    <Section title="Not added">
      <Notice tone="warning">{step.at === 'over' ? step.why : ''}</Notice>
      <Button variant="secondary" onClick={() => window.location.assign('/join')}>
        Type a new code
      </Button>
    </Section>
  );
}
