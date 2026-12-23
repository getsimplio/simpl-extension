# Security Review — simpl wallet

Scope: pre-publication review for Chrome Web Store + public GitHub. This records
what was checked, what was fixed in the `chore/cws-public-ready` branch, and what
remains as a manual decision. It is not a substitute for a professional audit.

## Method

Static review of `public/manifest.json`, build config, and `src/`. Pattern scans
for secrets, sensitive logging, remote code, and unsafe DOM/clipboard usage.

## Findings & status

### FIXED in this branch

| # | Severity | Finding | Fix |
| --- | --- | --- | --- |
| 1 | **High** | A 64-hex string (looked like a private key / hash) was committed in `readme.md` (line 108). | `readme.md` replaced with a proper `README.md`; the string removed. **Rotate/abandon any wallet or key it corresponds to** (see manual actions). |
| 2 | Medium | `public/.DS_Store` and two `public/manifest.json.bak-*` files were being copied verbatim into `dist/` by Vite, so they would ship inside the store zip. | Removed from `public/`. |
| 3 | Medium | Dev-only `http://localhost:8787/*` and `http://127.0.0.1:8787/*` host permissions in the production manifest. | Removed from `public/manifest.json`. |
| 4 | Low | Compiled native binary `native/macos/build/local-evm-wallet-keychain-host` tracked in git. | Untracked + gitignored (`native/macos/build/`). Swift source kept. |
| 5 | Low | Stray junk tracked: empty `=` file, `simpl-dapp-test.html` dev page. | Removed from git. |
| 6 | Low | `.gitignore` did not cover `.dev.vars`, zips, build dir, common caches. | Added. |

### NOT a vulnerability (verified safe)

- **Test mnemonics in `scripts/`** (`abandon … about`, `test … junk`) are the
  canonical **public BIP-39 test vectors**, used only in local dev/verification
  scripts. They control no real funds. Left in place.
- **Production 0x API key** lives only in the Simpl API Worker, deployed from
  the `getsimpl-api` repository. This repository contains no Worker code or
  deploy config.
- **No secrets in source:** no hardcoded private keys, API keys, bearer tokens,
  or passwords found in `src/` or `scripts/`.
- **No sensitive logging:** no `console.*` call logs seed phrases, mnemonics,
  private keys, passwords, vault keys, raw transactions, or signatures.
- **No remote code execution in the shipped extension:** no `eval`,
  `new Function`, dynamic script injection, or remote/CDN imports in any of the
  built entry points (popup, side panel, service worker, content, inpage,
  approval pages). CSP is MV3-safe: `script-src 'self'; object-src 'self'` — no
  `unsafe-eval`, no remote script sources, so even if a remote import existed it
  would be blocked at runtime.
- **Remote `<script src>` exists only in non-shipped design mockups:**
  `src/design-system/ui_kits/**` and `src/design-system/preview/**` HTML files
  load `unpkg.com` (lucide, React UMD, babel/standalone). These are **not** Vite
  inputs (`vite.config.ts`), so they are never bundled into `dist/` and never
  reach users. They are static design references only. Optional: prune or move
  them out of `src/` before going public to avoid confusing reviewers. They
  pose no CSP/runtime risk to the extension.
- **No analytics/telemetry/error-reporting SDKs** (no Sentry, GA, Amplitude,
  etc.).
- **Approval flow:** every dApp connection and signature opens a dedicated
  approval window (`chrome.windows.create` for `dappApproval` /
  WalletConnect approval) — no auto-signing. WalletConnect **session proposals**
  are also explicit-approval as of `feat/wc-explicit-approval-security` (see the
  dedicated section below); they were previously auto-approved.

### OPEN — manual decision required (not changed automatically)

| # | Severity | Item | Why deferred |
| --- | --- | --- | --- |
| A | **High (action)** | Rotate any key/wallet linked to the hex string previously in `readme.md`. | Cannot be done from the repo; the string is also in **git history** (see below). |
| B | Medium | Real `VITE_WALLETCONNECT_PROJECT_ID` value sits in the local (gitignored) `.env.local`. WC project ids are low-sensitivity (they ship in client bundles) but consider rotating before public launch. | Owner decision. |
| C | ~~Medium~~ **RESOLVED** | ~~`<all_urls>` in `host_permissions` is load-bearing~~ | **Fixed in `feat/wc-explicit-approval-security`:** `<all_urls>` removed; replaced with an explicit host allowlist + `optional_host_permissions`. Full inventory in `docs/endpoint-inventory.md`; enforced by `scripts/check-manifest.ts`. |
| D | ~~Medium~~ **RESOLVED** | ~~`nativeMessaging` needs a macOS native host~~ | **Fixed:** `nativeMessaging` removed (no native host is shipped; no code uses it). Enforced by `scripts/check-manifest.ts`. |
| E | Low | Confirm `dangerouslySetInnerHTML` usage (if any) renders only trusted/sanitized content. | Quick manual grep before publish — see command in checklist. |
| F | Low | Confirm watch-only accounts cannot reach the signing path. | Existing behavior; re-verify with a watch-only account during QA. |

## WalletConnect explicit approval + release gate (`feat/wc-explicit-approval-security`)

P0 fix + hardening, with automated regression coverage:

- **WalletConnect explicit approval:** session proposals are no longer
  auto-approved. The offscreen engine validates required chains/methods,
  persists a **sanitized** pending proposal (no raw payload), and opens the
  approval window; a session + connected site are created only after an explicit
  user Approve. Reject / window-close / expiry create nothing.
- **Method allowlist:** advertised EVM methods reduced to those with a handler +
  approval UX (`eth_sign`, `eth_signTypedData(_v3)`, `wallet_addEthereumChain`,
  EIP-5792 calls excluded).
- **Privacy:** all raw/debug WalletConnect storage writes removed; balance
  diagnostics gated to dev builds.
- **dApp:** `simpl_switchAccount` / `simpl_switchChain` can no longer change
  wallet-global state silently — both route through the approval popup.
- **Manifest:** `<all_urls>` and `nativeMessaging` removed (items C/D above).

### Connected-Sites permission model (`feat/wc-explicit-approval-security`, Stage 3)

Connected sites now hold an explicit, versioned (v2) permission — scoped
accounts / chains / methods with created/used/expiry timestamps and revocation.
See `docs/connected-sites-permissions.md`. Highlights:

- `eth_accounts` returns only granted accounts; signing/sending checks
  method + account (+ chain) permission on top of the per-action approval.
- WalletConnect sessions are stored as scoped permissions keyed by topic;
  `session_request` is rejected unless the topic holds an active permission for
  the method/chain. Revoke disconnects the session by topic; session
  delete/expire revokes the permission.
- Legacy v1 records migrate to v2 with **empty** scopes (re-approval over silent
  broad grant).
- A capped, local-only audit trail (`permissionAuditLog`) records connect/revoke/
  approve/reject events with only public identifiers.

### Seed backup enforcement, locked approval & risk controls (Stage 4)

See `docs/backup-and-recovery.md`. Summary:

- Fresh mnemonic wallets are gated into seed verification (random-word quiz)
  before Home and cannot silently skip it; migrated wallets get a reminder, not
  a block. Verified status is stored (v2 `backupStatus` + legacy mirror) and
  shown in the Security Center + a Home banner.
- A shared risk policy (`src/core/security/risk-policy.ts`) decides
  allow/warn/block per action; fresh-unverified mnemonics are blocked from
  send/swap/bridge/WC (enforced in SendPage + the provider layer).
- Watch-only accounts are rejected from dApp signing/sending up-front (clear
  error, no dead approval).
- Locked approvals are not a dead-end: signing uses an inline per-action
  password; the no-account locked screen offers "Open wallet"; closing an
  approval window safely rejects the pending request; unlock never auto-approves.

### Endpoint inventory, RPC & proxy hardening (Stage 5)

See `docs/endpoint-inventory.md` + `docs/custom-rpc-security.md`. Summary:

- `src/core/network/endpoint-inventory.ts` is the single source of truth for
  every remote host + its policy (category, proxy requirement, data class).
  `host_permissions` is derived from it and `check:manifest` fails if they diverge.
- Production routes 0x swaps through the Simpl proxy: `getZeroXBaseUrl()` throws
  in a production build if the proxy is unconfigured, so it never calls
  `api.0x.org` directly nor uses the client-side `VITE_0X_API_KEY` as a
  production secret. LI.FI + Jupiter already default to the getsimpl gateway.
- `check:endpoints` fails the gate if any src references an external host not in
  the inventory (or the documented link/`<img>` allowlist).
- Custom-RPC validators (`validateCustomRpcUrl`) enforce https-only (http dev
  only), block private/internal IP ranges, and reject malformed URLs. No
  add-network UI ships yet; the flow is specified for when it does.

### Swap / bridge reliability, fees & failure states (Stage 6)

See `docs/swap-bridge-reliability.md`, `docs/fee-enforcement-matrix.md`,
`docs/trade-error-taxonomy.md`. Summary:

- Normalized `SimplQuote` model (`src/core/trade/`) with fee breakdown, price
  impact, slippage, quote expiry, minimum received, route, warnings and
  simulation status — unknowns are explicit, never fabricated.
- Fee enforcement matrix: 0x provider-enforced (via proxy in prod), LI.FI &
  Jupiter backend-authoritative (client fee is a hint), the multi-provider router
  backend-authoritative. The fee-less PancakeSwap V2 fallback is removed.
- Swap contract allowlist (`src/core/swap/swap-targets.ts`): transaction target,
  approval spender and attached native value are checked before a quote is shown.
- Slippage policy: hard-max 5% (danger ack above), absolute-max 15% (the old
  50% clamp is removed); price-impact tiers (warn/danger/blocked).
- Preflight aggregates every gate (lock/watch-only/risk/chain/balance/gas/
  allowance/expiry/slippage/impact/simulation/bridge dest) before Confirm.
- Error taxonomy normalizes provider errors to stable codes with safe messages
  (no raw tx/signature/key leakage).

### Bundle performance, design system & UX polish (Stage 7)

See `docs/performance-budget.md` + `docs/design-system.md`. Summary: heavy popup
routes are lazy-loaded (App.js 645→262 kB; Home no longer pulls swap/bridge/WC
code); the logo is 674→104 kB; junk `.DS_Store` removed; chain labels come from a
registry-backed helper (unknown chains render safely); shared UI primitives +
tokens centralize risk/approval styling with no emoji-as-icons. New `check:bundle`
/ `check:assets` / `check:ui` gates. No core business/security logic changed.

### Automated release gate — `npm run check:release`

Runs: `typecheck` · `check:i18n` · `check:walletconnect` · `check:permissions` ·
`check:risk` · `check:endpoints` · `check:proxy` · `check:trade` · `check:ui` ·
`check:assets` · `check:store-docs` · `check:privacy` · `check:manifest` ·
`check:dapp` · `check:security` · production `build` · `check:bundle` ·
`check:package`. Each sub-check fails the gate (exit 1) on regression:

| Check | Guards against |
| --- | --- |
| `check:walletconnect` | WC auto-approve; connectedSites written before approve; unsupported required method/chain; unfiltered optional methods; approve/reject not clearing pending; WC session not stored/guarded as a scoped permission |
| `check:permissions` | v1→v2 migration granting broad access; broken scope predicates / grant / revoke / expiry; uncapped audit log |
| `check:risk` | backup status misclassification (fresh vs migrated); risk policy letting watch-only sign, unverified mnemonic send, or locked/unsupported-chain actions through |
| `check:privacy` | raw WC proposal/request payload storage keys; `*_DEBUG = true`; secrets in `console.*` |
| `check:manifest` | `<all_urls>` in `host_permissions`; missing/dead hosts; `host_permissions` diverging from the endpoint inventory; `nativeMessaging` without a host; missing permission/endpoint docs |
| `check:endpoints` | an external host referenced in src that is not registered in the endpoint inventory; custom-RPC validator regressions |
| `check:proxy` | production 0x calling `api.0x.org` directly / using a client-side key; LI.FI or Jupiter not defaulting to the Simpl gateway; fee matrix regressions (LI.FI not backend-authoritative, the Swap screen bypassing the contract allowlist) |
| `check:trade` | quote-model / fee-matrix / slippage / price-impact / preflight / error-taxonomy regressions; slippage clamp exceeding the absolute max; normalized errors leaking raw payload |
| `check:ui` | UI primitive variants (button/alert/badge) regressions; chain-label helper not registry-backed or crashing on unknown chains |
| `check:assets` | shipped image > 500 kB; `.DS_Store`/junk in static roots; missing extension icons |
| `check:bundle` | popup main chunk over budget; a chunk exceeding the runaway ceiling (reads dist/ after build) |
| `check:store-docs` | listing/README claiming networks outside the registry; `nativeMessaging` described as active; unbacked "no sensitive logging" claims; missing release docs / privacy-policy sections |
| `check:package` | source/.env/source-maps/junk, test seed phrases or PEM keys, remote code, forbidden permissions, or manifest/version mismatch in the built dist/ |
| `check:dapp` | `simpl_switchAccount`/`simpl_switchChain` bypassing approval; sensitive methods without an active-permission guard; missing account/chain/method scoping; revoke not removing access |

## ⚠️ Git history note (important)

Removing the leaked hex string and junk files in a new commit does **not** erase
them from history — they remain reachable in earlier commits. Before making the
repo public you must either:

- start the public repo from a **fresh history** (squash to a single initial
  commit, or push only a clean `git checkout --orphan` snapshot), **or**
- rewrite history with `git filter-repo` to purge `readme.md`'s old contents,
  `native/macos/build/`, and any `.env*` that was ever committed.

Then **force-rotate** any secret that ever touched history (item A, and B if you
choose to). Treat the leaked hex string as compromised regardless.

## Sign-off checklist (pre-publish)

- [ ] History cleaned or repo re-initialized (see above)
- [ ] Leaked key rotated / wallet abandoned
- [x] `<all_urls>` removed from `host_permissions` (explicit allowlist + optional) — item C
- [x] `nativeMessaging` removed — item D
- [ ] WalletConnect project id reviewed
- [ ] `npm run check:release` passes
- [ ] Fresh `npm ci && npm run build` produces a clean `dist/`
