'use client';

import { Button, Input, formatAmount } from '@tenzro/ui';
import { useEffect, useState } from 'react';

import { Details } from '@/components/collapsible';
import { Field, Notice, download } from '@/components/ui';
import { useBook } from '@/components/use-book';
import { useWallet } from '@/components/wallet-context';
import { type Filter, type Row, type Source, deviceRows, filterRows, networkRows, toCsv, totals } from '@/lib/ledger';

const KINDS = ['money in', 'money out', 'network change', 'device', 'recovery', 'identity', 'wallet', 'agent', 'machine', 'approval'];

function Select({ label, value, onChange, options }: { label: string; value: string; onChange(v: string): void; options: [string, string][] }) {
  return (
    <Field label={label}>
      <select className="h-10 w-full min-w-0 rounded-sm border border-border-default bg-background px-2 text-sm" value={value} onChange={(e) => onChange(e.target.value)}>
        <option value="">All</option>
        {options.map(([v, t]) => (
          <option key={v} value={v}>
            {t}
          </option>
        ))}
      </select>
    </Field>
  );
}

export default function ActivityPage() {
  const { ready, wallet, net } = useWallet();
  const book = useBook();
  const [rows, setRows] = useState<Row[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [filter, setFilter] = useState<Filter>({});
  const [round, setRound] = useState(0);
  useEffect(() => {
    const id = new URLSearchParams(window.location.hash.slice(1)).get('identity');
    if (id) setFilter({ identity: id });
  }, []);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `round` asks again
  useEffect(() => {
    if (!net || !wallet) return;
    const sources: Source[] = [
      { account: wallet.account, name: 'Main' },
      ...book.wallets.map((w) => ({ account: w.account, name: w.name })),
      ...book.identities.flatMap((i) => i.wallets.map((w) => ({ account: w.account, name: w.name, identity: i.id, identityName: i.name }))),
    ];
    const local = deviceRows(new Map(book.identities.map((i) => [i.id, i.name])));
    let live = true;
    setFailed(false);
    networkRows(net.rpc, sources)
      .then((r) => live && setRows([...r, ...local]))
      .catch(() => {
        if (!live) return;
        setFailed(true);
        setRows(local);
      });
    return () => {
      live = false;
    };
  }, [net, wallet, book, round]);
  if (!ready) return null;
  if (!wallet) return <Notice>Sign in first.</Notice>;
  const shown = filterRows(rows ?? [], filter);
  const set = (k: keyof Filter) => (v: string) => setFilter({ ...filter, [k]: v });
  const wallets = [...new Set((rows ?? []).map((r) => r.wallet).filter(Boolean))];

  return (
    <>
      <h1 className="text-lg font-semibold">Activity</h1>
      <p className="text-sm text-foreground-muted">
        For you and everything you own. Network records come from the network; entries marked “this
        device” are your own approvals, kept here.
      </p>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 [&>*]:min-w-0">
        <Select label="Identity" value={filter.identity ?? ''} onChange={set('identity')} options={[['you', 'You'], ...book.identities.map((i): [string, string] => [i.id, i.name])]} />
        <Select label="Wallet" value={filter.wallet ?? ''} onChange={set('wallet')} options={wallets.map((w): [string, string] => [w, w])} />
        <Select label="Kind" value={filter.kind ?? ''} onChange={set('kind')} options={KINDS.map((k): [string, string] => [k, k])} />
        <Field label="Search">
          <Input value={filter.text ?? ''} onChange={(e) => set('text')(e.target.value)} />
        </Field>
        <Field label="From">
          <Input type="date" value={filter.from ?? ''} onChange={(e) => set('from')(e.target.value)} />
        </Field>
        <Field label="To">
          <Input type="date" value={filter.to ?? ''} onChange={(e) => set('to')(e.target.value)} />
        </Field>
      </div>
      <div className="flex flex-wrap gap-2">
        <Button size="sm" variant="secondary" disabled={!shown.length} onClick={() => download('wallet-activity.csv', toCsv(shown))}>
          Export CSV
        </Button>
        <Button size="sm" variant="secondary" disabled={!shown.length} onClick={() => download('wallet-activity.json', JSON.stringify(shown, null, 2))}>
          Export JSON
        </Button>
        <Button size="sm" variant="ghost" onClick={() => setRound((n) => n + 1)}>
          Refresh
        </Button>
      </div>
      {failed ? <Notice tone="danger">The network did not answer, so only this device’s entries show. Press Refresh.</Notice> : null}
      {totals(shown).map((t) => (
        <p key={t.wallet} className="text-sm">
          {t.wallet}: in {formatAmount(t.in)}, out {formatAmount(t.out)}, fees {formatAmount(t.fees)} TNZO
        </p>
      ))}
      {rows === null ? <p role="status">Reading the network…</p> : null}
      {rows && !shown.length ? <p className="text-sm">Nothing matches.</p> : null}
      <ul className="divide-y divide-border-subtle">
        {shown.slice(0, 200).map((r, n) => (
          <li key={`${r.record}-${r.at}-${n}`} className="py-3">
            <div className="flex items-start justify-between gap-3 text-sm">
              <span className="min-w-0 break-words">{r.what}</span>
              {r.amount !== '0' ? (
                <span className="shrink-0 tabular">
                  {r.amount.startsWith('-') ? '−' : '+'}
                  {formatAmount(BigInt(r.amount.replace('-', '')))} TNZO
                </span>
              ) : null}
            </div>
            <p className="text-xs text-foreground-muted">
              {r.at ? new Date(r.at).toLocaleString() : 'time not recorded'} · {r.who}
              {r.wallet ? ` · ${r.wallet}` : ''} · {r.source}
              {r.pending ? ' · pending' : ''}
            </p>
            {r.source === 'network' ? <Details rows={[['Network record', r.record]]} /> : null}
          </li>
        ))}
      </ul>
    </>
  );
}
