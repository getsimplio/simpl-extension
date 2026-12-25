# Connected Sites — Permission Model

How SIMPL scopes what a connected site (browser dApp or WalletConnect session)
may do. Introduced on `feat/wc-explicit-approval-security` (Stage 3).

Source of truth: `src/core/permissions/connected-site-permissions.ts` (pure,
shared by the service worker, the offscreen WalletConnect engine and the UI).
Storage key: `connectedSites` in `chrome.storage.local`.

## Schema (v2)

```ts
type ConnectedSitePermission = {
  version: 2;
  id; origin; name?; icon?;
  source: 'injected' | 'walletconnect';
  topic?;                       // WalletConnect session topic
  accounts: { accountId; address; type: 'evm'|'tron'|'solana'|'bitcoin'|'ton'; label? }[];
  chains:   { namespace: 'eip155'|'tron'|'solana'|'bip122'|'ton'; chainId; label? }[];
  methods:  string[];
  createdAt; updatedAt; lastUsedAt?; expiresAt?; revokedAt?;
};
```

A permission is **active** when it is not `revokedAt` and not past `expiresAt`.

## Scoping

- **Accounts** — `eth_accounts` returns *only* the granted addresses that still
  exist in the wallet (never the whole wallet, never an ungranted account).
  Signing/sending requires the signer address to be granted.
- **Chains** — `eth_sendTransaction` requires the active network to be granted.
  An injected connect grants all supported EVM chains; a WalletConnect session
  grants exactly the chains in its approved namespaces.
- **Methods** — each RPC method must be in `methods`. A method still triggers its
  own per-action approval — the grant only decides whether the site may *ask*.

## dApp (injected) flow

1. `eth_requestAccounts` with no active permission → connect approval popup. On
   approve, `grantInjectedEvmPermission` records the approving account + supported
   EVM chains + the default method set.
2. `eth_accounts` → granted addresses (∩ wallet), else `[]`.
3. `personal_sign` / `eth_signTypedData_v4` → active permission + method + signer
   account, then a signing approval.
4. `eth_sendTransaction` → active permission + method + chain + `from` account,
   then a transaction approval. A `chainId` in the transaction must be the active
   network.
5. `wallet_switchEthereumChain` → always a switch approval, also for a chain the
   site already has (the approval grants a new one); already active → `null`;
   unsupported → `4902`.
6. `simpl_switchAccount` / `simpl_switchChain` → never silent; always an explicit
   approval (the active account/chain is wallet-global). On approve, the account/
   chain is added to the site's permission.

## Approval windows

- **Pinned request.** A request keeps the account and network it was made for. The
  window shows those, the transaction goes out on that network, and approval is
  refused (`4100`) when another account was selected meanwhile.
- **Queue.** One window at a time; later requests wait and open one after another.
  Rejecting answers one request. Closing the window rejects everything that site has
  waiting; other sites keep their place. A site may have 5 requests waiting, then it
  gets `-32002`.
- **Token access.** Approvals (`approve`, `increaseAllowance`, `setApprovalForAll`,
  Permit2) and signatures that work like one (EIP-2612 and DAI permits, Permit2,
  EIP-3009) are shown as who gets access, to which token, how much, on which network
  and until when (`core/security/token-permission.ts`). Signatures, unlimited
  amounts, whole NFT collections and unknown tokens need an extra tick.

## Solana flow

Sites find the wallet through the Wallet Standard (`solana:signTransaction`) or call
`solana_*` on `window.simpl`.

1. Solana access is its own grant. An EVM or TRON connection does not expose the Solana
   address, and a Solana-only site gets no EVM or TRON account.
2. `solana_requestAccounts` → connect approval; `solana_accounts` → the granted address or `[]`.
3. `solana_signTransaction` → active grant for the selected address. Unreadable bytes and
   transactions this account does not sign are refused before any window opens.
4. The window shows the balance changes from a network simulation
   (`src/chains/solana/solana.preview.ts`). If the amounts are unknown, the transaction would
   fail, or it hands over control (delegate, owner, stake authority, no expiry), signing
   needs an extra tick.
5. The signature is tied to the address shown. The wallet returns the signed transaction and
   never broadcasts it. Message signing is not supported yet.

## TON flow (TON Connect)

Sites use the TON Connect bridge at `window.simpl.tonconnect`. Code:
`src/chains/ton/ton.connect.ts`; spec: https://github.com/ton-blockchain/ton-connect.

1. TON access is its own grant, like Solana. The site keeps the account it was connected to,
   whichever one is selected in the wallet later; the window always shows the sender.
2. `connect` → approval window with the password (the site gets the public key, which only the
   vault can give). `restoreConnection` → the existing grant, silently.
3. `ton_proof` is a login signature, so the domain in it is checked: https only, and the app
   manifest may name only the site's own host or a parent of it.
4. `sendTransaction` → active grant, then a window. Wrong network, wrong sender, an expired
   request, more than 4 messages and unreadable data are refused before any window opens.
5. The window lists everything that leaves the wallet, read from the messages offline. It cannot
   tell what comes back. A token outside the wallet's list, an NFT, or an unreadable instruction
   to a known token account needs an extra tick.
6. The wallet broadcasts and answers once the network accepted the message. Closing the window
   while it is being sent does not turn a sent transaction into a "rejected" one.
7. `disconnect` from the site removes the TON part of the grant only. When access is revoked in
   Connected sites, open pages get a `disconnect` event.

Not supported: `signData`, `signMessage`, structured `items`, testnet.

Current TON Connect libraries list only wallets from the public registry
(https://github.com/ton-connect/wallets-list). Until simpl is in it, sites do not offer it. The
entry must use `app_name: "simpl"` and the `js` bridge key `simpl`.

## WalletConnect flow

1. Session proposals are explicit-approval (never auto-approved — see
   `docs/security-review.md`).
2. After a successful `approveSession`, a `source: 'walletconnect'` permission is
   stored, keyed by the session **topic**, scoped to the approved
   accounts/chains/methods, with `expiresAt` from the session expiry.
3. `session_request` is rejected (`4100`) unless the topic has an **active**
   permission that includes the method (and chain, when the request carries one).
4. `session_delete` removes the topic's permission; `session_expire` marks it
   revoked (inactive tombstone).

## Revoke

- **Connected Sites → Revoke / Revoke all** removes the permission. For a
  WalletConnect site it also sends `SIMPLE_WALLETCONNECT_DISCONNECT_SESSION` to
  the offscreen engine, which disconnects the live session by topic.
- Because every method guard resolves an *active* permission, revoke immediately
  blocks all further `eth_accounts` / signing / sending until the site reconnects
  and is re-approved.

## Migration (v1 → v2)

Legacy `connectedSites` entries (bare `{origin, type}`) migrate lazily on read to
v2 with **empty** `accounts` / `chains` / `methods`. We prefer a re-approval over
silently carrying over broad access:

- After upgrade, previously-connected sites show with **no granted permissions**
  and `eth_accounts` returns `[]`; the dApp's next `eth_requestAccounts` prompts a
  fresh, scoped connect. This is a deliberate one-time behavior change.

## Audit trail (local-only)

`connected-site-permissions.ts` also maintains a capped (`≤ 300`) local audit log
under `permissionAuditLog`: `site_connected`, `site_rejected`, `site_revoked`,
`walletconnect_*`, `method_approved` / `method_rejected`,
`chain_switch_*`, `account_switch_*`. It records only already-public identifiers
(origin, shortened address, chain id) — never a seed, private key, signature, raw
tx or message body. Local-only; never transmitted.

## First-party / internal methods

`simpl_*` methods are gated on the same connect permission as `eth_*` and never
silently mutate wallet-global state: `simpl_getAccounts` requires an active
permission. `https://app.getsimpl.io` gets the full account list, with the Bitcoin
change address for its transaction history; any other site gets only the accounts and
addresses it was granted, and account events follow the same rule.
`simpl_switchAccount` / `simpl_switchChain` require an explicit
approval popup. There is no origin allowlist that bypasses approval.

## Enforced by

`scripts/check-permissions.ts` (model), `scripts/check-dapp-permissions.ts`
(guards), `scripts/check-walletconnect-approval.ts` (WC mapping) — all part of
`npm run check:release`.
