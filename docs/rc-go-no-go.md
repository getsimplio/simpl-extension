# Release Candidate: Go / No-Go

**Product:** simpl wallet extension (Chrome, Manifest V3), version `0.1.0`
**Date:** 2026-12-27
**Verdict:** **not yet.** The code and the store materials are ready; the items under
"Before submission" are open. Submitting is a human decision.

This replaces the report of 2026-07-03, which described an older build.

## What was checked

| Check | How | Result |
| --- | --- | --- |
| `npm run check:release` | 26 steps, including the production build and the package check | pass |
| Solana for websites: discovery, connect, sign, reject, revoke scope | built extension in Chromium, a wallet-adapter test page, a local Solana runtime | pass |
| Amounts in the signing window (SOL and token out / in) | same run, compared with the transaction | pass |
| Warnings: delegate, change of owner, failing transaction, network unavailable | same run | pass |
| Solana preview on the real network | 50 recent mainnet swaps replayed as simulations through the public node: 24 gave amounts, all in line with the chain; 26 could no longer be repeated and were reported as failing | pass |
| Signature validity and unchanged message | verified outside the extension | pass |
| Store images | made from the built extension with a public test phrase and sample balances | ready, see `store-assets-plan.md` |

## Not checked

- A real Solana website.
- A real wallet with funds: receive, send, swap with a signature.
- WalletConnect with a real website. It needs a Reown project ID of its own; the
  dashboard's ID is limited to `app.getsimpl.io`.
- The remaining rows of `release-checklist.md` and `manual-qa.md`.

## Before submission

1. getsimpl-api is deployed with PR 110 (BTC, TRON and TON swaps), PR 111 with migration
   0044 (swap check before signing) and PR 113 (received transfers). Without PR 111 almost
   every EVM swap says that it could not be checked. Do not give this build to users before.
2. The privacy policy at https://getsimpl.io/privacy must include the browser extension
   section (getsimpl-landing PR 19). The listing and the welcome screen link to it.
3. Build with `VITE_SIMPL_SWAP_PROXY_URL=https://api.getsimpl.io` and the extension's own
   `VITE_WALLETCONNECT_PROJECT_ID`, and without `VITE_0X_API_KEY`. Without the project ID
   WalletConnect is off in the build.
4. A person runs `manual-qa.md` on that exact package with a small real balance.
5. The developer account has 2-step verification and a confirmed trader status.
6. Fill in the form from `store-listing.md`.

## Known limits

- Solana tokens whose issuer restricts transfers cannot be sent. On TON, GRAM, USDT, NOT
  and DOGS can be sent.
- TON websites list the wallet only after it is added to the public TON Connect registry.
- Swaps that start on Solana, TRON, Bitcoin or TON are not checked before signing.
- Token sending and the new swaps have not been tried with real funds.
- Solana websites can ask for transactions only. Message signing is not offered.
