'use client';

import { Button } from '@tenzro/ui';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { TypedTransaction } from 'tenzro-sdk';

import { Effects } from '@/components/effects';
import { Mono, Notice, Section, useAction } from '@/components/ui';
import { useWallet } from '@/components/wallet-context';
import { Welcome } from '@/components/welcome';
import { addWallet, proveOwnership, signerOf } from '@/lib/account';
import { approveAgent, describeApproval, readApproval } from '@/lib/agent-approval';
import { type Brand, readBrand } from '@/lib/brand';
import { BRAND_URL } from '@/lib/config';
import {
  POPUP_PROTOCOL,
  type PopupError,
  type PopupRequest,
  USER_REJECTED,
  proofMessage,
  readChallenge,
  readRequest,
  readSalt,
  readTransaction,
  response,
} from '@/lib/popup';
import { sharedNames } from '@/lib/identities';
import { sendFromAccount } from '@/lib/send';

interface Pending {
  readonly request: PopupRequest;
  readonly origin: string;
  readonly tx: TypedTransaction | null;
  readonly problem: string | null;
}

/** The popup a site opens to connect to the wallet or ask it to send a transaction. */
export default function Approve() {
  const { wallet, net } = useWallet();
  const [pending, setPending] = useState<Pending | null>(null);
  const [effectsOk, setEffectsOk] = useState(false);
  const action = useAction();
  const opener = useRef<Window | null>(null);
  const [brand, setBrand] = useState<Brand | null>(null);
  const from = pending?.origin;

  // A developer's site names its project; its name and logo show only if this origin is the project's.
  useEffect(() => {
    const pk = new URLSearchParams(window.location.search).get('pk');
    if (pk && from) readBrand(BRAND_URL, pk, from).then(setBrand);
  }, [from]);

  const answer = useCallback(
    (body: { result: unknown } | { error: PopupError }) => {
      if (!pending || !opener.current) return;
      opener.current.postMessage(response(pending.request.id, body), pending.origin);
      setPending(null);
      setEffectsOk(false);
    },
    [pending],
  );

  useEffect(() => {
    opener.current = window.opener as Window | null;
    if (!opener.current) return;
    const onMessage = (event: MessageEvent) => {
      if (event.source !== opener.current) return;
      const read = readRequest(event.data);
      if (!read) return;
      if ('error' in read) {
        opener.current?.postMessage(response(read.id, { error: read.error }), event.origin);
        return;
      }
      if (read.request.method === 'tenzro_disconnect') {
        opener.current?.postMessage(response(read.request.id, { result: null }), event.origin);
        return;
      }
      let tx: TypedTransaction | null = null;
      let problem: string | null = null;
      try {
        const { method, params } = read.request;
        if (method === 'tenzro_sendTransaction') tx = readTransaction(params);
        else if (method === 'tenzro_connect') readChallenge(params);
        else if (method === 'tenzro_addWallet') readSalt(params);
        else if (method === 'tenzro_approveAgent') readApproval(params);
      } catch (e) {
        problem = (e as Error).message;
      }
      setPending({ request: read.request, origin: event.origin, tx, problem });
    };
    window.addEventListener('message', onMessage);
    opener.current.postMessage({ protocol: POPUP_PROTOCOL, type: 'ready' }, '*');
    return () => window.removeEventListener('message', onMessage);
  }, []);

  if (!opener.current && typeof window !== 'undefined' && !window.opener) {
    return (
      <Notice>
        This window is where another site asks this wallet to approve something, and no site is
        asking now. Close it and press the button on that site again, or{' '}
        <a className="underline" href="/">
          open your wallet
        </a>
        .
      </Notice>
    );
  }
  const header = pending ? <Asking brand={brand} origin={pending.origin} /> : null;
  if (!pending) return <Notice>Waiting for the site.</Notice>;
  if (!net) return <Notice>Reaching the network.</Notice>;
  if (!wallet) {
    return (
      <>
        {header}
        <Notice>
          {brand?.name ?? <Mono>{pending.origin}</Mono>} is asking for your wallet, and this browser
          has none signed in. Create your account or sign in below; the request continues here.
        </Notice>
        <Welcome inPopup />
        <Button variant="ghost" onClick={() => answer({ error: USER_REJECTED })}>
          Decline
        </Button>
        {brand?.tenzro_line ? <TenzroLine /> : null}
      </>
    );
  }

  const { request, origin } = pending;
  const connect = request.method === 'tenzro_connect';
  const adding = request.method === 'tenzro_addWallet';
  const agent =
    request.method === 'tenzro_approveAgent' && !pending.problem ? readApproval(request.params) : null;
  const names = connect && (request.params as { names?: unknown } | null | undefined)?.names === true;
  const challenge = connect && !pending.problem ? readChallenge(request.params) : null;

  return (
    <>
    {header}
    <Section
      title={
        connect ? 'Connect' : adding ? 'Add a wallet' : agent ? 'Approve for an agent' : 'Approve a transaction'
      }
      description={
        <>
          Requested by <Mono>{origin}</Mono>
        </>
      }
    >
      {pending.problem ? (
        <Notice tone="danger">{pending.problem}</Notice>
      ) : connect ? (
        <p className="text-sm">
          The site will see your account <Mono>{wallet.account}</Mono> and identity.
          {challenge ? ' Your passkey signs a one-time code to prove they are yours.' : ''}
          {names ? ' It will also see the names of your identities and wallets and what is linked to them.' : ''} It cannot
          move anything without asking you here.
        </p>
      ) : adding ? (
        <p className="text-sm">
          A further wallet under your identity <Mono>{wallet.did}</Mono>, with the same passkey. The
          site will see its address.
        </p>
      ) : agent ? (
        <dl className="space-y-1 text-sm">
          {describeApproval(agent).map(([k, v]) => (
            <div key={k} className="flex justify-between gap-3">
              <dt className="text-foreground-muted">{k}</dt>
              <dd className="break-all text-right">{v}</dd>
            </div>
          ))}
        </dl>
      ) : pending.tx ? (
        <Effects net={net} tx={pending.tx} from={wallet.account} onReady={setEffectsOk} />
      ) : null}
      {action.error ? <Notice tone="danger">{action.error}</Notice> : null}
      <div className="flex gap-2">
        <Button
          pending={action.pending}
          disabled={
            !!pending.problem ||
            (request.method === 'tenzro_sendTransaction' && (!pending.tx || !effectsOk))
          }
          onClick={() =>
            action.run(async () => {
              if (connect) {
                const proof = challenge
                  ? await proveOwnership(net.rpc, wallet, proofMessage(origin, challenge))
                  : undefined;
                answer({
                  result: {
                    account: wallet.account,
                    did: wallet.did,
                    ...(proof && { proof }),
                    ...(names && { names: sharedNames(wallet.account) }),
                  },
                });
              } else if (adding) {
                answer({ result: await addWallet(net.rpc, wallet, readSalt(request.params)) });
              } else if (agent) {
                answer({ result: await approveAgent(net.rpc, wallet, agent, signerOf(wallet)) });
              } else if (pending.tx) {
                const hash = await sendFromAccount(
                  net.rpc,
                  signerOf(wallet),
                  wallet.account,
                  pending.tx,
                );
                answer({ result: { tx_hash: hash } });
              }
            })
          }
        >
          {connect && !challenge ? 'Connect' : 'Approve with passkey'}
        </Button>
        <Button variant="ghost" onClick={() => answer({ error: USER_REJECTED })}>
          Decline
        </Button>
      </div>
    </Section>
    {brand?.tenzro_line ? <TenzroLine /> : null}
    </>
  );
}

function TenzroLine() {
  return <p className="text-center text-[11px] text-foreground-muted">identity by Tenzro</p>;
}

/** Whose service asks, and the site that really asked: the second is the browser's word, never the site's. */
function Asking({ brand, origin }: { brand: Brand | null; origin: string }) {
  return (
    <div className="space-y-2 pb-1" style={brand?.color ? { borderTop: `4px solid ${brand.color}`, paddingTop: 12 } : undefined}>
      {brand ? (
        <div className="flex items-center gap-3">
          {/* biome-ignore lint/a11y/useAltText: decorative, the name follows */}
          {brand.logo ? <img src={brand.logo} alt="" className="h-9 w-9 object-contain" /> : null}
          <p className="text-base font-medium">{brand.name}</p>
        </div>
      ) : null}
      <p className="text-xs text-foreground-muted break-all">
        Asked by {origin}. Your keys stay on this device.
      </p>
    </div>
  );
}
