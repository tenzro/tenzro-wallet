'use client';

import { Button, Input } from '@tenzro/ui';
import Link from 'next/link';
import { useState } from 'react';

import { Field, Notice, Section, useAction } from '@/components/ui';
import { useWallet } from '@/components/wallet-context';
import { createAccount, signIn } from '@/lib/account';
import { WALLET_NAME, rpId } from '@/lib/config';
import { deviceLabel } from '@/lib/device';

/** Create an account or sign in. `inPopup` keeps the other pages from replacing a waiting request. */
export function Welcome({ inPopup = false }: { inPopup?: boolean }) {
  const target = inPopup ? '_blank' : undefined;
  const { net, netError, setWallet } = useWallet();
  const [name, setName] = useState('');
  const create = useAction();
  const enter = useAction();

  return (
    <>
      <Section
        title="Create your account"
        description="One passkey on this device is all it takes. There is no seed phrase and nothing to write down."
      >
        <Field label="Your name" hint="Shown on the passkey prompt. It stays on your device.">
          <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="Alex" />
        </Field>
        {create.error ? <Notice tone="danger">{create.error}</Notice> : null}
        <Button
          width="full"
          pending={create.pending}
          disabled={!net || !name.trim() || enter.pending}
          onClick={() =>
            create.run(async () => {
              if (!net) return;
              const w = await createAccount(net.rpc, net.second, {
                rpId: rpId(),
                rpName: WALLET_NAME,
                name: name.trim(),
                deviceLabel: deviceLabel(),
              });
              setWallet(w);
            })
          }
        >
          Create with a passkey
        </Button>
        {create.pending ? (
          <p role="status" className="text-sm">
            Creating your wallet. This can take a minute or more. Keep this tab open.
          </p>
        ) : null}
      </Section>
      <Section title="Already have an account?">
        {enter.error ? <Notice tone="danger">{enter.error}</Notice> : null}
        <div className="flex flex-wrap gap-2">
          <Button
            variant="secondary"
            pending={enter.pending}
            disabled={!net || create.pending}
            onClick={() =>
              enter.run(async () => {
                if (!net) return;
                setWallet(await signIn(net.rpc, rpId()));
              })
            }
          >
            Sign in with a passkey
          </Button>
          <Button asChild variant="ghost">
            <Link href="/devices#join" target={target}>
              Add this device to my account
            </Link>
          </Button>
          <Button asChild variant="ghost">
            <Link href="/recover" target={target}>
              I lost my devices
            </Link>
          </Button>
        </div>
      </Section>
      {!net && !netError ? (
        <p role="status" className="text-sm">
          Connecting to the Tenzro network. The buttons work in a moment.
        </p>
      ) : null}
      {netError ? (
        <Notice tone="danger">{netError} Check your connection, then reload the page.</Notice>
      ) : null}
    </>
  );
}
