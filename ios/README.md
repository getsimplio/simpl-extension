# simpl for iPhone

The extension's screens and wallet core in a small native app. `web/` is the entry point
of the screens, `App/` is the Swift shell around them, without third-party libraries.

| What | In the extension | In the app |
| --- | --- | --- |
| Wallet data | `chrome.storage.local` | A file that iOS encrypts while the phone is locked, left out of backups |
| Quick unlock | WebAuthn (Touch ID) | A Keychain key that Face ID or Touch ID releases |
| simpl API | Host permission | Native request, `api.getsimpl.io` only |
| Recipient | Paste | Paste or scan a QR code |
| Sites | Connected sites, approval windows | Not available: an app can't add a wallet to Safari pages |

Changes to the extension's code reach the app with its next build.

## Build

Needs a Mac with Xcode that supports the phone's iOS version, Node.js 22 or newer, and
`getsimpl-core` next to this repository.

```bash
npm ci
npm run ios:build          # screens -> ios/www
open ios/simpl.xcodeproj
```

Repeat `npm run ios:build` after every change outside `ios/App`.

## Put it on your own iPhone

1. Xcode > Settings > Accounts: sign in with your Apple Account.
2. Create `ios/Signing.local.xcconfig` (git ignores it). The team ID is in the build
   settings once you pick a team in Signing & Capabilities:
   ```
   DEVELOPMENT_TEAM = ABCDE12345
   SIMPL_BUNDLE_ID = io.getsimpl.wallet.dev
   ```
   If Xcode says that the identifier is taken, add your own ending to it.
3. Connect the iPhone, tap Trust, and choose it at the top of the Xcode window.
4. Press Run. The phone asks for Developer Mode: Settings > Privacy & Security >
   Developer Mode, then a restart. Press Run again.
5. If the phone doesn't trust the developer: Settings > General > VPN & Device
   Management > your account > Trust.

With a free account the app opens for 7 days; press Run again to renew it. The wallet
stays, as long as the app isn't deleted and the identifier doesn't change. With the
paid Apple Developer Program it is a year. Deleting the app deletes the wallet from the
phone: only the recovery phrase brings it back.

The Run button builds the Release configuration, without the debugger. For Safari's
inspector, switch the scheme to Debug, and use a wallet without money.

## Checks

`npm run ios:typecheck` and `npm run ios:test`.
