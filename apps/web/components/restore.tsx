'use client';

import { ACCOUNT_KEY_LABEL, compute } from '@tenzro/keys';
import { Button, Input } from '@tenzro/ui';
import { useEffect, useState } from 'react';
import { KeystoreClient } from 'tenzro-sdk';

import { remember } from '@/lib/vault';
import { holdKey } from '@/lib/account';
import { toHex } from '@/lib/bytes';
import { SPONSOR_URL, WALLET_NAME, rpId } from '@/lib/config';
import { deviceLabel } from '@/lib/device';
import { type ChangeRequest, encodeRequest, networkSender } from '@/lib/keystore';
import { type KeyFile, keyFileSigner, openKeyFile, parseKeyFile } from '@/lib/keyfile';
import { type Passkey, createPasskey, keystoreCredential, signerOfCreated } from '@/lib/passkey';
import { relayFetch } from '@/lib/relay';

import { CodeBox, Field, Notice, Section, useAction } from './ui';
import { useWallet } from './wallet-context';

const bare = (h: string) => h.replace(/^0x/, '').toLowerCase();

/** "I lost my devices": choose the file, type the passphrase. */
export function WithKeyFile({ onStarted }: { onStarted(account: string, passkey: Passkey): void }) {
  const { net, setWallet } = useWallet();
  const [text, setText] = useState('');
  const [pass, setPass] = useState('');
  const [open, setOpen] = useState(false);
  const [waiting, setWaiting] = useState<{ code: string; account: string; passkey: Passkey } | null>(null);
  const { pending, error, run } = useAction();

  const restore = () =>
    run(async () => {
      if (!net) throw new Error('Not connected to the network yet.');
      const file: KeyFile = parseKeyFile(text);
      const secret = await openKeyFile(file, pass);
      try {
        const publicKey = toHex((await compute().publicKeys(secret.slice(), ACCOUNT_KEY_LABEL)).mlDsaPublicKey);
        if (file.publicKey && bare(file.publicKey) !== publicKey) throw new Error('This key file is damaged.');
        if (file.kind === 'wallet' && file.passkey) {
          if (bare(file.passkey.publicKey) !== publicKey) throw new Error('This key file is damaged.');
          holdKey(file.passkey.publicKey, secret);
          await remember(file.passkey.credentialId, secret.slice());
          setWallet({ account: file.account, did: file.did, passkey: file.passkey, anchor: file.anchor, fromKeyFile: true });
          return;
        }
        const client = new KeystoreClient(net.rpc);
        const view = await client.getKeystore(file.account);
        const record = view.on_chain ? view.keystore : null;
        const instant = record?.credentials.some((c) => bare(c.public_key) === publicKey);
        const signer = record?.recovery_signers.some((s) => bare(s.public_key) === publicKey);
        if (!record || (!instant && !signer)) {
          throw new Error('The network does not list this key file for that account. It was never registered, or it was removed.');
        }
        const created = await createPasskey({ rpId: rpId(), rpName: WALLET_NAME, userName: WALLET_NAME, label: deviceLabel() });
        const { prf: _p, registrationAuthenticatorData: _a, ...passkey } = created;
        const credential = keystoreCredential(passkey);
        let update = await client.prepare(file.account, instant ? { add_credential: { credential } } : { start_recovery: { credential } });
        update = await client.prove(update, signerOfCreated(created, false));
        created.prf.fill(0);
        const key = keyFileSigner(secret, publicKey);
        update = instant ? await client.approve(update, key) : await client.approveRecovery(update, key);
        const request: ChangeRequest = { kind: 'send', update };
        const sent = SPONSOR_URL
          ? await networkSender(net.rpc).sponsored(update).then(() => true, () => false)
          : false;
        if (sent) onStarted(file.account, passkey);
        else setWaiting({ code: encodeRequest(request), account: file.account, passkey });
      } finally {
        secret.fill(0);
        setPass('');
      }
    });

  return (
    <Section title="Use my recovery key file" description="The file and its passphrase stay in this browser.">
      {waiting ? (
        <>
          <Notice tone="warning">
            Signed. Someone with a wallet must send it: have them paste this code under Requests.
            The 48 hour wait starts when it is sent. Nothing is lost if this takes a while.
          </Notice>
          <CodeBox code={waiting.code} />
          <Button onClick={() => onStarted(waiting.account, waiting.passkey)}>It was sent</Button>
        </>
      ) : open ? (
        <>
          <Field label="Key file">
            <input
              type="file"
              accept="application/json,.json"
              className="block w-full text-sm"
              onChange={(e) => e.target.files?.[0]?.text().then(setText)}
            />
          </Field>
          <Field label="Or paste the text of a printed copy">
            <Input value={text} onChange={(e) => setText(e.target.value)} />
          </Field>
          <Field label="Passphrase">
            <Input type="password" value={pass} onChange={(e) => setPass(e.target.value)} />
          </Field>
          {error ? <Notice tone="danger">{error}</Notice> : null}
          <Button pending={pending} disabled={!net || !text || !pass} onClick={restore}>
            Open and recover
          </Button>
        </>
      ) : (
        <Button onClick={() => setOpen(true)}>Use my recovery key file</Button>
      )}
    </Section>
  );
}

/** One way to START: the mailed link only says which account. */
export function ByEmail({ onAccount }: { onAccount(account: string): void }) {
  const [email, setEmail] = useState('');
  const [said, setSaid] = useState<string | null>(null);
  const { pending, error, setError, run } = useAction();
  useEffect(() => {
    const token = new URLSearchParams(window.location.hash.slice(1)).get('recover');
    if (!token) return;
    window.history.replaceState(null, '', window.location.pathname);
    relayFetch<{ record: { account: string } }>('email/open', { token })
      .then((r) => {
        onAccount(r.record.account);
        setSaid('Your account is filled in below. The link alone gives no control: continue with your recovery key file or code.');
      })
      .catch((e: Error) => setError(e.message));
  }, [onAccount, setError]);
  return (
    <Section title="Find my account by email" description="If you added a recovery email, we send it a link that names your account.">
      <Field label="Email address">
        <Input type="email" value={email} onChange={(e) => setEmail(e.target.value)} />
      </Field>
      {said ? <Notice tone="success">{said}</Notice> : null}
      {error ? <Notice tone="danger">{error}</Notice> : null}
      <Button
        variant="secondary"
        pending={pending}
        disabled={!email.includes('@')}
        onClick={() =>
          run(async () => {
            await relayFetch('email/recover', { email });
            setSaid('If that address is on a wallet, a link is on its way.');
          })
        }
      >
        Send the link
      </Button>
    </Section>
  );
}
