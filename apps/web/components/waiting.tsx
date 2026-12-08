'use client';

import { Button } from '@tenzro/ui';
import Link from 'next/link';

import { signerOf } from '@/lib/account';
import { heldState } from '@/lib/autonomy';
import { resolveHeld } from '@/lib/identities';
import { change, networkSender } from '@/lib/keystore';
import { remaining } from '@/lib/waits';

import { HeldList, useHeld } from './held-list';
import { Notice, useAction } from './ui';
import { useBook } from './use-book';
import { useWallet } from './wallet-context';

/** Everything anywhere under the root that needs the person. */
export function useWaiting() {
  const { view, now } = useWallet();
  const held = useHeld();
  const book = useBook();
  const actions = book.held.filter((h) => heldState(h, now) === 'waiting');
  const recovery = view?.keystore?.pending_recovery ?? null;
  const drafts = book.identities.flatMap((i) =>
    i.revoked ? [] : i.links.filter((l) => l.status === 'waiting').map((l) => ({ identity: i, link: l })),
  );
  return { held, actions, recovery, drafts, book, count: held.length + actions.length + (recovery ? 1 : 0) };
}

export function Waiting() {
  const { wallet, net, balance, now, refresh } = useWallet();
  const { actions, recovery, drafts, book, count } = useWaiting();
  const { pending, error, run } = useAction();
  if (!wallet) return null;
  return (
    <div className="space-y-3">
      <h1 className="text-lg font-semibold">Requests</h1>
      {count === 0 ? <p className="text-sm">Nothing is waiting for you.</p> : null}
      {recovery ? (
        <Notice tone="danger">
          <p>
            A recovery would add “{recovery.credential.label}” and can complete {remaining(recovery.ready_at_ms, now)}.
          </p>
          <Button
            size="sm"
            variant="danger"
            pending={pending}
            onClick={() =>
              run(async () => {
                if (!net) return;
                await change(net.rpc, networkSender(net.rpc), wallet, signerOf(wallet), 'cancel_recovery', balance ?? 0n);
                await refresh();
              })
            }
          >
            Cancel recovery
          </Button>
        </Notice>
      ) : null}
      <HeldList />
      {actions.map((h) => (
        <Notice key={h.id} tone="warning">
          <p>
            {book.identities.find((i) => i.id === h.identity)?.name ?? 'An identity'} asks to {h.action.kind} ${h.action.amount}. {h.why}
          </p>
          <div className="mt-2 flex gap-2">
            <Button size="sm" onClick={() => run(async () => resolveHeld(wallet.account, h.id, true))}>
              Approve
            </Button>
            <Button size="sm" variant="ghost" onClick={() => run(async () => resolveHeld(wallet.account, h.id, false))}>
              Refuse
            </Button>
          </div>
        </Notice>
      ))}
      {error ? <Notice tone="danger">{error}</Notice> : null}
      {drafts.length ? (
        <div className="space-y-1">
          <p className="text-sm font-medium">Waiting for the network, nothing for you to do</p>
          <ul className="text-sm">
            {drafts.map(({ identity, link }) => (
              <li key={`${identity.id}-${link.name}`}>
                {link.type} “{link.name}” under <Link href="/identities" className="underline">{identity.name}</Link>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </div>
  );
}
