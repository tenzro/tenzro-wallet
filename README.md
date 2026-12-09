# Tenzro Wallet

The open reference wallet for the Tenzro Network. Any wallet provider can
deploy it on its own domain: passkeys are created on that domain, each one
records its domain on chain, and no other provider is involved.

An account is a smart account whose keystore on chain lists the passkeys that
act for it. The wallet builds every change with the open SDK
([`tenzro-sdk`](https://github.com/tenzro/tenzro-network/tree/main/sdk/tenzro-ts-sdk));
it holds no stored key and runs no server of its own. It is built for the Tenzro
Network, chain id `13380` (`0x3444`).

## A developer's project on the approve page

A site that opens `/approve?pk=...` is shown with its project's name and logo, read from
`NEXT_PUBLIC_WALLET_BRAND_URL` (allow it in `connect-src`) only when the asking origin is the project's own.

## What it does

- **One-tap account.** A passkey on this device creates the account. No seed
  phrase, nothing to write down.
- **A second root before balances grow.** Spending needs two independent
  passkeys; the wallet asks for a second device until there is one.
- **Devices.** Link a device with an invite and a request code (nothing
  secret moves between devices). A device linked while the account has fewer
  than two independent passkeys waits before it counts, and any other
  passkey can cancel it. Remove devices; optionally require two passkeys for
  everything.
- **Two passkeys for high-risk changes.** Once the account has two
  independent passkeys, removing a device, changing recovery or the policy
  needs both.
- **Guardians and a hardware key.** People you trust and hardware security
  keys you keep, with a threshold, can add a new passkey if every device is
  lost.
- **Optional one-time recovery code.** Off unless turned on. Generated in the
  browser; the account holds only a commitment. What you download is the code
  kit, never a key. Using it takes a claim sent by another account, then the
  code after a delay.
- **Recovery you can see.** Every open device shows a recovery in progress,
  its remaining wait, and a cancel button.
- **Approvals show what the network says.** Before a passkey signs a
  transaction, a node executes it on a copy of its state at a named block and
  a node of another operator does the same; the wallet shows the effects only
  when both agree, and nothing otherwise.
- **Agents.** Delegate an agent with limits per payment and per day, an
  allow-list of accounts and an expiry, approved by your passkey. The wallet
  signs only if the terms the node completes match what you approved.
- **Sites.** A site opens `/approve` as a popup to connect or to ask for a
  transaction; see [Sites](#sites).

Every wait (adding a device, recovery, the recovery code) is a governed
network parameter. The wallet reads the current values from chain state.

## Deploy your own

The wallet is a static site. Build it with your settings and serve `apps/web/out`.
The reference deployment is https://wallet.tenzro.com (chain id `13380`).

| Variable | Meaning |
|---|---|
| `NEXT_PUBLIC_WALLET_RP_ID` | Your WebAuthn relying party: your domain. Defaults to the host serving the wallet. |
| `NEXT_PUBLIC_WALLET_NAME` | The name the wallet shows. |
| `NEXT_PUBLIC_WALLET_SEEDS` | Nodes to start from, comma-separated. Hints only: the wallet reads the RPC operators from chain state. Defaults to the SDK's seeds. |
| `NEXT_PUBLIC_WALLET_CHAIN_ID` | The chain every node must answer for. Defaults to the SDK's. |
| `NEXT_PUBLIC_WALLET_SECOND_RPC` | A node of another operator to cross-check effects. By default the wallet picks one from the network's list. |
| `NEXT_PUBLIC_WALLET_SPONSOR_URL` | Optional. Your sponsor, which pays the fee of a keystore change for an account that holds nothing yet: `POST { update }`, answering `{ tx_hash }`. It cannot change anything the passkeys did not approve. |

```bash
pnpm install
pnpm --filter @tenzro/ui build
NEXT_PUBLIC_WALLET_RP_ID=wallet.example pnpm --filter @tenzro/web build
```

To be listed as a staked wallet provider, serve
`/.well-known/tenzro-provider` and bond for your domain as the network guide
describes. The wallet works without it.

Serve these headers with the site (a static export cannot set them):

```
Content-Security-Policy: default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self'; connect-src 'self' https:; worker-src 'self'; manifest-src 'self'; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'
X-Frame-Options: DENY
X-Content-Type-Options: nosniff
Referrer-Policy: strict-origin-when-cross-origin
Permissions-Policy: camera=(), microphone=(), geolocation=()
Strict-Transport-Security: max-age=31536000
```

`connect-src` must reach your seeds and the network's RPC operators; list
them instead of `https:` if you prefer.

## The host (optional)

The wallet still works as a static site. QR device linking, notices between
devices and recovery email need the small host in `apps/web/server`:
`pnpm --filter @tenzro/web build:host` packs it with the export into
`apps/web/dist`. It holds no key and no authority.

| Variable | Meaning |
|---|---|
| `WALLET_ORIGIN` | The wallet's address, used in mailed links and to check requests. |
| `WALLET_RPC` | The node it asks whether a passkey acts for an account. |
| `WALLET_CONNECT_SRC` | `connect-src` of the content policy it sends. |
| `RESEND_API_KEY`, `MAIL_FROM` | Mail. Without them recovery email says it is not available. |

Tests of it and of the screens, against a stand-in network:
`tests/mock/build.sh`, then `node tests/mock/{devices,identities,recovery}.mjs <engine>`.

## Fees and spam

Every change on the network carries a small fee. The fee keeps the network free of spam. Registering an identity costs about 0.2 TNZO today (0.1 fixed fee twice, plus the network fee); adding a device or recovery costs about 0.0005 each. On a test network, test TNZO has no money value.

To register: copy the fee address on the Account page (the passkey's own address, not the wallet address), send it the amount shown, press Check again, then Register identity. It takes about three minutes; keep the page open.

A sponsor is a business that pays the fee for you. Its relay pays only for changes you approved, a limited number per address and per hour. When the limit is reached or the sponsor has no funds left, the wallet says so, keeps your approval, and you can send the fee yourself. The words are in `apps/web/lib/fee-words.ts` (English and Finnish; Finnish is chosen when the browser asks for it).

## Identities

```
Root identity (a person, or an organisation)
└─ owns ─ identity
          ├─ linked to ─ wallets
          └─ linked to ─ agents or machines
```

The order everywhere is identity, then wallet, then agent or machine. An agent
or machine has one of three levels: `ask` (Ask me every time), `limits`
(Within limits I set, the default) and `own` (On its own).

What the network (0.2.4) enforces: an agent's limits, payees and step-up
approvals; recovery signers with their wait and cancel; device changes. Kept by
this wallet only: identity and wallet names and their links, machine ownership
(by the owner's signed approval), held actions that
move no money, and the record of approvals.

## Sites

A site opens `https://<wallet>/approve` with `window.open`, waits for
`{ protocol: 'tenzro-wallet/popup/v1', type: 'ready' }`, then posts one
request at a time:

```js
{ protocol: 'tenzro-wallet/popup/v1', type: 'request', id, method, params }
```

| Method | Params | Result |
|---|---|---|
| `tenzro_connect` | none | `{ account, did }` |
| `tenzro_sendTransaction` | a typed transaction `{ kind, fields, to? }` | `{ tx_hash }` |
| `tenzro_disconnect` | none | `null` |

The wallet answers `{ protocol, type: 'response', id, result }` or
`{ ..., error: { code, message } }` to the requesting origin only. A site
never chooses the sending account, and every transaction is shown with its
node-derived effects before the passkey signs.

## Passkeys and the account keys

A passkey is a login and unlock factor; it signs nothing on Tenzro. An
account's authority is its ML-DSA-65 key (with an SLH-DSA-SHAKE-192s key
enrolled beside it, so every transaction carries both signatures). A browser
has no ML-DSA hardware, so the wallet derives both keys from the passkey with
the WebAuthn **PRF extension**, with the same derivation as the Tenzro node
and CLI ([`packages/keys`](packages/keys), tested against the node's own
vector):

1. `prf.eval.first = SHA-256("tenzro/device-key/prf-salt\0" || label)` with the
   label `tenzro/account/owner` (a further account index appends `/<n>`);
2. the 32-byte PRF output is the input keying material of HKDF-SHA-256 per
   key kind, giving the FIPS 204 seed of the ML-DSA-65 key and the three
   FIPS 205 seeds of the SLH-DSA key;
3. the keys exist for one signature and are zero-filled after it. Nothing is
   stored; every device holding the passkey (a synced passkey included)
   derives the same keys.

There is no seed phrase and no software fallback: a passkey that cannot answer
the PRF cannot create an account here, and the wallet says so with the list
below. Recovery is a second passkey linked to the account, guardians, or the
one-time recovery code.

Where the PRF is answered (checked December 2026): Apple Passwords (Safari 18+,
iOS and macOS 15+), Google Password Manager (Chrome, Edge, Android), Windows
Hello on Windows 11 25H2 with the February 2026 update (Chrome 147+, Firefox
148+), YubiKey 5 series over USB, 1Password, Proton Pass, Enpass and Keeper.
Not answered: roaming security keys on iOS, NFC keys on Android, Dashlane and
NordPass passkeys.

- **Relying party.** Passkeys are created on `NEXT_PUBLIC_WALLET_RP_ID` (the
  serving host by default; `wallet.tenzro.com` for the reference deployment).
  Each passkey records its relying party in the account's keystore. The
  network accepts an assertion whose origin is an `https://` page on that
  domain (or `localhost` for development).
- **Enrolment registers the account.** Creating an account enrols both derived
  keys and registers the identity; nothing needs to be paid first. Sending
  needs a balance for the fee.
- **Chain id.** `0.9` of the SDK binds the chain id into every keystore
  change digest and recovery-code claim. The wallet refuses endpoints that do
  not answer for `NEXT_PUBLIC_WALLET_CHAIN_ID` (default `13380`).
- **Browser extension.** `extension/` holds a Manifest V3 scaffold; read its
  README for what a Chrome extension can and cannot sign today.

## Develop

```
apps/web/          the wallet (Next.js, static export)
  app/             pages: account, send, devices, recovery, recover, agents, requests, approve
  lib/             flows on the SDK, each with tests
packages/ui/       design system: components and tokens
extension/         Manifest V3 extension scaffold
tests/e2e/         Playwright tests with a virtual authenticator
vendor/sdk/        the packed tenzro-sdk 0.9.0 (see below)
```

### The SDK

`tenzro-sdk` `0.9.0` is not on npm yet. It is built from
[`sdk/tenzro-ts-sdk`](https://github.com/tenzro/tenzro-network/tree/main/sdk/tenzro-ts-sdk)
in the Tenzro repository and packed into `vendor/sdk/` (the SDK and its
seven `@tenzro/*` packages as `.tgz`). `pnpm-workspace.yaml` points every one
of them at those files, so `pnpm-lock.yaml` records exactly what was built.
When 0.9.0 is published, delete `vendor/` and the `overrides` block and set
the version.

To refresh the packed SDK from a checkout of the Tenzro repository:

```bash
cd tenzro-network/sdk/tenzro-ts-sdk
npm ci && npx tsc -b
npm pack --pack-destination ../../../tenzro-wallet/vendor/sdk --workspaces .
npm pack --pack-destination ../../../tenzro-wallet/vendor/sdk
```

### Run, test, build

```bash
pnpm install
pnpm --filter @tenzro/ui build
pnpm --filter @tenzro/web test        # unit tests
pnpm --filter @tenzro/web typecheck
pnpm lint
NEXT_PUBLIC_WALLET_RP_ID=localhost pnpm --filter @tenzro/web dev
```

### End-to-end tests

The tests in `tests/e2e` drive the built wallet in Chromium with a CDP
virtual authenticator (CTAP2, internal, resident keys, user verification,
PRF) against a Tenzro node you run. A solo node on the launch genesis is
enough; it makes a block only when a transaction arrives, and has no faucet,
so give the tests a command that funds an address.

```bash
export WALLET_E2E_RPC=http://127.0.0.1:8545      # the node's JSON-RPC
export WALLET_E2E_FUND="ssh node-host /path/fund.sh"   # <address> <TNZO>
tests/e2e/build.sh          # two routes to the node: seeds 127.0.0.1 and localhost
pnpm exec playwright test -c tests/e2e/playwright.config.ts
```

The build has two routes to the node because the wallet checks every approval
against a second node before it signs. With one route there is no second node
and the devices and recovery specs refuse the approval. A solo node is both
routes under its two names; the node's `cors_allowed_origins` covers both.

The node must list the test origin in `cors_allowed_origins`
(`http://localhost:4173`). Set `CHROMIUM` to a Chromium binary if
Playwright's own is not installed.

## License

Apache-2.0

## Release marker

Every deploy of this service leaves a commit marker, so what is live can be proven without rebuilding:

- Before `furcatectl deploy prebuild`, run `~/deploy-mark.sh prepare <site> <checkout>` on the build host. It writes `release.json` (site, commit, branch, repo, version, time, and `rollback`, the release that was live before) into `public/`, or into the output folder you name, so it is served at `/release.json` where the site serves static files.
- After the deploy is live and healthy, run `~/deploy-mark.sh tag <site> <checkout>`. It creates the tag `live-<site>-YYYY-MM-DD` at the deployed commit (`-2`, `-3` if the day has more than one).
- `~/deploy-mark.sh prepare` refuses a dirty tree, so the marker never names a commit the build did not come from. To go back, use the `rollback` id in the marker with `furcatectl deploy rollback <site> <id>`.
