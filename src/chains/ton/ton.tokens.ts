// src/chains/ton/ton.tokens.ts
//
// TON token registry: the native asset (Gram) plus a curated allowlist of
// TRUSTED Jettons (TON's fungible-token standard). Trust is keyed on the MASTER
// CONTRACT ADDRESS — never on symbol/name, which any spam jetton can spoof
// ("USD₮", "Tether", etc.). For a trusted jetton we always use OUR canonical
// metadata (symbol/name/decimals), not whatever the on-chain/API metadata says.
//
// This registry decides what shows in the portfolio. Held jettons not
// in this list are intentionally dropped so spam/unknown jettons never pollute
// the wallet. Only these jettons can be sent.

import { Address } from "@ton/core";
import { TON_MAINNET_CHAIN_ID } from "../../core/networks/chain-registry";

// The native asset of the TON network after the Toncoin → Gram rebrand. The
// NETWORK is still "TON" (see chain-registry); only this user-facing asset
// name/symbol changed. Single source of truth for the rename + legacy mapping.
export const TON_NATIVE_SYMBOL = "GRAM";
export const TON_NATIVE_NAME = "Gram";

export type TonTokenType = "native" | "jetton";

export type TonToken = {
  type: TonTokenType;
  symbol: string;
  name: string;
  decimals: number;
  // Jetton master contract address (user-friendly form), or null for native.
  masterAddress: string | null;
};

export const TON_NATIVE_TOKEN: TonToken = {
  type: "native",
  symbol: TON_NATIVE_SYMBOL,
  name: TON_NATIVE_NAME,
  decimals: 9,
  masterAddress: null,
};

// --- Legacy display compatibility (Toncoin/TON → Gram/GRAM) ---------------
//
// Live balances re-derive from this registry, so they already read "Gram"/
// "GRAM". The only place pre-rebrand values can persist is recorded transaction
// history (a native send stored assetSymbol "TON" / assetName "Toncoin"). These
// helpers render such legacy values under the new name so history stays
// consistent — without rewriting stored data.

export function displayTonNativeSymbol(symbol: string): string {
  return symbol === "TON" || symbol === "GRAM" ? TON_NATIVE_SYMBOL : symbol;
}

export function displayTonNativeName(name: string): string {
  return name === "Toncoin" || name === "Gram" ? TON_NATIVE_NAME : name;
}

// Map a native TON-chain record's asset symbol/name to the current Gram naming.
// No-op for non-TON chains, TON Jettons, and already-renamed records. Generic so
// it works on any record carrying these fields (e.g. a transaction-history row)
// without coupling this module to that type.
export function applyTonNativeRename<
  T extends {
    chainId: number;
    assetType: string;
    assetSymbol: string;
    assetName: string;
  },
>(item: T): T {
  if (item.chainId !== TON_MAINNET_CHAIN_ID || item.assetType !== "native") {
    return item;
  }
  return {
    ...item,
    assetSymbol: displayTonNativeSymbol(item.assetSymbol),
    assetName: displayTonNativeName(item.assetName),
  };
}

// A curated, trusted Jetton. `master` is the canonical user-friendly master
// address (used for display, price identity and explorer links). `coinGeckoId`
// is informational; values are resolved live from the read API. Decimals are
// canonical and verified against the on-chain jetton metadata.
export type TrustedJetton = {
  symbol: string;
  name: string;
  decimals: number;
  master: string;
  // Hash of the jetton-wallet contract code, used to compute holders' wallet
  // addresses locally (ton.jetton-transfer.ts). Read from deployed wallets and
  // covered by real address vectors in scripts/check-ton.ts. Before adding a
  // jetton, check that its wallet uses the same storage layout.
  walletCodeHash: string;
  coinGeckoId?: string;
  isStable?: boolean;
};

// Initial trusted Jettons: USDT, NOT, DOGS. Master
// addresses + decimals are canonical, verified against the on-chain jetton
// metadata. The Simpl API proxy additionally trust-filters server-side; this
// allowlist is the client-side source of truth. Append new trusted jettons here.
export const TRUSTED_JETTONS: TrustedJetton[] = [
  {
    symbol: "USDT",
    name: "Tether USD",
    decimals: 6,
    master: "EQCxE6mUtQJKFnGfaROTKOt1lZbDiiX1kCixRv7Nw2Id_sDs",
    walletCodeHash:
      "8f452d7a4dfd74066b682365177259ed05734435be76b5fd4bd5d8af2b7c3d68",
    coinGeckoId: "tether",
    isStable: true,
  },
  {
    symbol: "NOT",
    name: "Notcoin",
    decimals: 9,
    master: "EQAvlWFDxGF2lXm67y4yzC17wYKD9A0guwPkMs1gOsM__NOT",
    walletCodeHash:
      "ba2918c8947e9b25af9ac1b883357754173e5812f807a3d6e642a14709595395",
    coinGeckoId: "notcoin",
  },
  {
    symbol: "DOGS",
    name: "Dogs",
    decimals: 9,
    master: "EQCvxJy4eG8hyHBFsZ7eePxrRsUQSFE_jpptRAYBmcG_DOGS",
    walletCodeHash:
      "ba2918c8947e9b25af9ac1b883357754173e5812f807a3d6e642a14709595395",
    coinGeckoId: "dogs-2",
  },
];

// Canonical raw form ("0:<hex>") of a TON address, used to compare master
// addresses regardless of the encoding (raw vs bounceable EQ… vs non-bounceable
// UQ…) the API happens to return. Returns null for anything unparseable.
function toRawAddress(address: string): string | null {
  try {
    return Address.parse(address.trim()).toRawString();
  } catch {
    return null;
  }
}

// Trusted jettons indexed by their raw master address for O(1), encoding-
// independent lookup. Built once at module load.
const TRUSTED_BY_RAW_MASTER = new Map<string, TrustedJetton>();
for (const jetton of TRUSTED_JETTONS) {
  const raw = toRawAddress(jetton.master);
  if (raw) TRUSTED_BY_RAW_MASTER.set(raw, jetton);
}

// Resolve a trusted jetton by any encoding of its master address, or null when
// the master is not on the trusted allowlist (i.e. spam/unknown → dropped).
export function resolveTrustedJetton(
  masterAddress: string,
): TrustedJetton | null {
  const raw = toRawAddress(masterAddress);
  return raw ? TRUSTED_BY_RAW_MASTER.get(raw) ?? null : null;
}
