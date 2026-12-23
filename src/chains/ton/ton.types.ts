// src/chains/ton/ton.types.ts
//
// Shared types for the TON (Ed25519, smart-contract wallet) adapter. On-chain
// amounts are always integer base units (nanoton) as bigint; the UI only ever
// sees formatted decimal strings.

import type { TrustedJetton } from "./ton.tokens";

// A TON account's contract-deployment state, as normalized by the Simpl API
// TON proxy:
// - "nonexist" → address has never been touched on-chain (no balance, no code)
// - "uninit"   → address has a balance but the wallet contract isn't deployed
//                yet (the first outgoing tx deploys it; receiving still works)
// - "active"   → wallet contract is deployed and live
// - "frozen"   → contract is frozen (storage debt); rare for wallets
export type TonAccountState = "nonexist" | "uninit" | "active" | "frozen";

// Native Gram (the TON network's native asset) balance for an address, in
// nanoton. The unit "nanoton" is unchanged on-chain; only the user-facing
// symbol was rebranded TON → GRAM.
export type TonBalance = {
  raw: bigint;
  formatted: string;
  decimals: 9;
  symbol: "GRAM";
  // Contract-deployment state, so callers can distinguish "0 because empty"
  // from "uninitialised wallet" without a second request.
  state: TonAccountState;
};

// A derived TON account. `publicKey` is the Ed25519 public key (hex). `address`
// is the user-friendly, non-bounceable mainnet form (UQ…) shown for receiving.
export type DerivedTonAccount = {
  address: string;
  publicKey: string;
  derivationPath: string;
};

// A normalized native-Toncoin activity row from the gateway `/history` route.
// `direction` is relative to the queried account; `amountNano` is the native
// transferred value (nanoton). `status` maps the on-chain outcome onto the
// wallet's shared activity statuses. Jetton transfers are intentionally NOT
// surfaced here (native-only MVP), so amounts always carry GRAM's 9 decimals.
export type TonActivityItem = {
  hash: string;
  direction: "incoming" | "outgoing" | "self";
  // Base units of the transferred asset: nano for Gram, or `jetton.decimals`.
  amountNano: bigint;
  // The trusted jetton that moved, or null for native Gram.
  jetton: TrustedJetton | null;
  // The other side in wallet (UQ…) form, or null when the gateway omits it.
  counterparty: string | null;
  status: "confirmed" | "failed" | "submitted";
  // Unix seconds, or null when the gateway omits a timestamp.
  timestamp: number | null;
  explorerUrl: string | null;
};

// A trusted Jetton balance held by an account, normalized for the adapter.
// `master` is the canonical user-friendly master address (display / price
// identity / explorer). Amounts are integer base units (bigint) with the
// jetton's canonical decimals; `usdPrice` is the live read-API spot price (USD)
// when available, else null. Only trusted jettons reach this shape — spam and
// unknown jettons are filtered out before mapping.
export type TonJettonBalance = {
  master: string;
  symbol: string;
  name: string;
  decimals: number;
  rawBalance: bigint;
  formatted: string;
  usdPrice: number | null;
  // The holder's jetton wallet as reported by the gateway (cross-check only).
  walletAddress: string | null;
};
