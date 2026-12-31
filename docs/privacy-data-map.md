# Privacy & Data Map

How simpl handles user data. This is the source for the Chrome Web Store
"Privacy practices" / data-disclosure form and for a future privacy policy.

**Summary:** simpl is self-custodial. Secrets (seed phrase, private keys) are
generated and stored **locally** in an encrypted vault and are **never**
transmitted off the device. There is **no analytics, telemetry, or
error-reporting SDK** in the codebase. Network requests go only to blockchain
RPC nodes and to data/market/swap APIs required to operate the wallet.

## Data table

| Data type | Where stored | Why needed | Shared with backend / third parties? | Retention | User control / delete | CWS disclosure category |
| --- | --- | --- | --- | --- | --- | --- |
| Seed phrase / mnemonic | Local encrypted vault (`chrome.storage`), encrypted with a key derived from the user password | Derive accounts; sign transactions | **No** — never leaves device unencrypted | Until wallet removed / extension data cleared | Reveal (password-gated) and wallet reset/remove | Not collected / not transmitted |
| Private keys | Derived in-memory from the vault when unlocked; never persisted in plaintext | Sign transactions | **No** | In-memory only while unlocked | Auto-lock clears; reset removes | Not collected / not transmitted |
| Wallet password | Never stored; held transiently to unlock | Decrypt vault | **No** — never logged or stored | Transient (in-memory during unlock) | n/a | Not collected / not transmitted |
| Biometric unlock credential | WebAuthn-PRF platform authenticator (Touch ID / Windows Hello), opt-in; no native host | Unlock convenience | Local device authenticator only (not a remote party) | Until user disables biometric unlock | Settings → disable | Not collected / not transmitted (local device) |
| Account addresses | Local storage | Show balances, build transactions | Sent to **RPC nodes** and **swap/bridge APIs** as the `from`/`taker` when you query balances or request a quote (inherent to using a blockchain) | Local until removed; third parties per their own policies | Remove account / reset | Required for functionality |
| Balances | Fetched live from RPC; cached locally | Portfolio / asset view | Derived from RPC queries (node sees address + IP) | Cache cleared on lock/refresh | Reset / clear data | Required for functionality |
| Transaction history | Read from chain / explorers; some local metadata | Activity view, asset details | Queried from RPC / explorer / Simpl API | Local cache; chain data is public & permanent | Reset / clear data | Required for functionality |
| NFTs | Contracts added by hand and hidden items: local storage | Show and send NFTs | TON and Solana lists: the public address goes to the Simpl API. EVM: ownership is read from an RPC node | Local until reset | Hide an item; reset / clear data | Required for functionality |
| Swap check and result | EVM address, unsigned swap transaction, quote id, transaction hash | Check a swap before signing; show promised vs received amounts | Sent to the Simpl API; the check itself is not stored, quotes and sent swaps are | Unconfirmed reports stay on the device up to 7 days; on-chain data is public & permanent | Reset / clear data | Required for functionality |
| Connected sites & dApp approvals | Local storage | Remember which origins you approved | **No** (local only) | Until revoked | Connected Sites page → revoke | Not transmitted |
| Token / market prices & charts | Fetched from the Simpl API gateway (`api.getsimpl.io`); CoinGecko is an upstream source **behind** the gateway, not contacted directly | Show fiat values & charts | Request sends **token contract address + chainId + range** (public identifiers), **not** your wallet address | Not retained by the wallet beyond cache | n/a | Required for functionality |
| Swap quotes | 0x, LI.FI, KyberSwap and Velora via the Simpl API | Same-chain swaps | Sends token pair, amount, and your address as taker | Per provider policy | n/a | Required for functionality |
| Solana transactions a site asks to sign | Not stored | Show what would leave and enter the wallet before signing | The **unsigned** transaction and the accounts in it go to a Solana RPC node for simulation | Not retained by the wallet | Reject the request | Required for functionality |
| TON site connection | The granted address and public key, in Connected sites | Connect to a TON site and prove the wallet is yours | The address and public key go to the **site you approve**; the site's public app manifest is fetched from the address it gives | Until revoked | Connected Sites page → revoke | Required for functionality |
| Bridge quotes | LI.FI, NEAR Intents and STON.fi (swaps inside TON) via Simpl API proxy | Cross-chain bridging | Sends route params incl. your address | Per provider policy | n/a | Required for functionality |
| Theme / language / UI prefs | Local storage + `localStorage` mirror | Persist preferences | **No** | Until changed | Settings | Not transmitted |

## Third parties contacted (network egress)

- Blockchain RPC nodes: PublicNode (ETH/Base/BSC/Sepolia/Solana), drpc (Solana),
  Solana public RPC, TronGrid, Bitcoin Esplora (blockstream.info). They observe
  the queried address and the client IP — inherent to any wallet.
- `api.getsimpl.io` — first-party gateway for market data, TON RPC, Solana
  portfolio, and the swap/bridge proxy.
- WalletConnect / Reown relay + verify/explorer APIs — only when the user
  initiates a WalletConnect session.
- IPFS / Arweave gateways, and the host an NFT or token names for its own
  metadata — public descriptions and pictures. The host sees the IP address, as
  with any picture on the web, never the wallet address. NFTs that look like
  spam are not loaded until the user asks.

The exact host allowlist (matching `host_permissions`) is in
`docs/endpoint-inventory.md`.

## What is NOT done

- No advertising, no fingerprinting, no third-party analytics/telemetry SDKs.
- No selling or transfer of user data.
- No collection of seed phrases, private keys, or passwords.
- No off-device storage of secrets.

## Chrome Web Store data-disclosure answers (draft)

- **Does the extension collect/use data?** Only data required to operate the
  wallet (addresses/quotes sent to blockchain nodes and swap/market APIs). No
  analytics.
- **Personally identifiable / financial info:** wallet activity is pseudonymous
  on public blockchains; addresses are transmitted to nodes/APIs to function.
- **Authentication info / passwords:** not collected, not transmitted.
- **Sold to third parties:** No.
- **Used for purposes unrelated to core functionality:** No.
- **Used for creditworthiness / lending:** No.
