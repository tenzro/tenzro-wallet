'use client';

import { Button, Input } from '@tenzro/ui';
import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { accountSignatureJson, messageRepresentative } from 'tenzro-sdk';

import { signerOf } from '@/lib/account';
import { channelSecret, relayFetch } from '@/lib/relay';
import { RECOVERY_LABEL } from '@/lib/keyfile';
import { type Waits, duration } from '@/lib/waits';

import { useHeld } from './held-list';
import { Field, Notice, Section, useAction } from './ui';
import { useWallet } from './wallet-context';

export interface EmailStatus {
  available: boolean;
  email: string | null;
  waiting: { email: string | null; confirmed: boolean; effectiveAt: number } | null;
}

export function useEmail() {
  const { wallet } = useWallet();
  const [status, setStatus] = useState<EmailStatus | null>(null);
  const [off, setOff] = useState(false);
  const reload = useCallback(() => {
    if (!wallet) return;
    relayFetch<EmailStatus>(`email/status?channel=${channelSecret()}`)
      .then(setStatus)
      .catch(() => setOff(true));
  }, [wallet]);
  useEffect(reload, [reload]);
  return { status, off, reload };
}

/** One plain summary, and the single next best step. */
export function HowProtected({ waits, email }: { waits: Waits | null; email: EmailStatus | null }) {
  const { view } = useWallet();
  const held = useHeld();
  const devices = view?.on_chain ? (view.keystore?.credentials.length ?? 1) : 1;
  const keyFile = view?.on_chain && view.keystore?.recovery_signers.some((s) => s.label.startsWith(RECOVERY_LABEL));
  const keyWaiting = held.some((h) => h.kind === 'recovery-key');
  const next =
    devices < 2
      ? { text: 'Add a second device, ideally on a different passkey account.', href: '/devices' }
      : !keyFile
        ? { text: 'Create a recovery key file and keep it apart from your devices.', href: '#key-file' }
        : email?.available && !email.email
          ? { text: 'Add a recovery email, so changes are told to you.', href: '#email' }
          : { text: 'Nothing urgent. Check now and then that your file still opens.', href: '#key-file' };
  const rows: [string, string][] = [
    ['Devices on the network', String(devices)],
    ['Recovery key file', keyFile ? 'On' : keyWaiting ? 'Approved, not on the network yet' : 'None'],
    ['Recovery email', email?.email ?? 'None'],
    ['Waiting period before a key file takes over', duration(waits?.recoveryKey ?? null)],
  ];
  return (
    <Section title="How protected is this wallet">
      <dl className="space-y-1 text-sm">
        {rows.map(([k, v]) => (
          <div key={k} className="flex justify-between gap-3">
            <dt>{k}</dt>
            <dd className="min-w-0 break-words text-right">{v}</dd>
          </div>
        ))}
      </dl>
      <Notice tone={devices < 2 ? 'warning' : 'info'}>
        Next:{' '}
        <Link href={next.href} className="underline underline-offset-2">
          {next.text}
        </Link>
      </Notice>
      <p className="text-xs text-foreground-muted">
        The network sets the waiting period and lets any of your devices cancel during it. A longer
        wait of your choosing (up to 14 days) is not something the network can enforce yet.
      </p>
    </Section>
  );
}

export function RecoveryEmail({ status, off, reload }: { status: EmailStatus | null; off: boolean; reload(): void }) {
  const { wallet } = useWallet();
  const [email, setEmail] = useState('');
  const [sent, setSent] = useState(false);
  const { pending, error, run } = useAction();
  if (!wallet) return null;

  const change = (op: 'set' | 'remove') =>
    run(async () => {
      const statement = JSON.stringify({
        op: `email-${op}`,
        at: Date.now(),
        account: wallet.account,
        anchor: wallet.anchor,
        channel: channelSecret(),
        ...(op === 'set' ? { email: email.trim() } : {}),
        record: { account: wallet.account, did: wallet.did },
      });
      const legs = await signerOf(wallet, undefined, false).signAccount(
        await messageRepresentative(
          new TextEncoder().encode('tenzro/wallet/relay'),
          new TextEncoder().encode(statement),
        ),
      );
      await relayFetch(`email/${op}`, {
        statement,
        publicKey: wallet.passkey.publicKey,
        signature: accountSignatureJson(legs),
      });
      setSent(op === 'set');
      setEmail('');
      reload();
    });

  return (
    <div id="email">
      <Section
        title="Recovery email"
        description="Where we tell you about changes, and one way to start a recovery. It can never sign, move money or take over by itself."
      >
        {off || status?.available === false ? (
          <Notice>Email is not available on this wallet yet. Nothing else depends on it.</Notice>
        ) : (
          <>
            <p className="text-sm">{status ? (status.email ? `Confirmed: ${status.email}` : 'No confirmed address.') : 'Checking…'}</p>
            {status?.waiting ? (
              <Notice tone="warning">
                {status.waiting.email ? `Changing to ${status.waiting.email}` : 'Being removed'}
                {status.waiting.confirmed
                  ? `, from ${new Date(status.waiting.effectiveAt).toLocaleString()}.`
                  : '. Open the link we sent there to confirm.'}
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => run(async () => {
                    await relayFetch('email/cancel', { channel: channelSecret() });
                    reload();
                  })}
                >
                  Stop this change
                </Button>
              </Notice>
            ) : null}
            {sent ? <Notice tone="success">We sent a confirmation link to that address.</Notice> : null}
            <Field label={status?.email ? 'New address' : 'Email address'}>
              <Input type="email" value={email} onChange={(e) => setEmail(e.target.value)} />
            </Field>
            {error ? <Notice tone="danger">{error}</Notice> : null}
            <div className="flex flex-wrap gap-2">
              <Button pending={pending} disabled={!email.includes('@')} onClick={() => change('set')}>
                Approve with passkey
              </Button>
              {status?.email ? (
                <Button variant="ghost" onClick={() => change('remove')}>
                  Remove email
                </Button>
              ) : null}
            </div>
            <p className="text-xs text-foreground-muted">
              Changing or removing a confirmed address takes 48 hours, and the old address is told
              and can stop it.
            </p>
          </>
        )}
      </Section>
    </div>
  );
}

/** The links mail sends: they work on any browser and sign nothing. */
export function EmailLink() {
  const [said, setSaid] = useState<string | null>(null);
  useEffect(() => {
    const h = new URLSearchParams(window.location.hash.slice(1));
    const confirm = h.get('confirm');
    const stop = h.get('stop');
    if (!confirm && !stop) return;
    window.history.replaceState(null, '', window.location.pathname);
    relayFetch<{ effectiveAt?: number }>(`email/${confirm ? 'confirm' : 'stop'}`, { token: confirm ?? stop })
      .then((r) =>
        setSaid(
          stop
            ? 'The change was stopped.'
            : r.effectiveAt && r.effectiveAt > Date.now() + 60_000
              ? `Confirmed. It takes over on ${new Date(r.effectiveAt).toLocaleString()}.`
              : 'Your recovery email is confirmed.',
        ),
      )
      .catch((e: Error) => setSaid(e.message));
  }, []);
  return said ? <Notice>{said}</Notice> : null;
}
