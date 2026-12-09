'use client';

import { Badge, Button, Input } from '@tenzro/ui';
import { useEffect, useState } from 'react';
import { KeystoreClient } from 'tenzro-sdk';

import { AddDevice } from '@/components/add-device';
import { ChangePanel } from '@/components/change-panel';
import { HeldList } from '@/components/held-list';
import { NetworkIdentity } from '@/components/network-identity';
import { CodeBox, Field, Notice, Section, useAction } from '@/components/ui';
import { useWallet } from '@/components/wallet-context';
import { WALLET_NAME, rpId } from '@/lib/config';
import { deviceLabel } from '@/lib/device';
import { RECOVERY_LABEL } from '@/lib/keyfile';
import { type Invite, decodeInvite, encodeInvite, isWaiting, linkRequest } from '@/lib/keystore';
import {
  type CreatedPasskey,
  type Passkey,
  createPasskey,
  keystoreCredential,
  signerOfCreated,
} from '@/lib/passkey';
import { remaining } from '@/lib/waits';

export default function Devices() {
  const { wallet } = useWallet();
  const [joining, setJoining] = useState(false);
  useEffect(() => setJoining(window.location.hash === '#join'), []);
  if (!wallet || joining) return <Join />;
  return (
    <>
      <DeviceList />
      <Policy />
      <OtherWays />
    </>
  );
}

/** "Mac, 2026-12-08" as the name and the day it was added. */
function named(label: string) {
  const m = /^(.*), (\d{4}-\d{2}-\d{2})$/.exec(label);
  return m ? { name: m[1] as string, added: m[2] as string } : { name: label || 'Passkey', added: null };
}

function DeviceList() {
  const { wallet, view, now, net, netError } = useWallet();
  const [removing, setRemoving] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  if (!wallet) return null;
  const listed = view?.keystore?.credentials ?? [];
  const onChain = Boolean(view?.on_chain);
  // Before the wallet's first change reaches the network there is no list to read:
  // the one device it can have is this one.
  const credentials = listed.length ? listed : [keystoreCredential(wallet.passkey)];
  return (
    <Section title="Devices" description="Every device here can act for your wallet.">
      {!view && !netError ? <p role="status" className="text-sm">Reading your devices…</p> : null}
      {netError ? <Notice tone="danger">{netError} Showing what this device knows.</Notice> : null}
      <ul className="divide-y divide-border-subtle">
        {credentials.map((c) => {
          const mine = c.credential_id.replace(/^0x/, '') === wallet.passkey.credentialId;
          const waiting = listed.length > 0 && isWaiting(c, now);
          // The wallet's first passkey carries no name on the network: this device knows its own.
          const { name, added } = named(c.label || (mine ? wallet.passkey.label : ''));
          return (
            <li key={c.credential_id} className="space-y-3 py-3">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0 space-y-1">
                  <p className="text-sm font-medium break-words">{name}</p>
                  <p className="text-xs text-foreground-muted break-words">
                    {added ? `Added ${added} · ` : ''}made on {c.rp_id}
                    {c.backup_state ? ' · synced by its passkey provider' : ' · this device only'}
                  </p>
                  <div className="flex flex-wrap gap-1.5">
                    {mine ? <Badge>This device</Badge> : null}
                    {waiting ? (
                      <Badge variant="warning">Counts as a root {remaining(c.counts_as_root_from_ms, now)}</Badge>
                    ) : null}
                  </div>
                </div>
                {credentials.length > 1 && !mine ? (
                  <Button
                    size="sm"
                    variant={waiting ? 'danger' : 'ghost'}
                    onClick={() => setRemoving(removing === c.credential_id ? null : c.credential_id)}
                  >
                    {waiting ? 'Cancel' : 'Remove'}
                  </Button>
                ) : null}
              </div>
              {removing === c.credential_id ? (
                <ChangePanel
                  op={{ remove_credential: { credential_id: c.credential_id } }}
                  label={waiting ? 'Cancel this device' : 'Remove this device'}
                />
              ) : null}
            </li>
          );
        })}
        {(view?.keystore?.recovery_signers ?? [])
          .filter((s) => s.label.startsWith(RECOVERY_LABEL))
          .map((s) => (
            <li key={s.public_key} className="py-3">
              <p className="text-sm font-medium">{s.label.replace(', ', ', created ')}</p>
              <p className="text-xs text-foreground-muted">
                Starts a recovery with a waiting period. Remove it under Recovery.
              </p>
            </li>
          ))}
      </ul>
      {view && !onChain ? (
        <Notice>
          Your wallet is not written to the network yet, so this list comes from this device. It is
          written with the first change that is sent, such as adding a second device.
        </Notice>
      ) : null}
      {credentials.some((c) => listed.length > 0 && isWaiting(c, now)) ? (
        <Notice tone="warning">
          A new device waits 48 hours before it counts. If you did not add it, cancel it now.
        </Notice>
      ) : null}
      <HeldList kinds={['add-device', 'remove']} />
      <NetworkIdentity />
      <Button disabled={!net} onClick={() => setAdding(true)}>
        Add a device
      </Button>
      <p className="text-xs text-foreground-muted">
        A second device with its own passkey account (say an iPhone beside a Google account) protects
        you if one is lost or locked.
      </p>
      <AddDevice open={adding} onClose={() => setAdding(false)} />
    </Section>
  );
}

function OtherWays() {
  const { wallet } = useWallet();
  const [open, setOpen] = useState(false);
  const [invite, setInvite] = useState<string | null>(null);
  if (!wallet) return null;
  return (
    <Section title="Other ways" description="For a device that cannot scan: move two codes by hand.">
      <Button variant="ghost" size="sm" aria-expanded={open} onClick={() => setOpen(!open)}>
        {open ? 'Hide' : 'Show the copy and paste steps'}
      </Button>
      {open ? (
        <>
          <ol className="list-decimal space-y-1 pl-5 text-sm">
            <li>Show the invite below and copy it to the new device.</li>
            <li>On the new device, open this wallet at /devices#join and paste it.</li>
            <li>Bring the request code it shows back here, under Requests, and approve it.</li>
          </ol>
          {invite ? (
            <CodeBox code={invite} />
          ) : (
            <Button
              variant="secondary"
              onClick={() => setInvite(encodeInvite({ account: wallet.account, anchor: wallet.anchor }))}
            >
              Show invite
            </Button>
          )}
        </>
      ) : null}
    </Section>
  );
}

function Policy() {
  const { view } = useWallet();
  const [open, setOpen] = useState(false);
  const policy = view?.keystore?.policy ?? 'single_credential';
  const next = policy === 'two_credentials' ? 'single_credential' : 'two_credentials';
  return (
    <Section
      title="Two passkeys for everything"
      description={
        policy === 'two_credentials'
          ? 'On: every change and every payment needs two of your passkeys.'
          : 'Off: any one passkey approves changes. Removing devices, recovery settings and this setting already need two once you have two independent passkeys.'
      }
    >
      {open ? (
        <ChangePanel
          op={{ set_policy: { policy: next } }}
          label={next === 'two_credentials' ? 'Turn on' : 'Turn off'}
        />
      ) : (
        <Button variant="secondary" onClick={() => setOpen(true)}>
          {policy === 'two_credentials' ? 'Turn off' : 'Turn on'}
        </Button>
      )}
    </Section>
  );
}

/** On a new device: join an account with an invite from one of its devices. */
function Join() {
  const { net, setWallet } = useWallet();
  const [inviteText, setInviteText] = useState('');
  const [request, setRequest] = useState<{
    code: string;
    account: string;
    passkey: Passkey;
  } | null>(null);
  const { pending, error, setError, run } = useAction();

  /** Asks the account to link the new passkey: its key proves possession of itself. */
  async function finish(created: CreatedPasskey, invite: Invite) {
    if (!net) return;
    try {
      const { prf: _prf, registrationAuthenticatorData: _auth, ...passkey } = created;
      const code = await linkRequest(
        net.rpc,
        invite,
        keystoreCredential(passkey),
        signerOfCreated(created, false),
      );
      setRequest({ code, account: invite.account, passkey });
    } finally {
      created.prf.fill(0);
    }
  }

  if (request) {
    return (
      <Section
        title="Approve on your other device"
        description="Paste this request code into Requests on a device already on the account. Then come back here."
      >
        <CodeBox code={request.code} />
        {error ? <Notice tone="danger">{error}</Notice> : null}
        <Button
          pending={pending}
          onClick={() =>
            run(async () => {
              if (!net) return;
              const view = await new KeystoreClient(net.rpc).getKeystore(request.account);
              const linked = view.keystore?.credentials.some(
                (c) => c.credential_id.replace(/^0x/, '') === request.passkey.credentialId,
              );
              if (!view.on_chain || !view.keystore || !linked) {
                setError('Not linked yet. Approve the request on your other device first.');
                return;
              }
              setWallet({
                account: request.account,
                did: view.keystore.owner_did,
                passkey: request.passkey,
                anchor: null,
              });
              window.location.hash = '';
              window.location.reload();
            })
          }
        >
          It is approved
        </Button>
      </Section>
    );
  }

  return (
    <Section
      title="Add this device to your account"
      description="This device makes its own passkey. Nothing secret moves between devices."
    >
      <Field label="Invite from your other device">
        <Input
          value={inviteText}
          onChange={(e) => setInviteText(e.target.value)}
          placeholder="tzi1..."
        />
      </Field>
      {error ? <Notice tone="danger">{error}</Notice> : null}
      <Button
        pending={pending}
        disabled={!net || !inviteText.trim()}
        onClick={() =>
          run(async () => {
            if (!net) return;
            const invite = decodeInvite(inviteText);
            const created = await createPasskey({
              rpId: rpId(),
              rpName: WALLET_NAME,
              userName: WALLET_NAME,
              label: deviceLabel(),
            });
            await finish(created, invite);
          })
        }
      >
        Create a passkey here
      </Button>
    </Section>
  );
}
