# Design System

The minimal shared UI layer for the simpl style: **minimalist black/white,
strict lines, no emoji-as-icons**. It does not change brand
colors; it centralizes tone/variant styling so screens (especially risk /
approval) stop hand-rolling inline styles.

## Terminal look (December 2026)

`src/ui/styles/terminal.css` is loaded last in every entrypoint and is the source
of truth for the palette and the shared chrome. Change values there, not per page.
The target is a strict trading-terminal feel, the same as the web dashboard.

- **Surfaces**: matte near-black, separated by 1px hairlines. No shadows, blur,
  gradients or glow.
- **Radii**: controls 6px (`--radius-control`), badges and panels 4px
  (`--radius-small`, `--radius-card`). Lists, table rows, headers and navigation
  are square and run edge to edge.
- **Color**: `#ff5a00` marks the brand, the active tab or nav item, focus and the
  first action icon. The main button is ink-inverse. Green, red and amber are for
  money direction and status only. Contrast: use `--ink-3` or stronger for text.
- **Type**: weights up to 600. Page titles are 16-18px. Amounts, prices and
  addresses use IBM Plex Mono with tabular figures. Fonts are bundled in
  `src/assets/fonts`; there are no remote font requests.
- **Layout**: popup 380x600, inner header 48px, gutter 14px. Send / Receive / Swap
  are one quiet strip with the icon over the label. 25 / 50 / 75% are borderless
  text.
- **Full-page tab** (`src/ui/styles/fullscreen.css`): the wallet fills the window.
  From 900px the navigation is a labelled sidebar and Home is a table with a
  Balance column; from 1200px history sits next to the assets. Lists keep a 760px
  column, forms 520px. Onboarding, unlock and seed check stay one centered card.
- **Copy**: exchanging between networks is just Swap. Never "bridge" in the UI.
- **Approval screens**: the panel with the recipient, amount and contract data
  (`.appr-card`) must never clip or shrink. Long content scrolls the page.
  The header names the request once; the intro line says who asks. Icons are
  lucide, never emoji. Reject is on the left, the confirming button on the right.
- Dark is the default for new installs; light and system stay in Settings.
- The bottom navigation is hidden on onboarding, unlock, seed/key screens, Send,
  Bridge, overlays, and swap review/signing (`NAV_ROUTES` in `App.tsx`).
- 24h change comes from the price gateway. The total's change is hidden unless
  every asset in the total has one.

## Tokens

- `RiskTone = 'info' | 'warning' | 'danger' | 'blocked'` — maps to the existing
  CSS-variable palette (`--ink-*`, `--warn*`, `--danger*`, `--line`, `--bg-*`) in
  one place (`TONE_STYLE`). `blocked` uses the danger palette with a stronger
  border/foreground.
- `ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'danger'` — maps to the
  existing global `.btn` classes (`buttonClassName`).
- `SurfaceTone = 'base' | 'raised' | 'subtle'` — card/surface backgrounds.

## Primitives (`src/ui/primitives`)

`Button` (variants + `size`, `full`, `loading` → disabled + `aria-busy`),
`Alert` (tone + optional title; `role=alert` for danger/blocked, else `status`),
`Badge`, `Card`, `Row`, `Section`, `Skeleton`, `EmptyState`, `CopyButton`.

Opt-in: screens adopt them incrementally to replace ad-hoc inline styles. Risk /
approval surfaces are the priority; adoption there is ongoing (the approval
screens keep their current structure — see below — while chain labels and tone
mapping are already centralized).

## Chain labels (`src/core/networks/chain-display.ts`)

`getChainLabel(chainId)`, `getChainNamespace(chainId)`, `getChainIcon(chainId)`,
`formatChainBadge(chainId)`, `isKnownChain(chainId)` — all backed by
`chain-registry.ts`. No hardcoded per-screen chain subsets. Unknown chains render
safely as **"Unknown network"** / `Unknown network (<id>)` and never throw. The
dApp approval screen now uses `formatChainBadge` instead of a hardcoded map.

## Approval screen structure (target)

Header (site/app name · origin · source Browser dApp / WalletConnect) · Request
summary · Account/chain context (shortened address, network via chain-display) ·
Risk section (plain language, no panic; clear warning for signing/send) · Details
(expandable, sanitized payload only — never seed/private key/raw secrets) ·
Actions (Reject / Approve, disabled when invalid/expired/locked) · Locked state
(unlock path, Stage 4) · Expired state (no approve). Emoji are not used as risk
icons.

## Accessibility baseline

- Buttons carry accessible labels; `Button` sets `aria-busy` when loading.
- `Alert` uses `role=alert` for danger/blocked and `role=status` otherwise.
- Lazy routes show a non-empty `role=status` fallback (no blank flash) and a
  `RouteErrorBoundary` with a retry.
- Long addresses/payloads wrap; popup 360×600 scroll is preserved; critical
  flows avoid layout jumps.

## Enforced by

`npm run check:ui` (renders each primitive variant to static markup + verifies
chain-label safety) — part of `npm run check:release`.
