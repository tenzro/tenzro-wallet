'use client';

import { Badge, Button, formatAmount } from '@tenzro/ui';
import Link from 'next/link';
import { useEffect, useState } from 'react';

import { Details, IdentityCard, OwnMark } from '@/components/collapsible';
import { AgentForm, LevelPicker, MachineForm, NewIdentity, WalletForm } from '@/components/identity-forms';
import { Modal } from '@/components/modal';
import { Notice, useAction } from '@/components/ui';
import { useBalances, useBook } from '@/components/use-book';
import { useWaiting } from '@/components/waiting';
import { useWallet } from '@/components/wallet-context';
import { revoke } from '@/lib/agents';
import { LEVELS, type Level } from '@/lib/autonomy';
import {
  type Assignment,
  type Identity,
  type LinkedWallet,
  approve,
  change,
  networkAgents,
  pauseOnNetwork,
} from '@/lib/identities';
import { record } from '@/lib/journal';

const TREE = `You (root identity)
└─ owns ─ an identity
          ├─ linked to ─ wallets
          └─ linked to ─ an agent or a machine`;

const money = (b: bigint | null | undefined) => (b === null || b === undefined ? '…' : `${formatAmount(b)} TNZO`);
const sum = (wallets: { account: string }[], balances: Record<string, bigint | null>) => {
  let total = 0n;
  for (const w of wallets) {
    const b = balances[w.account];
    if (b === null || b === undefined) return null;
    total += b;
  }
  return total;
};

export default function Identities() {
  const { ready, wallet, net, balance } = useWallet();
  const book = useBook();
  const waiting = useWaiting();
  const [adding, setAdding] = useState(false);
  const [walletOpen, setWalletOpen] = useState(false);
  const [chain, setChain] = useState<Awaited<ReturnType<typeof networkAgents>>>([]);
  const balances = useBalances([...book.wallets, ...book.identities.flatMap((i) => i.wallets)].map((w) => w.account));
  useEffect(() => {
    if (net && wallet) networkAgents(net.rpc, wallet.did).then(setChain).catch(() => setChain([]));
  }, [net, wallet]);
  if (!ready) return null;
  if (!wallet) return <Notice>Sign in first.</Notice>;

  const mine: LinkedWallet[] = [{ name: 'Main', account: wallet.account, salt: 0 }, ...book.wallets];
  const all = { ...balances, [wallet.account]: balance };
  const live = book.identities.filter((i) => !i.revoked);
  const known = new Set(live.flatMap((i) => i.links.map((l) => l.did)));
  const add = (
    <Button width="full" onClick={() => setAdding(true)}>
      New identity
    </Button>
  );

  return (
    <>
      <h1 className="text-lg font-semibold">Identities</h1>
      {add}
      <IdentityCard
        id="you"
        name="You"
        what="Root identity (person)"
        status={waiting.count ? `${waiting.count} waiting for you` : 'active'}
        total={money(sum(mine, all))}
        openByDefault
      >
        <Wallets wallets={mine} balances={all} />
        {walletOpen ? (
          <WalletForm onDone={() => setWalletOpen(false)} />
        ) : (
          <Button size="sm" variant="secondary" onClick={() => setWalletOpen(true)}>
            Add a wallet
          </Button>
        )}
        <p className="text-sm">
          Owns {live.length} identit{live.length === 1 ? 'y' : 'ies'}.{' '}
          <Link href="/activity" className="underline underline-offset-2">
            Activity
          </Link>
          {waiting.count ? (
            <>
              {' · '}
              <Link href="/requests" className="underline underline-offset-2">
                {waiting.count} waiting for you
              </Link>
            </>
          ) : null}
        </p>
        <Details rows={[['Identifier (DID)', wallet.did], ['Main address', wallet.account]]} />
      </IdentityCard>

      {live
        .filter((i) => !i.parent)
        .map((i) => (
          <OneIdentity key={i.id} identity={i} all={live} balances={balances} />
        ))}

      {chain
        .filter((a) => !known.has(a.did))
        .map((a) => (
          <NetworkAgent key={a.did} did={a.did} name={a.terms?.terms?.agent_name ?? 'Agent'} status={a.terms?.status ?? 'active'} />
        ))}

      {!live.length && !chain.length ? (
        <div className="space-y-2 rounded-sm border border-border-default p-4">
          <p className="text-sm">
            You own no other identity yet. Make one for each agent or machine, so it has its own
            wallet and limits.
          </p>
          <pre className="overflow-x-auto text-xs" aria-label="You own identities; each is linked to wallets and to agents or machines">
            {TREE}
          </pre>
        </div>
      ) : (
        add
      )}

      <p className="text-xs text-foreground-muted">
        Organisations: the network cannot yet register an organisation that owns identities. Today,
        identities here are owned by you.
      </p>
      <NewIdentity open={adding} onClose={() => setAdding(false)} identities={book.identities} />
    </>
  );
}

function Wallets({ wallets, balances, identity }: { wallets: LinkedWallet[]; balances: Record<string, bigint | null>; identity?: Identity }) {
  const { wallet } = useWallet();
  if (!wallet) return null;
  return (
    <ul className="divide-y divide-border-subtle" aria-label="Wallets">
      {wallets.map((w) => (
        <li key={w.account} className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm">
          <span className="min-w-0 break-words">
            {w.name} · <span className="tabular">{money(balances[w.account])}</span>
          </span>
          <span className="flex flex-wrap gap-1">
            {identity ? (
              <>
                <Button size="sm" variant="ghost" asChild>
                  <Link href={`/send#to=${w.account}`}>Top up</Link>
                </Button>
                <Button size="sm" variant="ghost" asChild>
                  <Link href={`/send#from=${w.account}&to=${wallet.account}`}>Drain back</Link>
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={async () => {
                    await approve(wallet, `Unlink the wallet "${w.name}" from "${identity.name}".`);
                    change(wallet.account, identity.id, (i) => ({ ...i, wallets: i.wallets.filter((x) => x.account !== w.account) }));
                    record('wallet', `Unlinked the wallet "${w.name}".`, identity.id);
                  }}
                >
                  Unlink
                </Button>
              </>
            ) : (
              <Button size="sm" variant="ghost" asChild>
                <Link href={`/send#from=${w.account}`}>Send</Link>
              </Button>
            )}
          </span>
        </li>
      ))}
    </ul>
  );
}

const STATUS: Record<Assignment['status'], string> = {
  waiting: 'waits for the network',
  active: 'active',
  paused: 'paused',
  revoked: 'revoked',
};

function OneIdentity({ identity, all, balances }: { identity: Identity; all: Identity[]; balances: Record<string, bigint | null> }) {
  const { wallet } = useWallet();
  const [doing, setDoing] = useState<'wallet' | 'agent' | 'machine' | null>(null);
  const [revoking, setRevoking] = useState(false);
  if (!wallet) return null;
  const links = identity.links.filter((l) => l.status !== 'revoked');
  const status = links.length ? STATUS[links[0]?.status ?? 'waiting'] : identity.wallets.length ? 'no agent or machine yet' : 'no wallet yet';
  const hasWallet = identity.wallets.length > 0;
  const children = all.filter((i) => i.parent === identity.id);

  const revokeAll = async () => {
    await approve(wallet, `Revoke the identity "${identity.name}" and everything under it.`);
    const under = new Set([identity.id, ...children.map((c) => c.id)]);
    for (const id of under) {
      change(wallet.account, id, (i) => ({ ...i, revoked: true, links: i.links.map((l) => ({ ...l, status: 'revoked' })) }));
    }
    record('identity', `Revoked the identity "${identity.name}".`, identity.id);
  };

  return (
    <IdentityCard
      id={identity.id}
      name={identity.name}
      what={`${links[0]?.type ?? identity.purpose} · owned by you`}
      status={status}
      total={money(sum(identity.wallets, balances))}
      marks={links.some((l) => l.policy.level === 'own') ? <OwnMark /> : undefined}
    >
      <p className="text-sm font-medium">Linked wallets</p>
      {hasWallet ? <Wallets wallets={identity.wallets} balances={balances} identity={identity} /> : <p className="text-sm">None yet. Next: add a wallet.</p>}
      {doing === 'wallet' ? (
        <WalletForm identity={identity} onDone={() => setDoing(null)} />
      ) : (
        <Button size="sm" variant="secondary" onClick={() => setDoing('wallet')}>
          Add a wallet
        </Button>
      )}

      <p className="text-sm font-medium">Linked agents and machines</p>
      {links.map((l) => (
        <LinkRow key={`${l.type}-${l.name}`} identity={identity} link={l} />
      ))}
      <div className="grid grid-cols-2 gap-2">
        <Button variant="secondary" disabled={!hasWallet} aria-describedby={hasWallet ? undefined : `need-${identity.id}`} onClick={() => setDoing('agent')}>
          Create an agent
        </Button>
        <Button variant="secondary" disabled={!hasWallet} aria-describedby={hasWallet ? undefined : `need-${identity.id}`} onClick={() => setDoing('machine')}>
          Add a machine
        </Button>
      </div>
      {hasWallet ? null : (
        <p id={`need-${identity.id}`} className="text-xs text-foreground-muted">
          Link a wallet first: an agent or machine spends only from a wallet.
        </p>
      )}
      <Modal open={doing === 'agent'} onClose={() => setDoing(null)} title="Create an agent">
        <AgentForm identity={identity} onDone={() => setDoing(null)} />
      </Modal>
      <Modal open={doing === 'machine'} onClose={() => setDoing(null)} title="Add a machine">
        {doing === 'machine' ? <MachineForm identity={identity} onDone={() => setDoing(null)} /> : null}
      </Modal>

      {children.map((c) => (
        <OneIdentity key={c.id} identity={c} all={all} balances={balances} />
      ))}

      <div className="flex flex-wrap gap-2">
        <Button size="sm" variant="ghost" asChild>
          <Link href={`/activity#identity=${identity.id}`}>Activity</Link>
        </Button>
        {revoking ? (
          <>
            <Button size="sm" variant="danger" onClick={revokeAll}>
              Revoke it and everything under it
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setRevoking(false)}>
              Keep
            </Button>
          </>
        ) : (
          <Button size="sm" variant="ghost" onClick={() => setRevoking(true)}>
            Revoke identity
          </Button>
        )}
      </div>
      <Details rows={identity.wallets.map((w): [string, string] => [`${w.name} address`, w.account])} />
    </IdentityCard>
  );
}

function LinkRow({ identity, link }: { identity: Identity; link: Assignment }) {
  const { wallet, net } = useWallet();
  const [editing, setEditing] = useState(false);
  const [level, setLevel] = useState<Level>(link.policy.level);
  const [confirmed, setConfirmed] = useState(false);
  const { pending, error, run } = useAction();
  if (!wallet) return null;
  const set = (f: (l: Assignment) => Assignment) =>
    change(wallet.account, identity.id, (i) => ({ ...i, links: i.links.map((l) => (l === link || (l.name === link.name && l.type === link.type) ? f(l) : l)) }));
  const p = link.policy;

  const pause = () =>
    run(async () => {
      const paused = link.status === 'paused';
      if (link.did && net) await pauseOnNetwork(net.rpc, wallet, link.did, paused ? Date.now() + 1000 : null);
      set((l) => ({ ...l, status: paused ? (l.did ? 'active' : 'waiting') : 'paused' }));
      record(link.type, `${paused ? 'Resumed' : 'Paused'} "${link.name}".`, identity.id);
    });
  const remove = () =>
    run(async () => {
      if (link.did && net) await revoke(net.rpc, wallet, link.did);
      else await approve(wallet, `Unlink "${link.name}" from "${identity.name}".`);
      set((l) => ({ ...l, status: 'revoked' }));
      record(link.type, `Unlinked "${link.name}".`, identity.id);
    });

  return (
    <div className="space-y-2 rounded-sm border border-border-subtle p-3">
      <div className="flex flex-wrap items-center gap-2">
        <p className="min-w-0 break-words text-sm font-medium">{link.name}</p>
        <Badge>{link.type}</Badge>
        <Badge variant={p.level === 'own' ? 'warning' : 'default'}>{LEVELS[p.level].name}</Badge>
      </div>
      <p className="text-xs text-foreground-muted">
        {STATUS[link.status]} · {p.level === 'own' ? 'up to its wallet' : `$${p.scope.perAction} at once, $${p.scope.perDay} a day`} ·{' '}
        {p.scope.uses === 'models' ? 'models only' : 'may pay'} · until {new Date(p.expiresAt).toLocaleDateString()} · last used: never
      </p>
      {link.waitsFor ? <p className="text-xs">{link.waitsFor}</p> : null}
      {editing ? (
        <div className="space-y-2">
          <LevelPicker level={level} onLevel={setLevel} confirmed={confirmed} onConfirmed={setConfirmed} walletName={identity.wallets[0]?.name ?? 'its wallet'} />
          {link.did ? (
            <Notice tone="warning">This agent is on the network. To change what the network enforces, revoke it and create it again.</Notice>
          ) : null}
          <Button
            size="sm"
            pending={pending}
            disabled={Boolean(link.did) || (level === 'own' && !confirmed)}
            onClick={() =>
              run(async () => {
                await approve(wallet, `Set "${link.name}" to "${LEVELS[level].name}".`);
                set((l) => ({ ...l, policy: { ...l.policy, level } }));
                setEditing(false);
              })
            }
          >
            Approve with passkey
          </Button>
        </div>
      ) : null}
      {error ? <Notice tone="danger">{error}</Notice> : null}
      <div className="flex flex-wrap gap-1">
        <Button size="sm" variant="ghost" pending={pending} onClick={pause}>
          {link.status === 'paused' ? 'Resume' : 'Pause'}
        </Button>
        <Button size="sm" variant="ghost" onClick={() => setEditing(!editing)}>
          Change level
        </Button>
        <Button size="sm" variant="ghost" onClick={remove}>
          Unlink
        </Button>
      </div>
    </div>
  );
}

function NetworkAgent({ did, name, status }: { did: string; name: string; status: string }) {
  const { wallet, net } = useWallet();
  const { pending, error, run } = useAction();
  if (!wallet) return null;
  return (
    <IdentityCard id={did} name={name} what="agent · owned by you" status={status} total="">
      <p className="text-sm">On the network under your approval.</p>
      {error ? <Notice tone="danger">{error}</Notice> : null}
      <div className="flex gap-2">
        <Button size="sm" variant="ghost" pending={pending} onClick={() => run(async () => net && pauseOnNetwork(net.rpc, wallet, did, null))}>
          Pause
        </Button>
        <Button size="sm" variant="ghost" pending={pending} onClick={() => run(async () => net && revoke(net.rpc, wallet, did))}>
          Revoke
        </Button>
      </div>
      <Details rows={[['Identifier (DID)', did]]} />
    </IdentityCard>
  );
}
