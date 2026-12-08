'use client';

import { Button } from '@tenzro/ui';
import qrcode from 'qrcode-generator';
import { useCallback, useEffect, useRef, useState } from 'react';

import { CodeBox, Notice, Section, useAction } from '@/components/ui';
import { useWallet } from '@/components/wallet-context';
import { PAIR_URL } from '@/lib/config';
import { approveLink, finishLink, readLink, savedLink } from '@/lib/link';
import { encodeRequest } from '@/lib/keystore';
import {
  type PairJoin,
  type PairKeys,
  type PairResult,
  PairingError,
  mailbox,
  matchDigits,
  newCode,
  open,
  pairKeys,
  seal,
} from '@/lib/pairing';
import { duration, readWaits } from '@/lib/waits';

const EVERY_MS = 2_000;

type Step =
  | { at: 'idle' }
  | { at: 'showing'; code: string; keys: PairKeys; until: number }
  | { at: 'asked'; code: string; keys: PairKeys; join: PairJoin; digits: string }
  | { at: 'done'; label: string; result: PairResult }
  | { at: 'ended'; why: string };

export function Qr({ text }: { text: string }) {
  const qr = qrcode(0, 'M');
  qr.addData(text);
  qr.make();
  const n = qr.getModuleCount();
  let d = '';
  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) if (qr.isDark(r, c)) d += `M${c} ${r}h1v1h-1z`;
  }
  // Always dark on white, with the quiet margin, so cameras read it in any theme.
  return (
    <svg
      viewBox={`-4 -4 ${n + 8} ${n + 8}`}
      className="mx-auto w-full max-w-[260px] rounded-md bg-white"
      role="img"
      aria-label="QR code to add a device"
      data-link={text}
    >
      <path d={d} fill="#000" />
    </svg>
  );
}

/** On a signed-in device: show a code, wait for the new device, approve it. */
export function AddDevice() {
  const { wallet, net, balance, refresh } = useWallet();
  const [step, setStep] = useState<Step>({ at: 'idle' });
  const [now, setNow] = useState(() => Date.now());
  const [wait, setWait] = useState<number | null>(null);
  const { pending, error, setError, run } = useAction();
  const box = useRef(mailbox(PAIR_URL));

  const show = useCallback(async () => {
    if (!wallet) return;
    setError(null);
    const code = newCode();
    const keys = await pairKeys(code);
    const name = wallet.name ?? `${wallet.account.slice(0, 8)}…${wallet.account.slice(-4)}`;
    const { expires_in } = await box.current.open(
      keys.id,
      await seal(keys, 'invite', { account: wallet.account, anchor: wallet.anchor, name }),
    );
    setStep({ at: 'showing', code, keys, until: Date.now() + expires_in * 1000 });
  }, [wallet, setError]);

  useEffect(() => {
    if (wallet && window.location.hash === '#add') run(show);
  }, [wallet, show, run]);
  useEffect(() => {
    if (net) readWaits(net.rpc).then((w) => setWait(w.addDevice)).catch(() => setWait(null));
  }, [net]);

  // The other device's request appears by itself.
  useEffect(() => {
    if (step.at !== 'showing' && step.at !== 'asked') return;
    const t = setInterval(async () => {
      setNow(Date.now());
      try {
        const m = await box.current.read(step.keys.id);
        if (m.state === 'cancelled') setStep({ at: 'ended', why: 'Cancelled. Nothing was added.' });
        else if (m.state === 'joined' && m.join && step.at === 'showing' && wallet) {
          const join = await open<PairJoin>(step.keys, 'join', m.join);
          const { credential } = readLink(join.request, wallet);
          setStep({
            at: 'asked',
            code: step.code,
            keys: step.keys,
            join,
            digits: await matchDigits(step.code, credential.public_key),
          });
        }
      } catch (e) {
        if (e instanceof PairingError && e.code === 'offline') return;
        setStep({ at: 'ended', why: e instanceof Error ? e.message : 'That did not work. Show a new code.' });
      }
    }, EVERY_MS);
    return () => clearInterval(t);
  }, [step, wallet]);

  if (!wallet) return null;

  const cancel = (keys: PairKeys) => {
    box.current.cancel(keys.id).catch(() => undefined);
    setStep({ at: 'ended', why: 'Cancelled. Nothing was added.' });
  };

  if (step.at === 'showing') {
    const link = `${window.location.origin}/pair#${step.code}`;
    const left = Math.max(0, Math.round((step.until - now) / 1000));
    return (
      <Section title="Scan with your phone" description="Point the phone’s camera at this code.">
        <Qr text={link} />
        <CodeBox code={link} />
        <p className="text-sm">
          No camera? Open <span className="font-mono">{window.location.host}/pair</span> on the new
          device and type <span className="font-mono text-base font-medium" data-testid="short-code">{step.code}</span>
        </p>
        <p className="text-xs text-foreground-muted">
          {left > 0 ? `Waiting for the new device. The code works once, for ${Math.ceil(left / 60)} more minute${left > 60 ? 's' : ''}.` : 'This code has expired.'}
        </p>
        <div className="flex gap-2">
          <Button variant="secondary" onClick={() => run(show)}>
            New code
          </Button>
          <Button variant="ghost" onClick={() => cancel(step.keys)}>
            Cancel
          </Button>
        </div>
      </Section>
    );
  }

  if (step.at === 'asked') {
    return (
      <Section title={`${step.join.label.split(',')[0]} wants to join: approve?`}>
        <p className="text-sm">Approve only if the new device shows this same number.</p>
        <p className="text-center font-mono text-3xl tracking-widest" data-testid="match">
          {step.digits}
        </p>
        {error ? <Notice tone="danger">{error}</Notice> : null}
        {pending ? <Notice>Signing on this device. It can take a few minutes; keep this page open.</Notice> : null}
        <div className="flex gap-2">
          <Button
            pending={pending}
            disabled={pending || !net || balance === null}
            onClick={() =>
              run(async () => {
                if (!net || balance === null) return;
                const { update } = readLink(step.join.request, wallet);
                const result = await approveLink(net.rpc, wallet, update, step.join.label, balance);
                await box.current
                  .result(step.keys.id, await seal(step.keys, 'result', result))
                  .catch(() => undefined);
                setStep({ at: 'done', label: step.join.label, result });
                await refresh().catch(() => undefined);
              })
            }
          >
            Approve with passkey
          </Button>
          <Button variant="ghost" onClick={() => cancel(step.keys)}>
            No, cancel
          </Button>
        </div>
      </Section>
    );
  }

  if (step.at === 'done') {
    const device = step.label.split(',')[0];
    return (
      <Section title={step.result.status === 'linked' ? `${device} is linked` : `${device} is approved, not linked yet`}>
        {step.result.status === 'linked' ? (
          <Notice tone="success">
            The network has the change. The new device can open this wallet and approve. Sending is
            enabled once this second device counts
            {wait ? `, ${duration(wait)} from now (a safety wait you can cancel from any device)` : ''}.
          </Notice>
        ) : (
          <Notice tone="warning">{step.result.reason}</Notice>
        )}
        <Button variant="secondary" onClick={() => setStep({ at: 'idle' })}>
          Done
        </Button>
      </Section>
    );
  }

  const saved = typeof window === 'undefined' ? null : savedLink();
  return (
    <Section
      title="Add a device"
      description="Your phone or another computer gets its own passkey. Nothing secret moves between devices."
    >
      {step.at === 'ended' ? <Notice>{step.why}</Notice> : null}
      {error ? <Notice tone="danger">{error}</Notice> : null}
      <Button pending={pending} onClick={() => run(show)}>
        Add a device
      </Button>
      {saved && saved.account === wallet.account ? (
        <div className="space-y-2 border-t border-border-subtle pt-3">
          <p className="text-sm">
            {saved.label.split(',')[0]} is approved and waits to be recorded by the network.
          </p>
          {balance !== null && balance > 0n && net ? (
            <Button variant="secondary" pending={pending} onClick={() => run(async () => { await finishLink(net.rpc, wallet, saved); await refresh(); })}>
              Finish linking
            </Button>
          ) : (
            <p className="text-xs text-foreground-muted">It needs a little test TNZO in this wallet for the fee. Nothing is lost.</p>
          )}
          <CodeBox code={encodeRequest({ kind: 'approve', update: saved.update })} />
        </div>
      ) : null}
    </Section>
  );
}
