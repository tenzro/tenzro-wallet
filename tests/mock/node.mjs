// A stand-in network for browser tests: just enough of the 0.2.4 RPC and a
// sponsor. It checks no signature; the chain's own rules were exercised on a
// devnet (RPC model check, rows 26-32). Controls: POST /ctl {sponsor, skipMs}.
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';

const sha = (s) => createHash('sha256').update(s).digest('hex');
const accounts = new Map();
const ctl = { sponsor: true, skipMs: 0 };
const now = () => Date.now() + ctl.skipMs;
const WAIT = 48 * 3_600_000;
const unknown = new Set();
const bare = (h) => String(h).replace(/^0x/, '').toLowerCase();

const view = (r, onChain = r.onChain) => {
  const keystore = {
    owner_did: r.did, salt: 0, version: r.version, credentials: r.credentials, policy: r.policy,
    recovery_signers: r.signers, recovery_threshold: r.threshold, pending_recovery: r.pending, recovery_code: null,
  };
  return {
    account: r.account, on_chain: onChain, keystore,
    commitment: sha(`${r.account}:${r.version}`),
    independent_roots: r.credentials.filter((c) => c.counts_as_root_from_ms <= now()).length,
    may_spend: r.credentials.filter((c) => c.counts_as_root_from_ms <= now()).length >= 2,
  };
};

function apply(update) {
  const r = accounts.get(bare(update.account));
  if (!r) throw new Error('no such account');
  if (update.previous_commitment !== view(r).commitment) throw new Error('stale');
  const op = update.op;
  if (op === 'cancel_recovery') r.pending = null;
  else if (op === 'finish_recovery') {
    if (!r.pending || r.pending.ready_at_ms > now()) throw new Error('the wait has not passed');
    r.credentials.push({ ...r.pending.credential, counts_as_root_from_ms: now() });
    r.pending = null;
  } else if (op.add_credential) r.credentials.push({ ...op.add_credential.credential, counts_as_root_from_ms: now() + WAIT });
  else if (op.remove_credential) r.credentials = r.credentials.filter((c) => bare(c.credential_id) !== bare(op.remove_credential.credential_id));
  else if (op.set_policy) r.policy = op.set_policy.policy;
  else if (op.set_recovery) { r.signers = op.set_recovery.signers; r.threshold = op.set_recovery.threshold; }
  else if (op.start_recovery) {
    const ok = update.approvals.some((a) => r.signers.some((s) => bare(s.public_key) === bare(a.public_key)));
    if (!ok) throw new Error('not a recovery signer');
    r.pending = { credential: op.start_recovery.credential, ready_at_ms: now() + WAIT };
  }
  r.version++;
  r.onChain = true;
}

const methods = {
  eth_chainId: () => '0x3444',
  tenzro_listRoleEndpoints: () => ({ endpoints: [] }),
  tenzro_getCheckpointCertificate: () => ({ index: 1, checkpoint: { index: 1, state_root: 'a', block_hash: 'a' }, state_root: 'a', block_hash: 'a', digest: 'a' }),
  eth_blockNumber: () => '0x10',
  eth_gasPrice: () => '0x1',
  eth_getBalance: () => '0x0',
  eth_getBlockByNumber: () => ({ number: '0x10', hash: `0x${'1'.repeat(64)}`, timestamp: `0x${Math.floor(now() / 1000).toString(16)}` }),
  tenzro_getNonce: () => '0x0',
  tenzro_createCustodyChallenge: () => ({ challenge_id: sha(String(Math.random())), challenge_hex: sha('c') }),
  tenzro_enrollAccountKey: (p) => {
    const account = `0x${sha(`${p.account_public_key_hex}:${p.credential_id_hex}:${p.salt}`).slice(0, 40)}${'0'.repeat(24)}`;
    const did = `did:tenzro:human:${sha(p.account_public_key_hex).slice(0, 32)}`;
    const anchor = { public_key: bare(p.account_public_key_hex), credential_id: bare(p.credential_id_hex), rp_id: p.rp_id, salt: p.salt };
    if (!accounts.has(bare(account))) {
      accounts.set(bare(account), {
        account, did, name: p.display_name, version: 1, onChain: false, policy: 'single_credential', signers: [], threshold: 0, pending: null,
        credentials: [{ rp_id: p.rp_id, credential_id: anchor.credential_id, public_key: anchor.public_key, aaguid: '0'.repeat(32), backup_eligible: false, backup_state: false, counts_as_root_from_ms: 0, label: '' }],
      });
    }
    return { did, smart_account_address: account, anchor, keystore: {}, identity_on_chain: false, registration_statement_hex: null };
  },
  tenzro_getKeystore: (p) => {
    const q = Array.isArray(p) ? { account: p[0] } : p;
    const r = accounts.get(bare(q.account));
    if (!r || (!r.onChain && !q.anchor)) return { account: q.account, on_chain: false, keystore: null };
    return view(r);
  },
  tenzro_resolveCredential: (p) => ({
    accounts: [...accounts.values()].filter((r) => r.onChain && r.credentials.some((c) => bare(c.credential_id) === bare(p.credential_id))).map((r) => r.account),
  }),
  tenzro_resolveIdentity: (p) => {
    const r = [...accounts.values()].find((x) => x.did === p.did);
    if (!r) throw new Error('not found');
    return { did: r.did, status: 'active', display_name: r.name };
  },
  tenzro_getAccountSigningKey: (p) => ({ ml_dsa: p.public_key, slh_dsa: null }),
  tenzro_getNetworkParams: () => ({
    epoch: 1,
    params: [['keystore.add_device_wait_ms', WAIT], ['keystore.recovery_wait_key_ms', WAIT], ['keystore.recovery_wait_other_ms', 7 * 86_400_000]].map(([key, value]) => ({ key, value, description: '' })),
  }),
  tenzro_getTransactionHistory: (p) => ({
    address: p.address, cursor: null, total: 2,
    transactions: [
      { hash: `0x${'a'.repeat(64)}`, block_height: 12, tx_index: 0, direction: 'received', type: 'Transfer', from: `0x${'2'.repeat(64)}`, to: p.address, value: '5000000000000000000', status: 'success', fee_paid: '0' },
      { hash: `0x${'b'.repeat(64)}`, block_height: 14, tx_index: 0, direction: 'sent', type: 'Transfer', from: p.address, to: `0x${'3'.repeat(64)}`, value: '1000000000000000000', status: 'success', fee_paid: '100000000000000' },
    ],
  }),
  tenzro_listAgentBondsByController: () => ({ count: 0, bonds: [] }),
  tenzro_listKillSwitchByController: () => ({ receipts: [] }),
  tenzro_getFeeRate: () => ({ usd_per_tnzo: '0.10' }),
  tenzro_listProviders: () => ({ providers: [] }),
};

createServer((req, res) => {
  res.setHeader('access-control-allow-origin', '*');
  res.setHeader('access-control-allow-headers', '*');
  if (req.method === 'OPTIONS') return res.end();
  let body = '';
  req.on('data', (c) => (body += c));
  req.on('end', () => {
    const send = (code, o) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(o)); };
    if (req.url === '/ctl') { Object.assign(ctl, JSON.parse(body || '{}')); return send(200, { ...ctl, unknown: [...unknown] }); }
    if (req.url === '/sponsor') {
      if (!ctl.sponsor) return send(503, {});
      try { apply(JSON.parse(body).update); return send(200, { tx_hash: `0x${sha(body)}` }); } catch (e) { return send(400, { error: e.message }); }
    }
    const one = (m) => {
      const f = methods[m.method];
      if (!f) { unknown.add(m.method); return { jsonrpc: '2.0', id: m.id, error: { code: -32601, message: `no ${m.method}` } }; }
      try { return { jsonrpc: '2.0', id: m.id, result: f(m.params) }; } catch (e) { return { jsonrpc: '2.0', id: m.id, error: { code: -32404, message: e.message } }; }
    };
    let j; try { j = JSON.parse(body); } catch { return send(404, {}); }
    send(200, Array.isArray(j) ? j.map(one) : one(j));
  });
}).listen(8591, '127.0.0.1');
