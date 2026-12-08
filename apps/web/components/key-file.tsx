'use client';

import { ACCOUNT_KEY_LABEL, compute, evaluatePrf } from '@tenzro/keys';
import { Button, Input } from '@tenzro/ui';
import { useState } from 'react';
import { KeystoreClient, type KeystoreOp } from 'tenzro-sdk';

import { fromHex, toHex } from '@/lib/bytes';
import { rpId } from '@/lib/config';
import { record } from '@/lib/journal';
import { approvalsNeeded, encodeRequest, networkSender, setRecoveryOp } from '@/lib/keystore';
import {
  type KeyFile,
  keyFileSigner,
  newRecoveryKey,
  pkcs8Pem,
  recoverySigner,
  sealKeyFile,
  strength,
  suggestPassphrase,
} from '@/lib/keyfile';
import { browserCredentials } from '@/lib/passkey';
import { postNotice } from '@/lib/relay';
import { approver, submit } from '@/lib/submit';

import { Qr } from './qr';
import { CodeBox, Field, Notice, Section, download, useAction } from './ui';
import { useWallet } from './wallet-context';

function Passphrase({ value, again, onChange, onAgain }: { value: string; again: string; onChange(v: string): void; onAgain(v: string): void }) {
  const [shown, setShown] = useState(false);
  const s = strength(value);
  return (
    <div className="space-y-2">
      <Field label="Passphrase" hint={value ? s.words : 'At least 12 characters. Several unrelated words work well.'}>
        <Input type={shown ? 'text' : 'password'} autoComplete="new-password" value={value} onChange={(e) => onChange(e.target.value)} />
      </Field>
      <Field label="The same passphrase again" hint={again && again !== value ? 'They differ.' : ''}>
        <Input type={shown ? 'text' : 'password'} autoComplete="new-password" value={again} onChange={(e) => onAgain(e.target.value)} />
      </Field>
      <div className="flex flex-wrap gap-2">
        <Button
          size="sm"
          variant="ghost"
          onClick={() => {
            const p = suggestPassphrase();
            onChange(p);
            onAgain('');
            setShown(true);
          }}
        >
          Suggest one
        </Button>
        <Button size="sm" variant="ghost" aria-pressed={shown} onClick={() => setShown(!shown)}>
          {shown ? 'Hide' : 'Show'}
        </Button>
      </div>
    </div>
  );
}

const WARNING = 'Anyone with the file and the passphrase controls this wallet. Tenzro Labs never sees either and cannot recover a lost passphrase.';

export function RecoveryKeyFile() {
  const { wallet, net, view, balance, now, refresh } = useWallet();
  const [open, setOpen] = useState(false);
  const [pass, setPass] = useState('');
  const [again, setAgain] = useState('');
  const [instant, setInstant] = useState(false);
  const [made, setMade] = useState<{ file: KeyFile; paper: string; state: 'approved' | 'held' | 'second'; request?: string } | null>(null);
  const { pending, error, run } = useAction();
  if (!wallet) return null;
  const ready = strength(pass).ok && pass === again;

  const create = () =>
    run(async () => {
      if (!net) throw new Error('Not connected to the network yet.');
      const { secret, publicKey } = await newRecoveryKey();
      try {
        const facts = { kind: 'recovery' as const, account: wallet.account, did: wallet.did, anchor: wallet.anchor, publicKey };
        const file = await sealKeyFile(facts, secret, pass);
        // The printed copy is small enough for one QR code: the key is derived again from the secret.
        const paper = JSON.stringify(await sealKeyFile({ ...facts, anchor: null, publicKey: '' }, secret, pass));
        const client = new KeystoreClient(net.rpc);
        const current = view?.keystore?.recovery_signers ?? [];
        const op: KeystoreOp = instant
          ? {
              add_credential: {
                credential: {
                  rp_id: rpId(),
                  credential_id: toHex(crypto.getRandomValues(new Uint8Array(32))),
                  public_key: publicKey,
                  aaguid: '0'.repeat(32),
                  backup_eligible: true,
                  backup_state: true,
                  counts_as_root_from_ms: 0,
                  label: `Recovery key file, ${new Date().toISOString().slice(0, 10)}`,
                },
              },
            }
          : setRecoveryOp([...current, recoverySigner(publicKey, rpId())], view?.keystore?.recovery_threshold || 1);
        let change = await client.prepare(wallet.account, op, wallet.anchor ?? undefined);
        if (instant) change = await client.prove(change, keyFileSigner(secret, publicKey));
        const signer = await approver(net.rpc, wallet);
        let result: { state: 'approved' | 'held' | 'second'; request?: string };
        if (view && approvalsNeeded(op, view, now) > 1) {
          result = { state: 'second', request: encodeRequest({ kind: 'approve', update: await client.approve(change, signer) }) };
        } else {
          result = await submit(net.rpc, networkSender(net.rpc), wallet, signer, change, balance ?? 0n, {
            what: 'Register your recovery key file',
            kind: 'recovery-key',
          });
        }
        download(`tenzro-recovery-key-${new Date().toISOString().slice(0, 10)}.json`, JSON.stringify(file));
        setMade({ file, paper, ...result });
        record('recovery', `Created a recovery key file${result.state === 'approved' ? '' : ', waiting to be registered'}.`);
        await postNotice('key-file');
        setPass('');
        setAgain('');
        await refresh();
      } finally {
        secret.fill(0);
      }
    });

  return (
    <div id="key-file">
      <Section
        title="Recovery key file"
        description="Optional. A key you keep yourself, so losing your phones and computers, or your passkey provider, does not lose the wallet."
      >
        {made ? (
          <>
            <Notice tone={made.state === 'approved' ? 'success' : 'warning'}>
              {made.state === 'approved'
                ? 'Saved to your downloads and registered on your account.'
                : made.state === 'held'
                  ? 'Saved to your downloads. It cannot recover anything until it is registered: your approval is kept and waits for a little TNZO for the network fee. Keep the file; nothing is lost.'
                  : 'Saved to your downloads. This wallet asks for two passkeys: paste this code under Requests on another device.'}
            </Notice>
            {made.request ? <CodeBox code={made.request} /> : null}
            <p className="text-sm">{WARNING} Keep the passphrase somewhere other than the file.</p>
            <div className="flex flex-wrap gap-2">
              <Button variant="secondary" onClick={() => download('tenzro-recovery-key.json', JSON.stringify(made.file))}>
                Download again
              </Button>
              <Button variant="secondary" onClick={() => window.print()}>
                Print a copy
              </Button>
              <Button variant="ghost" onClick={() => setMade(null)}>
                Done
              </Button>
            </div>
            <div className="print-sheet space-y-2">
              <p className="text-sm font-medium">Tenzro recovery key (encrypted). Created {made.file.created.slice(0, 10)}.</p>
              <p className="text-xs">Account {made.file.account}. Restore at wallet.tenzro.com/recover. Do not write the passphrase here.</p>
              <Qr value={made.paper} label="The encrypted recovery key" />
              <p className="break-all font-mono text-[9px]">{made.paper}</p>
            </div>
          </>
        ) : open ? (
          <>
            <Notice tone="warning">{WARNING}</Notice>
            <Passphrase value={pass} again={again} onChange={setPass} onAgain={setAgain} />
            <label className="flex cursor-pointer items-start gap-2 text-sm">
              <input type="checkbox" className="mt-1" checked={instant} onChange={(e) => setInstant(e.target.checked)} />
              <span>
                Let this file act at once, without a waiting period. Whoever holds it and the
                passphrase could change your wallet immediately, and you would have no time to stop
                them.
              </span>
            </label>
            {error ? <Notice tone="danger">{error}</Notice> : null}
            <div className="flex gap-2">
              <Button pending={pending} disabled={!ready} onClick={create}>
                Approve with passkey and download
              </Button>
              <Button variant="ghost" onClick={() => setOpen(false)}>
                Cancel
              </Button>
            </div>
            {pending ? <p role="status" className="text-sm">Encrypting and signing in your browser. This takes a moment.</p> : null}
          </>
        ) : (
          <>
            <p className="text-sm">
              By default, using it starts a recovery that waits and that any of your devices can
              cancel. It does not protect you if someone gets both the file and the passphrase and
              you miss the notice. To remove one, use the recovery signers list below.
            </p>
            <Button variant="secondary" onClick={() => setOpen(true)}>
              Create a recovery key file
            </Button>
          </>
        )}
      </Section>
    </div>
  );
}

/** The key the wallet signs with, for people who want to hold it. Off unless switched on. */
export function KeyExport() {
  const { wallet } = useWallet();
  const [on, setOn] = useState(false);
  const [pass, setPass] = useState('');
  const [again, setAgain] = useState('');
  const [pem, setPem] = useState<string | null>(null);
  const [wantPem, setWantPem] = useState(false);
  const [done, setDone] = useState(false);
  const { pending, error, run } = useAction();
  if (!wallet || wallet.fromKeyFile) return null;

  const exportKey = () =>
    run(async () => {
      // A fresh passkey approval, whatever is already open.
      const { prf } = await evaluatePrf(browserCredentials(), {
        rpId: wallet.passkey.rpId,
        credentialId: fromHex(wallet.passkey.credentialId),
      });
      try {
        const keys = await compute().publicKeys(prf.slice(), ACCOUNT_KEY_LABEL);
        if (toHex(keys.mlDsaPublicKey) !== wallet.passkey.publicKey) {
          throw new Error('That passkey does not make this wallet’s key.');
        }
        const file = await sealKeyFile(
          { kind: 'wallet', account: wallet.account, did: wallet.did, anchor: wallet.anchor, publicKey: wallet.passkey.publicKey, passkey: wallet.passkey },
          prf,
          pass,
        );
        download('tenzro-wallet-key.json', JSON.stringify(file));
        if (wantPem) setPem(pkcs8Pem(prf));
        setDone(true);
        setPass('');
        setAgain('');
        record('recovery', 'Exported this wallet’s key.');
        await postNotice('key-file');
      } finally {
        prf.fill(0);
      }
    });

  return (
    <Section title="Export this wallet’s key" description="Advanced, and off by default.">
      <label className="flex cursor-pointer items-start gap-2 text-sm">
        <input type="checkbox" className="mt-1" checked={on} onChange={(e) => setOn(e.target.checked)} />
        <span>
          Turn on key export. An exported key acts at once: no waiting period, no cancel, and it
          cannot be revoked. {WARNING}
        </span>
      </label>
      {on ? (
        <>
          <p className="text-sm">
            It also works today, before your wallet is written to the network: it signs you in on
            another computer with the file and passphrase.
          </p>
          <Passphrase value={pass} again={again} onChange={setPass} onAgain={setAgain} />
          <label className="flex cursor-pointer items-start gap-2 text-sm">
            <input type="checkbox" className="mt-1" checked={wantPem} onChange={(e) => setWantPem(e.target.checked)} />
            <span>Also show the signing key unencrypted, in the standard PKCS#8 form (ML-DSA-65).</span>
          </label>
          {error ? <Notice tone="danger">{error}</Notice> : null}
          <Button variant="danger" pending={pending} disabled={!strength(pass).ok || pass !== again} onClick={exportKey}>
            Approve with passkey and export
          </Button>
          {done ? <Notice tone="success">The encrypted key file is in your downloads.</Notice> : null}
          {pem ? <CodeBox code={pem} /> : null}
        </>
      ) : null}
    </Section>
  );
}
