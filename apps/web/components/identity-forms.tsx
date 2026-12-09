'use client';

import { Button, Input } from '@tenzro/ui';
import { useEffect, useRef, useState } from 'react';
import type { AgentTerms } from 'tenzro-sdk';

import { delegate } from '@/lib/agents';
import { LEVELS, type Level, type Policy, networkScope } from '@/lib/autonomy';
import { isAccount, toHex } from '@/lib/bytes';
import { type Identity, LEVEL_ORDER, agentNodes, approve, change, createIdentity, linkWallet } from '@/lib/identities';
import { record } from '@/lib/journal';
import { readable } from '@/lib/readable';
import {
  answerLink,
  cancelLink,
  followLink,
  linkKeys,
  newCode,
  openLink,
  randomHex,
  seal,
  showCode,
  unseal,
} from '@/lib/relay';

import { Modal } from './modal';
import { CodeBox, Field, Notice, useAction } from './ui';
import { useWallet } from './wallet-context';

export function Choice<T extends string>({
  label,
  name,
  value,
  options,
  onChange,
}: {
  label: string;
  name: string;
  value: T;
  options: [NoInfer<T>, string, string?][];
  onChange(v: NoInfer<T>): void;
}) {
  return (
    <fieldset className="space-y-2">
      <legend className="text-sm font-medium">{label}</legend>
      {options.map(([v, text, hint]) => (
        <label key={v} className="flex cursor-pointer items-start gap-2 text-sm">
          <input type="radio" name={name} className="mt-1" checked={value === v} onChange={() => onChange(v)} />
          <span>
            {text}
            {hint ? <span className="block text-xs text-foreground-muted">{hint}</span> : null}
          </span>
        </label>
      ))}
    </fieldset>
  );
}

/** The autonomy control. "On its own" cannot be chosen without confirming the warning. */
export function LevelPicker({
  level,
  onLevel,
  confirmed,
  onConfirmed,
  walletName,
}: {
  level: Level;
  onLevel(l: Level): void;
  confirmed: boolean;
  onConfirmed(v: boolean): void;
  walletName: string;
}) {
  const { view } = useWallet();
  const twoKeys = view?.keystore?.policy === 'two_credentials';
  return (
    <div className="space-y-2">
      <Choice
        label="How much on its own"
        name="level"
        value={level}
        options={LEVEL_ORDER.map((l) => [l, LEVELS[l].name, `${LEVELS[l].says} ${LEVELS[l].protects}`])}
        onChange={(l) => {
          onConfirmed(false);
          onLevel(l);
        }}
      />
      {level === 'own' ? (
        <Notice tone="danger">
          <label className="flex cursor-pointer items-start gap-2">
            <input type="checkbox" className="mt-1" checked={confirmed} disabled={twoKeys} onChange={(e) => onConfirmed(e.target.checked)} />
            <span>
              It can spend everything in {walletName} and act without asking. You are responsible for
              what it does.
            </span>
          </label>
          {twoKeys ? (
            <p>Your wallet asks for two passkeys, and this screen cannot collect the second yet.</p>
          ) : null}
        </Notice>
      ) : null}
    </div>
  );
}

const DAYS: [string, string][] = [
  ['7', '7 days'],
  ['30', '30 days'],
  ['90', '90 days (the longest the network keeps limits without renewal)'],
];

export function AgentForm({ identity, onDone }: { identity: Identity; onDone(): void }) {
  const { wallet, net } = useWallet();
  const [name, setName] = useState(identity.name);
  const [uses, setUses] = useState<'models' | 'pay'>('models');
  const [perDay, setPerDay] = useState('5');
  const [perAction, setPerAction] = useState('1');
  const [days, setDays] = useState('30');
  const [level, setLevel] = useState<Level>('limits');
  const [confirmed, setConfirmed] = useState(false);
  const [advanced, setAdvanced] = useState(false);
  const [payees, setPayees] = useState('');
  const [node, setNode] = useState('');
  const [operator, setOperator] = useState('');
  const { pending, error, run } = useAction();
  if (!wallet) return null;
  const walletName = identity.wallets[0]?.name ?? 'its wallet';

  const submit = () =>
    run(async () => {
      if (!net) throw new Error('Not connected to the network yet.');
      const day = Number(perDay);
      const one = Number(perAction);
      if (!name.trim()) throw new Error('Name the agent.');
      if (!(day > 0) || !(one > 0) || one > day) {
        throw new Error('Set limits above zero, with one payment no larger than a day.');
      }
      const list = payees.split(/[\s,]+/).filter(Boolean).map((p) => p.toLowerCase());
      const bad = list.find((p) => !isAccount(p));
      if (bad) throw new Error(`Not an account: ${bad}`);
      const policy: Policy = {
        level,
        scope: { uses, perAction: one, perDay: day, payees: list },
        expiresAt: Date.now() + Number(days) * 86_400_000,
        keepGuard: true,
      };
      const nodes = node && operator ? [{ machine_did: node.trim(), operator_did: operator.trim() }] : await agentNodes(net.rpc);
      let link: Identity['links'][number];
      if (nodes.length) {
        const terms: AgentTerms = {
          controller_did: wallet.did,
          agent_name: name.trim(),
          delegation_scope: networkScope(policy),
          serving_nodes: nodes.slice(0, 1),
          min_distinct_operators: 1,
          expires_at_ms: policy.expiresAt,
        };
        const made = (await delegate(net.rpc, wallet, terms)) as { agent_did?: string; did?: string };
        link = { type: 'agent', name: name.trim(), policy, status: 'active', did: made.agent_did ?? made.did ?? '' };
      } else {
        await approve(wallet, `Link the agent "${name.trim()}" (${LEVELS[level].name}) to the identity "${identity.name}".`);
        link = {
          type: 'agent',
          name: name.trim(),
          policy,
          status: 'waiting',
          waitsFor: 'No node on the network runs agents yet. Your settings and approval are saved; nothing was spent.',
        };
      }
      change(wallet.account, identity.id, (i) => ({ ...i, links: [...i.links, link] }));
      record('agent', `Linked the agent "${link.name}"${link.status === 'waiting' ? ', waiting for the network' : ''}.`, identity.id);
      onDone();
    });

  return (
    <div className="space-y-4">
      <Field label="Agent name">
        <Input value={name} onChange={(e) => setName(e.target.value)} />
      </Field>
      <Choice
        label="What it is for"
        name="uses"
        value={uses}
        options={[
          ['models', 'Only call models'],
          ['pay', 'It may also pay'],
        ]}
        onChange={setUses}
      />
      <div className="grid grid-cols-2 gap-3">
        <Field label="Most per day ($)">
          <Input value={perDay} inputMode="decimal" onChange={(e) => setPerDay(e.target.value)} />
        </Field>
        <Field label="Most at once ($)">
          <Input value={perAction} inputMode="decimal" onChange={(e) => setPerAction(e.target.value)} />
        </Field>
      </div>
      <Choice label="How long" name="days" value={days} options={DAYS} onChange={setDays} />
      <LevelPicker level={level} onLevel={setLevel} confirmed={confirmed} onConfirmed={setConfirmed} walletName={walletName} />
      <Button size="sm" variant="ghost" aria-expanded={advanced} onClick={() => setAdvanced(!advanced)}>
        Advanced
      </Button>
      {advanced ? (
        <div className="space-y-3">
          <Field label="May pay only these accounts" hint="Empty: any account.">
            <Input value={payees} onChange={(e) => setPayees(e.target.value)} />
          </Field>
          <Field label="Serving node (machine DID)" hint="Empty: the wallet picks one.">
            <Input value={node} onChange={(e) => setNode(e.target.value)} />
          </Field>
          <Field label="Its operator (DID)">
            <Input value={operator} onChange={(e) => setOperator(e.target.value)} />
          </Field>
        </div>
      ) : null}
      {error ? <Notice tone="danger">{error}</Notice> : null}
      <Button pending={pending} disabled={level === 'own' && !confirmed} onClick={submit}>
        Approve with passkey
      </Button>
    </div>
  );
}

interface MachineAsk {
  machine: string;
  publicKey: string;
}

const numberFor = async (publicKey: string, code: string) => {
  const d = toHex(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`${publicKey}|${code}`)));
  const n = String(Number.parseInt(d.slice(0, 12), 16) % 1_000_000).padStart(6, '0');
  return `${n.slice(0, 3)} ${n.slice(3)}`;
};

/** The machine runs one command; its owner approves the key it shows. */
export function MachineForm({ identity, onDone }: { identity: Identity; onDone(): void }) {
  const { wallet } = useWallet();
  const [code, setCode] = useState<string | null>(null);
  const [asked, setAsked] = useState<(MachineAsk & { number: string }) | null>(null);
  const [level, setLevel] = useState<Level>('limits');
  const [confirmed, setConfirmed] = useState(false);
  const [round, setRound] = useState(0);
  const [over, setOver] = useState<string | null>(null);
  const live = useRef<{ id: string; token: string; key: CryptoKey; done: boolean } | null>(null);
  const { pending, error, run } = useAction();

  // biome-ignore lint/correctness/useExhaustiveDependencies: one code per round
  useEffect(() => {
    if (!wallet) return;
    const stop = new AbortController();
    setOver(null);
    setAsked(null);
    (async () => {
      const c = newCode();
      const { id, key } = await linkKeys(c);
      const token = randomHex();
      // No channel: a machine is not a new device of the wallet.
      await openLink(id, await seal(key, { kind: 'machine' }), token, '');
      live.current = { id, token, key, done: false };
      setCode(c);
      await followLink(id, stop.signal, async (view) => {
        if (view.state === 'cancelled') setOver('The machine cancelled.');
        if (view.state !== 'asked' || !view.request) return;
        const ask = await unseal<MachineAsk>(key, view.request);
        setAsked({ ...ask, number: await numberFor(ask.publicKey, c) });
      });
    })().catch((e: unknown) => {
      if (!stop.signal.aborted) setOver(readable(e));
    });
    return () => {
      stop.abort();
      const l = live.current;
      if (l && !l.done) void cancelLink(l.id, l.token);
    };
  }, [round]);

  if (!wallet) return null;
  const command = code
    ? `curl -sO ${window.location.origin}/join-machine.mjs && node join-machine.mjs ${showCode(code)}${window.location.host === 'wallet.tenzro.com' ? '' : ` ${window.location.origin}`}`
    : '';

  const accept = () =>
    run(async () => {
      const l = live.current;
      if (!asked || !l) return;
      await approve(wallet, `I own the machine "${asked.machine}" with key ${asked.publicKey}, under "${identity.name}".`);
      await answerLink(l.id, 'approved', l.token);
      l.done = true;
      const policy: Policy = {
        level,
        scope: { uses: 'pay', perAction: 1, perDay: 5, payees: [] },
        expiresAt: Date.now() + 90 * 86_400_000,
        keepGuard: true,
      };
      change(wallet.account, identity.id, (i) => ({
        ...i,
        links: [
          ...i.links,
          {
            type: 'machine',
            name: asked.machine,
            policy,
            status: 'waiting',
            machineKey: asked.publicKey,
            waitsFor: 'Linked by your signed approval. It is not registered on the network yet, so it has no rights or payments there.',
          },
        ],
      }));
      record('machine', `Linked the machine "${asked.machine}".`, identity.id);
      onDone();
    });

  if (over) {
    return (
      <div className="space-y-3">
        <Notice tone="warning">{over}</Notice>
        <Button onClick={() => setRound((n) => n + 1)}>New code</Button>
      </div>
    );
  }
  if (!code) return <p role="status">Making a code…</p>;
  if (!asked) {
    return (
      <div className="space-y-3">
        <p className="text-sm">Run this on the machine. The code works once, for 5 minutes.</p>
        <CodeBox code={command} />
        <p role="status" className="text-sm text-foreground-muted">
          Waiting for the machine…
        </p>
        <Button size="sm" variant="ghost" onClick={() => setRound((n) => n + 1)}>
          New code
        </Button>
      </div>
    );
  }
  return (
    <div className="space-y-3">
      <p className="text-base font-medium">“{asked.machine}” wants to be linked.</p>
      <p className="text-sm">Approve only if the machine shows this number:</p>
      <p className="text-center font-mono text-3xl" data-testid="match-number">
        {asked.number}
      </p>
      <LevelPicker level={level} onLevel={setLevel} confirmed={confirmed} onConfirmed={setConfirmed} walletName={identity.wallets[0]?.name ?? 'its wallet'} />
      {error ? <Notice tone="danger">{error}</Notice> : null}
      <div className="flex flex-wrap gap-2">
        <Button pending={pending} disabled={level === 'own' && !confirmed} onClick={accept}>
          The numbers match: approve
        </Button>
        <Button
          variant="ghost"
          onClick={async () => {
            const l = live.current;
            if (l) {
              l.done = true;
              await answerLink(l.id, 'refused', l.token).catch(() => undefined);
            }
            setOver('Refused. The machine was not linked.');
          }}
        >
          Refuse
        </Button>
      </div>
    </div>
  );
}

export function WalletForm({ identity, onDone }: { identity?: Identity; onDone(): void }) {
  const { wallet, net } = useWallet();
  const [name, setName] = useState(identity ? `${identity.name} wallet` : 'Master');
  const { pending, error, run } = useAction();
  if (!wallet) return null;
  return (
    <div className="space-y-3">
      <Field label="Wallet name" hint="Fund it from your Main wallet with Top up; it holds only what you send it.">
        <Input value={name} onChange={(e) => setName(e.target.value)} />
      </Field>
      {error ? <Notice tone="danger">{error}</Notice> : null}
      <Button
        pending={pending}
        disabled={!net}
        onClick={() =>
          run(async () => {
            if (!net) return;
            await linkWallet(net.rpc, wallet, name, identity?.id);
            onDone();
          })
        }
      >
        Link the wallet
      </Button>
      {pending ? (
        <p role="status" className="text-sm">
          Approve the passkey prompt. Registering a wallet can take a minute or more.
        </p>
      ) : null}
    </div>
  );
}

/** Identity, then wallet, then agent or machine: three short steps, each also possible later. */
export function NewIdentity({ open, onClose, identities }: { open: boolean; onClose(): void; identities: Identity[] }) {
  const { wallet } = useWallet();
  const [name, setName] = useState('');
  const [purpose, setPurpose] = useState<Identity['purpose']>('agent');
  const [id, setId] = useState<string | null>(null);
  const [step, setStep] = useState(1);
  const { pending, error, run } = useAction();
  const identity = identities.find((i) => i.id === id);
  useEffect(() => {
    if (!open) {
      setName('');
      setId(null);
      setStep(1);
    }
  }, [open]);
  if (!wallet) return null;
  const titles = ['Create the identity', 'Link a wallet', purpose === 'agent' ? 'Create an agent' : 'Add a machine'];
  return (
    <Modal open={open} onClose={onClose} title="New identity" description={`Step ${step} of 3: ${titles[step - 1]}`}>
      <progress className="h-1 w-full" max={3} value={step} aria-label="Progress" />
      {step === 1 ? (
        <>
          <Field label="Name">
            <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="Research helper" />
          </Field>
          <Choice
            label="What it is for"
            name="purpose"
            value={purpose}
            options={[
              ['agent', 'An agent', 'Software that acts for you.'],
              ['machine', 'A machine', 'A server or device with its own key.'],
            ]}
            onChange={setPurpose}
          />
          {error ? <Notice tone="danger">{error}</Notice> : null}
          <Button
            pending={pending}
            onClick={() =>
              run(async () => {
                const made = await createIdentity(wallet, name, purpose);
                setId(made.id);
                setStep(2);
              })
            }
          >
            Approve with passkey
          </Button>
          <p className="text-xs text-foreground-muted">Next: link a wallet to it.</p>
        </>
      ) : null}
      {step === 2 && identity ? (
        <>
          <WalletForm identity={identity} onDone={() => setStep(3)} />
          <Button variant="ghost" size="sm" onClick={onClose}>
            Do this later
          </Button>
          <p className="text-xs text-foreground-muted">
            Next: {purpose === 'agent' ? 'create an agent' : 'add a machine'}.
          </p>
        </>
      ) : null}
      {step === 3 && identity ? (
        <>
          {purpose === 'agent' ? <AgentForm identity={identity} onDone={onClose} /> : <MachineForm identity={identity} onDone={onClose} />}
          <Button variant="ghost" size="sm" onClick={onClose}>
            Do this later
          </Button>
        </>
      ) : null}
    </Modal>
  );
}
