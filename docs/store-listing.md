# Chrome Web Store: listing and form answers

Copy each block into the matching field of the developer dashboard. Checked against the
code on 2026-12-28. Keep it in step with the code: the store compares the listing and the
privacy fields with what the extension does.

## Store listing tab

- **Title**: taken from the manifest: `simpl`
- **Summary**: taken from the manifest `description` (132 characters at most)
- **Category**: Tools
- **Language**: English
- **Homepage**: https://getsimpl.io
- **Support**: hello@getsimpl.io
- **Icon**: `public/icons/icon-128.png` (96 px artwork, 16 px clear margin)
- **Screenshots and promo tile**: see `docs/store-assets-plan.md`

**Description**

Name at most two networks and don't list them: the store rejected 0.1.1 for "keyword spam"
(Yellow Argon) because the summary and the description listed all seven. `check:store-docs`
enforces it.

> simpl is a self-custodial crypto wallet. Your recovery phrase and private keys are encrypted on your device and never sent to anyone, including us.
>
> It works with seven networks, including Bitcoin and Ethereum, and shows everything you hold in one place.
>
> WHAT YOU CAN DO
> • Create a wallet, or import one with a recovery phrase or private key
> • Keep several accounts, and watch any address without its keys
> • See balances, prices and activity together
> • Send and receive coins and tokens. Which tokens you can send depends on the network
> • Swap tokens, with the fee, the rate and the minimum you receive shown before you confirm
> • Connect to websites and approve their requests one by one
> • Open it as a popup, in the side panel or in a full tab, in a dark or light theme
>
> YOU APPROVE EVERYTHING
> Every connection, network switch, signature and transaction opens its own window. It explains the request and warns you when a website asks for control of your tokens. You can disconnect a website at any time, and simpl locks itself after the time you choose.
>
> FEES
> The app is free. Swaps can include a simpl fee, which you see before you confirm. Blockchains charge their own fees.
>
> DATA
> There are no analytics and no ads. To show balances and make swaps, simpl sends your public addresses, amounts and transactions to blockchain nodes and our servers. The servers keep quotes and sent swaps to show you the result. Details: https://getsimpl.io/privacy
>
> Crypto transactions cannot be undone. Keep your recovery phrase safe: if you lose it, nobody can restore your funds.

## Privacy tab

**Single purpose**

> simpl is a crypto wallet: it lets the user hold keys on their device, see balances, send, receive and swap crypto assets, and approve requests from websites they connect to.

**Permission justifications**

| Field | Answer |
| --- | --- |
| storage | Keeps the encrypted wallet, accounts, settings and the list of connected websites on the user's device. |
| tabs | Tells the tabs of connected websites when the user changes account or network. The wallet compares each tab's address with the connected list and does not store or send it. |
| windows | Opens a separate window for each connection, signature and transaction the user has to approve. |
| sidePanel | Lets the user keep the wallet open in Chrome's side panel. |
| offscreen (only in a build with WalletConnect) | Runs the WalletConnect connection, which needs a page that stays open while the wallet window is closed. |
| Host permissions | Blockchain nodes (Ethereum, BNB Chain, Base, Solana, TRON, Bitcoin), simpl's own server for prices, swaps and TON, and IPFS/Arweave gateways for Solana token descriptions. A build with WalletConnect also adds "WalletConnect servers". Full list: `docs/endpoint-inventory.md`. |
| Content scripts on all sites | A website can only ask to connect to a wallet it can find, and the user decides which website that is. The script adds the wallet interface to the page and passes its requests to the wallet. It does not read the page. |

**Remote code**: No. All scripts are in the package (CSP `script-src 'self'`).

**Data usage**: tick what leaves the device.

| Category | Tick | Why |
| --- | --- | --- |
| Personally identifiable information | No | No name, email or account is asked for. |
| Health information | No | |
| Financial and payment information | **Yes** | Public addresses, transactions (an unsigned swap before you sign it, and its hash after it is sent) and swap amounts go to nodes and simpl's server. The server keeps quotes and sent swaps. |
| Authentication information | No | The password, recovery phrase and keys never leave the device. |
| Personal communications | No | |
| Location | No | |
| Web history | No | The list of connected websites stays on the device. |
| User activity | No | No analytics. |
| Website content | No | |

Tick all three certifications: data is not sold, not used for unrelated purposes, not used
for credit decisions.

**Privacy policy URL**: https://getsimpl.io/privacy (section 12 covers the extension; it must
be live before submission)

## Distribution tab

- Visibility: **Public** (decided by the owner, 2026-12-27).
- Trader declaration (EU): the account owner answers it. DIA SOFT DOO offers the wallet as a
  business, so "trader" is the likely answer; its contact details become public.
