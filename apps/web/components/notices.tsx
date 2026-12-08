'use client';

import { Button } from '@tenzro/ui';
import Link from 'next/link';
import { useEffect, useState } from 'react';

import { drop, loadHeld } from '@/lib/held';
import { record } from '@/lib/journal';
import { type Notice as Told, channelSecret, postNotice, readNotices, relayFetch } from '@/lib/relay';

import { Notice } from './ui';
import { useWallet } from './wallet-context';

const SEEN = 'wallet.notices-seen';

const WORDS: Record<string, string> = {
  asked: 'A new device asked to join your wallet.',
  added: 'A new device was added to your wallet.',
  held: 'A new device was approved. It is not on the network yet.',
  'recovery-asked': 'Someone asked to start a recovery by email.',
  'recovery-started': 'A recovery of your wallet was started.',
  'email-change': 'Your recovery email is set to change.',
};

/** What every signed-in device hears at once, with "This was not me". */
export function Notices() {
  const { wallet } = useWallet();
  const [list, setList] = useState<Told[]>([]);
  const account = wallet?.account;

  useEffect(() => {
    if (!account) return;
    const stop = new AbortController();
    let since = Number(localStorage.getItem(SEEN) ?? Date.now() - 3_600_000);
    let wait = false;
    (async () => {
      while (!stop.signal.aborted) {
        try {
          const got = await readNotices(since, wait, stop.signal);
          wait = true;
          for (const n of got) {
            since = Math.max(since, n.at);
            if (n.type === 'not-me' && n.ref) {
              // Another device refused it: a held approval for that passkey is dropped.
              for (const h of loadHeld(account)) {
                if (h.kind === 'add-device') drop(h.id);
              }
            }
          }
          const worth = got.filter((n) => WORDS[n.type]);
          if (worth.length) setList((l) => [...l, ...worth].slice(-3));
        } catch {
          if (stop.signal.aborted) return;
          // A host without a relay, or offline: ask again much later.
          await new Promise((r) => setTimeout(r, 120_000));
        }
      }
    })();
    return () => stop.abort();
  }, [account]);

  if (!list.length) return null;
  const done = (n: Told) => {
    localStorage.setItem(SEEN, String(n.at));
    setList((l) => l.filter((x) => x.id !== n.id));
  };
  const notMe = async (n: Told) => {
    if (n.type === 'asked' && n.ref) {
      await relayFetch(`link/${n.ref}/cancel`, { channel: channelSecret() }).catch(() => undefined);
    }
    if (n.type === 'held') await postNotice('not-me', n.ref);
    if (n.type === 'recovery-asked' || n.type === 'email-change') {
      await relayFetch('email/cancel', { channel: channelSecret() }).catch(() => undefined);
    }
    record('approval', `Said "this was not me": ${WORDS[n.type]}`);
    done(n);
  };

  return (
    <div className="mb-6 space-y-3">
      {list.map((n) => (
        <Notice key={n.id} tone="warning">
          <p className="font-medium">{WORDS[n.type]}</p>
          <div className="mt-2 flex flex-wrap gap-2">
            <Button size="sm" variant="danger" onClick={() => notMe(n)}>
              This was not me
            </Button>
            <Button size="sm" variant="secondary" onClick={() => done(n)}>
              It was me
            </Button>
            {n.type === 'added' || n.type === 'recovery-started' ? (
              <Button size="sm" variant="ghost" asChild>
                <Link href={n.type === 'added' ? '/devices' : '/requests'}>
                  {n.type === 'added' ? 'Remove it in Devices' : 'Cancel it in Requests'}
                </Link>
              </Button>
            ) : null}
          </div>
        </Notice>
      ))}
    </div>
  );
}
