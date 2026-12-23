// src/chains/ton/ton.adapter.ts
//
// The single entry point the wallet service uses for TON. It adapts the native
// Toncoin balance and trusted Jetton balances into the same WalletAssetBalance
// shape the rest of the wallet already speaks, so HomePage's asset list, asset
// detail, total balance and the Receive screen work largely unchanged.
//
// Scope: native balance, trusted Jettons, receive, and sending both.

import { type TonChainConfig } from "./ton.config";
import { parseTonTokenAmount, tonToNano } from "./ton.format";
import { getTonBalance, getTonBalanceNano } from "./ton.balance";
import { getTonJettonBalances } from "./ton.jettons";
import { loadTonActivity } from "./ton.history";
import {
  sendJetton,
  sendNativeTon,
  getTonTransactionStatus,
  waitForTonTransaction,
} from "./ton.transactions";
import { tonErrorFor } from "./ton.errors";
import { TON_NATIVE_TOKEN, resolveTrustedJetton } from "./ton.tokens";
import type { TonActivityItem, TonJettonBalance } from "./ton.types";
import type { KeyPair } from "@ton/crypto";
import type { WalletAssetBalance } from "../../core/tokens/token-balance.service";
import type { TransactionHistoryStatus } from "../../core/transactions/transaction-history.service";

const isDev = Boolean((import.meta.env as { DEV?: boolean } | undefined)?.DEV);

function nativeAssetId(config: TonChainConfig): string {
  return `native:${config.chainId}`;
}

function jettonAssetId(config: TonChainConfig, master: string): string {
  return `jetton:${config.chainId}:${master}`;
}

function toJettonAsset(
  config: TonChainConfig,
  jetton: TonJettonBalance,
  updatedAt: string,
): WalletAssetBalance {
  return {
    id: jettonAssetId(config, jetton.master),
    type: "jetton",
    chainId: config.chainId,
    chainName: config.name,
    name: jetton.name,
    symbol: jetton.symbol,
    decimals: jetton.decimals,
    // Canonical user-friendly master address — used for price identity (gateway
    // is keyed by chainId + address) and the explorer link.
    contractAddress: jetton.master,
    balanceRaw: jetton.rawBalance.toString(),
    formatted: jetton.formatted,
    updatedAt,
    isTransferable: true,
    visible: true,
    // Live USD spot price from the read API, when available; HomePage prefers
    // this numeric price over a gateway lookup, and degrades to "No price"
    // cleanly when it's null.
    usdPrice: jetton.usdPrice,
    usdValue: null,
    logoUrl: null,
    isSpam: false,
    isVerified: true,
    source: "registry",
  };
}

// Build the TON portfolio: native Toncoin (always present, even at zero balance)
// followed by trusted Jetton balances. Jetton discovery is best-effort — a
// failure there degrades to native-only rather than failing the whole refresh,
// so the wallet always shows TON even if the jetton API is down.
export async function getTonPortfolio(
  config: TonChainConfig,
  address: string,
): Promise<WalletAssetBalance[]> {
  const updatedAt = new Date().toISOString();
  const balance = await getTonBalance(address, config);

  const nativeAsset: WalletAssetBalance = {
    id: nativeAssetId(config),
    type: "native",
    chainId: config.chainId,
    chainName: config.name,
    name: TON_NATIVE_TOKEN.name,
    symbol: config.symbol,
    decimals: config.decimals,
    contractAddress: null,
    balanceRaw: balance.raw.toString(),
    formatted: balance.formatted,
    updatedAt,
    isTransferable: true,
    visible: true,
    usdPrice: null,
    usdValue: null,
    logoUrl: null,
    isSpam: false,
    isVerified: true,
    source: "native",
  };

  let jettonAssets: WalletAssetBalance[] = [];
  try {
    const jettons = await getTonJettonBalances(address, config);
    jettonAssets = jettons.map((jetton) =>
      toJettonAsset(config, jetton, updatedAt),
    );
  } catch (error) {
    // Non-fatal: keep showing native TON if jetton discovery fails.
    if (isDev) console.debug("[TON] jetton discovery failed:", error);
  }

  return [nativeAsset, ...jettonAssets];
}

// Native Toncoin balance in nanoton, for the single-balance surfaces.
export async function getTonNativeBalanceNano(
  config: TonChainConfig,
  address: string,
): Promise<bigint> {
  return getTonBalanceNano(address, config);
}

export type TonAdapterSendResult = {
  hash: string;
  chainId: number;
  assetSymbol: string;
  amount: string;
  toAddress: string;
  explorerUrl: string | null;
};

export type SendTonInput = {
  config: TonChainConfig;
  asset: WalletAssetBalance;
  // Display amount (e.g. "0.25").
  amount: string;
  recipient: string;
  // Sender wallet address (user-friendly) for the pre-flight + explorer link.
  fromAddress: string;
  // Signing material — supplied by the wallet service only.
  keyPair: KeyPair;
  // Text comment for the recipient (exchange deposits need one).
  comment?: string;
  // Called with the message hash just before broadcast.
  onSubmitted?: (hash: string) => void;
};

// Send a TON asset: native Toncoin or a trusted Jetton. Amount parsing validates
// the amount and decimals; ton.transactions.ts does the balance / fee / seqno
// checks, builds, signs and broadcasts.
export async function sendTonAsset(
  input: SendTonInput,
): Promise<TonAdapterSendResult> {
  const { config, asset, amount, recipient, ...shared } = input;
  const base = { config, toAddress: recipient, ...shared };

  let result: { hash: string; explorerUrl: string | null };
  if (asset.type === "native") {
    result = await sendNativeTon({ ...base, amountNano: tonToNano(amount) });
  } else {
    const jetton = asset.contractAddress
      ? resolveTrustedJetton(asset.contractAddress)
      : null;
    if (asset.type !== "jetton" || !jetton) {
      throw tonErrorFor("TON_SEND_UNSUPPORTED");
    }
    result = await sendJetton({
      ...base,
      jetton,
      amount: parseTonTokenAmount(amount, jetton.decimals),
    });
  }

  return {
    hash: result.hash,
    chainId: config.chainId,
    assetSymbol: asset.type === "native" ? config.symbol : asset.symbol,
    amount,
    toAddress: recipient,
    explorerUrl: result.explorerUrl,
  };
}

// Load normalized native-Toncoin activity (incoming + outgoing) for an address
// via the gateway `/history` route. Best-effort: the wallet layer merges this
// with locally recorded sends and tolerates failures.
export async function getTonActivity(
  config: TonChainConfig,
  address: string,
): Promise<TonActivityItem[]> {
  return loadTonActivity(config, address);
}

// Map a sent TON message's status onto the wallet's shared activity statuses.
// `account` is the sender's user-friendly address, required by the gateway to
// locate the message on-chain.
export async function getTonActivityStatus(
  config: TonChainConfig,
  account: string,
  hash: string,
): Promise<TransactionHistoryStatus> {
  return getTonTransactionStatus(config, account, hash);
}

// Wait for a sent TON message to confirm (or fail). Throws on timeout.
export async function waitForTonActivity(
  config: TonChainConfig,
  account: string,
  hash: string,
  timeoutMs: number,
): Promise<"confirmed" | "failed"> {
  return waitForTonTransaction(config, account, hash, timeoutMs);
}
