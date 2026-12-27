# simpl — Privacy Policy

_Last updated: 2026-12-27. Contact: hello@getsimpl.io_

> The public version is section 12 of https://getsimpl.io/privacy (getsimpl-landing,
> `LegalPage.tsx`). Keep the two in step.

simpl is a self-custodial browser wallet. This policy describes what stays on
your device, what is sent to third-party networks to make the wallet work, and
what is never collected. It reflects the actual behavior of the extension.

## Stored locally on your device (never on simpl servers)

- Your **encrypted vault** (recovery phrase / private keys), encrypted with a key
  derived from your password.
- Accounts and addresses, selected network, and preferences (theme, language).
- Connected-sites permissions and the local audit trail of approvals.
- Activity/portfolio cache and any custom RPC configuration you add.
- Backup status (whether your recovery phrase has been verified).

Your **recovery phrase and private keys are never sent to simpl servers** and
never leave your device unencrypted. Your password is never stored or logged.

## Sent to third-party network providers (to make the wallet function)

Using any blockchain wallet inherently reveals some data to the networks you
interact with:

- **Public account addresses** — sent to RPC nodes / block APIs to read balances,
  activity and history.
- **Transaction data** — signed/raw transactions are broadcast to the network. A Solana
  transaction that a site asks you to sign is first sent unsigned to a Solana node, so the
  wallet can show what it would do.
- **Swap/bridge quote parameters** — token pair, amount and your address (as
  taker/recipient) are sent to the quote provider (via the Simpl API).
- **Swap check and result** — before you sign a swap on Ethereum, BNB Chain or Base, your
  address and the unsigned transaction go to the Simpl API, which tries it on the network
  without sending it. After you send the swap, its transaction hash goes there too, so the
  wallet can show what you received.
- **Sites you connect** receive the address you approved. A TON site also receives its public
  key, and the wallet loads the app description from the address that the site gives.
- **RPC requests** and **WalletConnect pairing metadata** for connected sessions.

The exact hosts are listed in `docs/endpoint-inventory.md`. Requests to the Simpl
API gateway (`api.getsimpl.io`) proxy price/swap/bridge providers; upstream API
keys are held server-side, not in the extension.

## Not collected

simpl does not collect, transmit for analytics, or sell: your recovery phrase,
private keys, password, biometric secrets, or raw signatures. There is no
analytics/telemetry SDK. Production builds do not log sensitive payloads
(addresses, raw transactions, signatures, or dApp request payloads) — this is
enforced by an automated check (`npm run check:privacy`).

## Third-party providers

Blockchain RPC nodes (PublicNode, drpc, TronGrid, Solana public RPC, Bitcoin
Esplora), the Simpl API gateway, swap providers (0x, LI.FI, KyberSwap, Velora, NEAR Intents, STON.fi, and Jupiter on Solana), the
WalletConnect/Reown relay, and IPFS/Arweave gateways for token metadata. Each
processes data under its own policy.

## Logs & diagnostics

Diagnostics are local-only and gated to development builds; production builds do
not emit sensitive payloads to the console or storage.

## Your controls

Lock the wallet; revoke any connected site; add/remove a custom RPC; back up and
verify your recovery phrase; and clear all local data by removing the extension.

## Limited Use

The use of information received by the extension complies with the Chrome Web Store
User Data Policy, including the Limited Use requirements.

## Data retention

Data in the wallet stays on your device until you remove it or uninstall the extension.
The Simpl API stores swap quotes and sent swaps with the public address, amounts and
transaction hash. It never holds your recovery phrase, private keys or password.

## Changes

We may update this policy; material changes will be reflected here with a new
date.
