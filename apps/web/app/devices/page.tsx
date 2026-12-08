'use client';

import { Badge, Button } from '@tenzro/ui';
import { useEffect, useState } from 'react';

import { AddDevice } from '@/components/add-device';
import { ChangePanel } from '@/components/change-panel';
import { Notice, Section } from '@/components/ui';
import { useWallet } from '@/components/wallet-context';
import { isWaiting } from '@/lib/keystore';
import { remaining } from '@/lib/waits';

export default function Devices() {
  const { wallet, ready } = useWallet();
  useEffect(() => {
    // Earlier links to this page for a new device.
    if (window.location.hash === '#join' || (ready && !wallet)) window.location.replace('/pair');
  }, [ready, wallet]);
  if (!wallet) return null;
  return (
    <>
      <AddDevice />
      <DeviceList />
      <Policy />
    </>
  );
}

function DeviceList() {
  const { wallet, view, now } = useWallet();
  const [removing, setRemoving] = useState<string | null>(null);
  const credentials = view?.keystore?.credentials ?? [];
  if (!wallet) return null;
  return (
    <Section
      title="Devices"
      description="Every passkey here acts for the account. Each records the domain of the wallet that created it."
    >
      <ul className="divide-y divide-border-subtle">
        {credentials.map((c) => {
          const mine = c.credential_id.replace(/^0x/, '') === wallet.passkey.credentialId;
          const waiting = isWaiting(c, now);
          return (
            <li key={c.credential_id} className="space-y-3 py-3">
              <div className="flex items-start justify-between gap-3">
                <div className="space-y-1">
                  <p className="text-sm font-medium">{c.label || 'Passkey'}</p>
                  <p className="text-xs text-foreground-muted">
                    {c.rp_id}
                    {c.backup_state ? ' · synced' : ' · this device only'}
                  </p>
                  <div className="flex gap-1.5">
                    {mine ? <Badge>This device</Badge> : null}
                    {waiting ? (
                      <Badge variant="warning">
                        Counts as a root {remaining(c.counts_as_root_from_ms, now)}
                      </Badge>
                    ) : null}
                  </div>
                </div>
                {credentials.length > 1 && !mine ? (
                  <Button
                    size="sm"
                    variant={waiting ? 'danger' : 'ghost'}
                    onClick={() =>
                      setRemoving(removing === c.credential_id ? null : c.credential_id)
                    }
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
      </ul>
      {credentials.some((c) => isWaiting(c, now)) ? (
        <Notice tone="warning">
          A device linked while the account had fewer than two independent passkeys waits before it
          counts. If you did not add it, cancel it from any other device.
        </Notice>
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
