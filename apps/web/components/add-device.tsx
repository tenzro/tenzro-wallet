'use client';

import { Button } from '@tenzro/ui';
import { useCallback, useEffect, useRef, useState } from 'react';

import { WALLET_NAME, rpId } from '@/lib/config';
import { deviceLabel } from '@/lib/device';
import { type Approved, type Checked, type JoinAsk, type JoinInvite, approveAsk, checkAsk } from '@/lib/join';
import { linkRequest, networkSender } from '@/lib/keystore';
import { createPasskey, keystoreCredential, signerOfCreated } from '@/lib/passkey';
import { readable } from '@/lib/readable';
import {
  answerLink,
  cancelLink,
  channelOf,
  channelSecret,
  followLink,
  linkKeys,
  newCode,
  openLink,
  postNotice,
  randomHex,
  seal,
  showCode,
  unseal,
} from '@/lib/relay';
import { sharedVault } from '@/lib/vault';
import { approver } from '@/lib/submit';

import { Modal } from './modal';
import { Qr } from './qr';
import { CodeBox, Notice, useAction } from './ui';
import { useWallet } from './wallet-context';

interface Session {
  id: string;
  code: string;
  url: string;
  token: string;
  key: CryptoKey;
  expiresAt: number;
}

type Step =
  | { at: 'making' }
  | { at: 'showing' }
  | { at: 'asked'; asked: Checked; device: string }
  | { at: 'done'; result: Approved; label: string }
  | { at: 'over'; why: string };

export function AddDevice({ open, onClose }: { open: boolean; onClose(): void }) {
  return open ? <Adding onClose={onClose} /> : null;
}

function Adding({ onClose }: { onClose(): void }) {
  const { wallet, net, balance, refresh } = useWallet();
  const [step, setStep] = useState<Step>({ at: 'making' });
  const [session, setSession] = useState<Session | null>(null);
  const [round, setRound] = useState(0);
  const [left, setLeft] = useState(0);
  const [copied, setCopied] = useState(false);
  const approving = useAction();
  const live = useRef<Session | null>(null);
  const settled = useRef(false);

  // biome-ignore lint/correctness/useExhaustiveDependencies: one code per round
  useEffect(() => {
    if (!wallet || !net) return;
    const stop = new AbortController();
    settled.current = false;
    setStep({ at: 'making' });
    (async () => {
      const code = newCode();
      const { id, key } = await linkKeys(code);
      const token = randomHex();
      const who = await net.rpc
        .call<{ display_name?: string }>('tenzro_resolveIdentity', { did: wallet.did })
        .catch(() => null);
      const invite: JoinInvite = {
        account: wallet.account,
        did: wallet.did,
        anchor: wallet.anchor,
        owner: who?.display_name || `${wallet.account.slice(0, 8)}…`,
        channel: channelSecret(),
        passkey: wallet.passkey,
      };
      const { expiresAt } = await openLink(id, await seal(key, invite), token, await channelOf(channelSecret()));
      const s = { id, code, key, token, expiresAt, url: `${window.location.origin}/join#${code}` };
      if (stop.signal.aborted) return void cancelLink(id, token);
      live.current = s;
      setSession(s);
      setStep({ at: 'showing' });
      await followLink(id, stop.signal, async (view) => {
        if (view.state === 'cancelled') {
          settled.current = true;
          setStep({ at: 'over', why: 'The request was cancelled. Nothing was added.' });
        }
        if (view.state !== 'asked' || !view.request) return;
        try {
          const ask = await unseal<JoinAsk>(key, view.request);
          const asked = await checkAsk(net.rpc, wallet, ask, rpId());
          setStep({ at: 'asked', asked, device: ask.device });
        } catch (e) {
          settled.current = true;
          await answerLink(id, 'refused', token);
          setStep({ at: 'over', why: readable(e) });
        }
      });
    })().catch((e: unknown) => {
      if (!stop.signal.aborted) setStep({ at: 'over', why: readable(e) });
    });
    return () => {
      stop.abort();
      const s = live.current;
      live.current = null;
      if (s && !settled.current) void cancelLink(s.id, s.token);
    };
  }, [round, net]);

  useEffect(() => {
    if (!session) return;
    const tick = () => setLeft(Math.max(0, Math.round((session.expiresAt - Date.now()) / 1000)));
    tick();
    const t = setInterval(tick, 1000);
    return () => clearInterval(t);
  }, [session]);

  const again = useCallback(() => {
    setSession(null);
    setCopied(false);
    approving.setError(null);
    setRound((n) => n + 1);
  }, [approving]);

  if (!wallet || !net) return null;

  const approve = (asked: Checked) =>
    approving.run(async () => {
      const result = await approveAsk(
        net.rpc,
        networkSender(net.rpc),
        wallet,
        await approver(net.rpc, wallet),
        asked,
        balance ?? 0n,
      );
      settled.current = true;
      const vault = sharedVault(wallet.account);
      if (session) {
        await answerLink(
          session.id,
          result.state === 'approved' ? 'approved' : 'held',
          session.token,
          vault ? await seal(session.key, { vault }) : undefined,
        );
      }
      await postNotice(result.state === 'approved' ? 'added' : 'held', asked.credentialId);
      setStep({ at: 'done', result, label: asked.label });
      await refresh();
    });

  const refuse = async (asked: Checked) => {
    settled.current = true;
    if (session) await answerLink(session.id, 'refused', session.token).catch(() => undefined);
    setStep({ at: 'over', why: `Refused. "${asked.label}" was not added.` });
  };

  /** The browser's own "use a phone" prompt: it checks over Bluetooth that the phone is near. */
  const browserFlow = () =>
    approving.run(async () => {
      const created = await createPasskey({
        rpId: rpId(),
        rpName: WALLET_NAME,
        userName: WALLET_NAME,
        label: `Phone or security key, ${new Date().toISOString().slice(0, 10)}`,
        securityKey: true,
      });
      const { prf: _p, registrationAuthenticatorData: _a, ...passkey } = created;
      const code = await linkRequest(
        net.rpc,
        { account: wallet.account, anchor: wallet.anchor },
        keystoreCredential(passkey),
        signerOfCreated(created, false),
      );
      created.prf.fill(0);
      const asked = await checkAsk(net.rpc, wallet, { device: deviceLabel(), code }, rpId());
      setStep({ at: 'asked', asked, device: passkey.label });
    });

  return (
    <Modal open onClose={onClose} title="Add a device">
      {step.at === 'making' ? <p role="status">Making a code…</p> : null}
      {step.at === 'showing' && session ? (
        left > 0 ? (
          <>
            <p className="text-sm">Point your phone’s camera at this code.</p>
            <Qr value={session.url} label="QR code to add a phone" />
            <p className="text-center text-sm text-foreground-muted" role="status">
              Waiting for the phone. Works once, for {Math.floor(left / 60)}:
              {String(left % 60).padStart(2, '0')}.
            </p>
            <div className="space-y-1">
              <p className="break-all rounded-sm bg-surface-2 p-2 font-mono text-xs">{session.url}</p>
              <p className="text-sm">
                Or open {window.location.host}/join and type{' '}
                <strong className="font-mono" data-testid="short-code">
                  {showCode(session.code)}
                </strong>
              </p>
            </div>
            <div className="flex flex-wrap gap-2">
              <Button
                size="sm"
                variant="secondary"
                onClick={() => navigator.clipboard.writeText(session.url).then(() => setCopied(true))}
              >
                {copied ? 'Copied' : 'Copy link'}
              </Button>
              <Button size="sm" variant="ghost" onClick={again}>
                New code
              </Button>
              <Button size="sm" variant="ghost" onClick={onClose}>
                Cancel
              </Button>
            </div>
            <p className="text-xs text-foreground-muted">
              Only scan this with your own phone, and never send the code to anyone who asks for it.
            </p>
            <Button size="sm" variant="ghost" pending={approving.pending} onClick={browserFlow}>
              Use this browser’s own phone prompt instead (needs Bluetooth)
            </Button>
          </>
        ) : (
          <>
            <Notice tone="warning">This code has expired. Nothing was added.</Notice>
            <Button onClick={again}>New code</Button>
          </>
        )
      ) : null}
      {step.at === 'asked' ? (
        <>
          <p className="text-base font-medium">“{step.asked.label}” wants to join.</p>
          <p className="text-sm">Approve only if the new device shows this number:</p>
          <p className="text-center font-mono text-3xl" data-testid="match-number">
            {step.asked.number}
          </p>
          <p className="text-sm text-foreground-muted">
            It will be able to act for this wallet. If you did not just scan the code yourself,
            refuse.
          </p>
          <div className="flex flex-wrap gap-2">
            <Button pending={approving.pending} onClick={() => approve(step.asked)}>
              The numbers match: approve
            </Button>
            <Button variant="ghost" disabled={approving.pending} onClick={() => refuse(step.asked)}>
              Refuse
            </Button>
          </div>
          {approving.pending ? (
            <p role="status" className="text-sm">
              Approve the passkey prompt. Signing can take a minute; keep this open.
            </p>
          ) : null}
        </>
      ) : null}
      {approving.error ? <Notice tone="danger">{approving.error}</Notice> : null}
      {step.at === 'done' ? (
        <>
          {step.result.state === 'approved' ? (
            <Notice tone="success">
              “{step.label}” is linked. With two devices you can send, once the new one has waited
              out its 48 hours.
            </Notice>
          ) : step.result.state === 'held' ? (
            <Notice tone="warning">
              Approved and kept on this device. It is not on the network yet: Devices shows the fee, what
              to send and where; press Send now once it is paid. Nothing is lost.
            </Notice>
          ) : (
            <>
              <Notice tone="warning">
                This wallet asks for two passkeys. Open Requests on another of your devices and
                paste this code.
              </Notice>
              <CodeBox code={step.result.request} />
            </>
          )}
          <Button onClick={onClose}>Done</Button>
        </>
      ) : null}
      {step.at === 'over' ? (
        <>
          <Notice tone="warning">{step.why}</Notice>
          <div className="flex gap-2">
            <Button onClick={again}>New code</Button>
            <Button variant="ghost" onClick={onClose}>
              Close
            </Button>
          </div>
        </>
      ) : null}
    </Modal>
  );
}

