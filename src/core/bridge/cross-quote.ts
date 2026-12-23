// src/core/bridge/cross-quote.ts
//
// Pure half of the cross router client: which networks it adds, and turning a
// POST /v1/trade/cross/quote answer into the BridgeQuote the Swap screen shows.
// No fetch and no import.meta.env here, so scripts/check-cross-swap.ts runs it.
//
// A deposit answer names the address the user's coins are sent to. Everything
// else in it must repeat our own request (amount, sender, recipient, networks);
// an answer that differs in any of them is refused, never shown.

import { unitsToDecimal } from "../swap/swap-amounts";
import { readDepositUsd, unwrapApiQuote } from "./bridge-payload";
import {
  BITCOIN_MAINNET_CHAIN_ID,
  SOLANA_MAINNET_CHAIN_ID,
  TON_MAINNET_CHAIN_ID,
  TRON_MAINNET_CHAIN_ID,
} from "../networks/chain-registry";
import { isValidBitcoinAddress } from "../../chains/bitcoin/bitcoin.address";
import { BITCOIN_MAINNET } from "../../chains/bitcoin/bitcoin.config";
import { isValidTonAddress, normalizeTonAddress } from "../../chains/ton/ton.address";
import { isValidTronAddress } from "../../chains/tron/tron.address";
import {
  TON_SWAP_MAX_FEE_BPS,
  TON_SWAP_TYPICAL_FEE_NANO,
  isKnownTonSwapRouter,
  type TonSwapOrder,
} from "../../chains/ton/ton.swap";
import { TON_NATIVE_NAME, TON_NATIVE_SYMBOL, resolveTrustedJetton } from "../../chains/ton/ton.tokens";
import {
  LIFI_NATIVE_ADDRESS,
  LIFI_SOLANA_CHAIN_ID,
  LIFI_TRON_NATIVE_ADDRESS,
} from "./lifi-constants";
import { encodeErc20TransferData } from "./evm-bridge.service";
import type {
  BridgeChainFamily,
  BridgeQuote,
  BridgeQuoteParams,
  RawBridgeQuote,
} from "./lifi-bridge.service";

/** Networks whose own swaps (TRX to USDT on TRON) are served by the cross router. */
export function hasCrossRouterSameChainSwap(chainId: number): boolean {
  return chainId === TRON_MAINNET_CHAIN_ID || chainId === TON_MAINNET_CHAIN_ID;
}

/** Networks that exist only in the cross router, not in LI.FI's lists. */
export function isCrossRouterOnlyChain(chainId: number): boolean {
  return chainId === BITCOIN_MAINNET_CHAIN_ID || chainId === TON_MAINNET_CHAIN_ID;
}

/** Swap for these networks opens the cross screen, never the 0x/Jupiter one. */
export function usesCrossSwapScreen(chainId: number): boolean {
  return chainId === TRON_MAINNET_CHAIN_ID || isCrossRouterOnlyChain(chainId);
}

/** Pairs inside Ethereum, BNB Chain, Base or Solana: the router refuses them. */
export function isForeignToRouter(params: BridgeQuoteParams): boolean {
  return (
    params.fromChainId === params.toChainId &&
    !hasCrossRouterSameChainSwap(params.fromChainId)
  );
}

/** Can the LI.FI endpoint serve this pair on its own (router not deployed / down)? */
export function lifiCanServe(params: BridgeQuoteParams): boolean {
  return (
    !isCrossRouterOnlyChain(params.fromChainId) &&
    !isCrossRouterOnlyChain(params.toChainId)
  );
}

/** Native-coin row of a network that opens straight on the cross screen. */
export function nativeSwapToken(chainId: number): {
  chainId: number;
  address: string;
  symbol: string;
  name: string;
  decimals: number;
  isNative: boolean;
} {
  if (chainId === TRON_MAINNET_CHAIN_ID) {
    return { chainId, address: LIFI_TRON_NATIVE_ADDRESS, symbol: "TRX", name: "TRON", decimals: 6, isNative: true };
  }
  if (chainId === TON_MAINNET_CHAIN_ID) {
    return { chainId, address: LIFI_NATIVE_ADDRESS, symbol: TON_NATIVE_SYMBOL, name: TON_NATIVE_NAME, decimals: 9, isNative: true };
  }
  return { chainId: BITCOIN_MAINNET_CHAIN_ID, address: LIFI_NATIVE_ADDRESS, symbol: "BTC", name: "Bitcoin", decimals: 8, isNative: true };
}

/** Screen (LI.FI) chain ids → Simpl ids used by the router and the wallet. */
export function toSimplChainId(chainId: number): number {
  return chainId === LIFI_SOLANA_CHAIN_ID ? SOLANA_MAINNET_CHAIN_ID : chainId;
}

const NATIVE_TOKENS = new Set([
  "0x0000000000000000000000000000000000000000",
  "0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee",
  "11111111111111111111111111111111",
  "so11111111111111111111111111111111111111112",
  "t9yd14nj9j7xab4dbgeix9h8unkkhxuwwb",
]);

export function isNativeTokenAddress(address: string): boolean {
  return NATIVE_TOKENS.has(address.toLowerCase());
}

/**
 * Can the wallet start this swap with a plain transfer? Of the jettons it sends
 * only those on its own list; the rest take no deposit provider.
 */
export function canSendDeposit(chainId: number, tokenAddress: string): boolean {
  if (chainId !== TON_MAINNET_CHAIN_ID) return true;
  return isNativeTokenAddress(tokenAddress) || resolveTrustedJetton(tokenAddress) !== null;
}

export function isDepositAddressFor(
  address: string,
  family: BridgeChainFamily,
): boolean {
  switch (family) {
    case "EVM":
      return /^0x[0-9a-fA-F]{40}$/u.test(address) && !/^0x0{40}$/u.test(address);
    case "SVM":
      return /^[1-9A-HJ-NP-Za-km-z]{32,44}$/u.test(address);
    case "TVM":
      return isValidTronAddress(address);
    case "UTXO":
      return isValidBitcoinAddress(address, BITCOIN_MAINNET);
    case "TON":
      return isValidTonAddress(address);
  }
}

/** Same account, whatever the spelling its network allows. */
export function sameAddress(
  a: string,
  b: string,
  family: BridgeChainFamily,
): boolean {
  if (family === "EVM") return a.toLowerCase() === b.toLowerCase();
  if (family === "TON") {
    return (
      isValidTonAddress(a) &&
      isValidTonAddress(b) &&
      normalizeTonAddress(a) === normalizeTonAddress(b)
    );
  }
  if (family === "UTXO" && /^bc1/iu.test(a)) {
    return a.toLowerCase() === b.toLowerCase();
  }
  return a === b;
}

export type CrossQuoteResponse = {
  mode?: unknown;
  fromChain?: unknown;
  toChain?: unknown;
  fromAmount?: unknown;
  fromAddress?: unknown;
  recipient?: unknown;
  best?: {
    provider?: unknown;
    providerName?: unknown;
    fromToken?: { symbol?: unknown; decimals?: unknown } | null;
    toToken?: { symbol?: unknown; decimals?: unknown } | null;
    toAmount?: unknown;
    toAmountMin?: unknown;
    etaSeconds?: unknown;
    fromAmountUsd?: unknown;
    toAmountUsd?: unknown;
    networkCostUsd?: unknown;
    simplFeeBps?: unknown;
    providerFeeBps?: unknown;
    execution?: {
      kind?: unknown;
      address?: unknown;
      memo?: unknown;
      amount?: unknown;
      expiresAt?: unknown;
      router?: unknown;
      queryId?: unknown;
      deadline?: unknown;
      feeAddress?: unknown;
      feeBps?: unknown;
      trackingId?: unknown;
    } | null;
    lifiQuote?: unknown;
    receipt?: { correlationId?: unknown } | null;
  } | null;
};

/** The router's answer does not match what was asked. */
export class CrossQuoteMismatchError extends Error {
  constructor(what: string) {
    super(`Swap quote does not match the request (${what}).`);
    this.name = "CrossQuoteMismatchError";
  }
}

const UINT = /^[1-9][0-9]*$/u;

export type CrossQuoteContext = {
  params: BridgeQuoteParams;
  mode: "price" | "firm";
  now: number;
  bridgeChainType: (chainId: number) => BridgeChainFamily;
  readLifiQuote: (raw: RawBridgeQuote) => BridgeQuote;
};

export function toBridgeQuote(
  response: CrossQuoteResponse,
  ctx: CrossQuoteContext,
): BridgeQuote {
  const { params, mode } = ctx;
  const source = ctx.bridgeChainType(params.fromChainId);
  const destination = ctx.bridgeChainType(params.toChainId);
  const best = response.best;
  if (!best) throw new CrossQuoteMismatchError("no route");

  const recipient = params.toAddress;
  if (response.fromChain !== toSimplChainId(params.fromChainId)) {
    throw new CrossQuoteMismatchError("source network");
  }
  if (response.toChain !== toSimplChainId(params.toChainId)) {
    throw new CrossQuoteMismatchError("destination network");
  }
  if (response.fromAmount !== params.fromAmountBaseUnits) {
    throw new CrossQuoteMismatchError("amount");
  }
  if (
    typeof response.fromAddress !== "string" ||
    !sameAddress(response.fromAddress, params.fromAddress, source)
  ) {
    throw new CrossQuoteMismatchError("sender");
  }
  if (
    !recipient ||
    typeof response.recipient !== "string" ||
    !sameAddress(response.recipient, recipient, destination)
  ) {
    throw new CrossQuoteMismatchError("recipient");
  }

  if (best.provider === "lifi") {
    if (!best.lifiQuote || typeof best.lifiQuote !== "object") {
      throw new CrossQuoteMismatchError("route");
    }
    const quote = ctx.readLifiQuote(unwrapApiQuote(best.lifiQuote) as RawBridgeQuote);
    return {
      ...quote,
      // LI.FI numbers some networks differently; the screen keeps its own ids.
      fromChainId: params.fromChainId,
      toChainId: params.toChainId,
      sourceChainType: source,
      destinationChainType: destination,
      ...(typeof best.toToken?.decimals === "number"
        ? { toTokenDecimals: best.toToken.decimals }
        : {}),
      routeProvider: "lifi",
      deposit: null,
    };
  }

  const insideTon = best.provider === "stonfi";
  if (insideTon) {
    if (
      params.fromChainId !== TON_MAINNET_CHAIN_ID ||
      params.toChainId !== TON_MAINNET_CHAIN_ID ||
      // The swap message can only pay the sender.
      !sameAddress(recipient, params.fromAddress, "TON")
    ) {
      throw new CrossQuoteMismatchError("provider");
    }
  } else if (best.provider !== "near-intents") {
    throw new CrossQuoteMismatchError("provider");
  }

  const toAmount = best.toAmount;
  const toAmountMin = best.toAmountMin;
  if (
    typeof toAmount !== "string" ||
    !UINT.test(toAmount) ||
    typeof toAmountMin !== "string" ||
    !UINT.test(toAmountMin) ||
    BigInt(toAmountMin) > BigInt(toAmount)
  ) {
    throw new CrossQuoteMismatchError("received amount");
  }
  // The guaranteed amount must respect the tolerance the user picked (1 bp of
  // slack for rounding).
  const slippage = BigInt(params.slippageBps ?? 50);
  if (BigInt(toAmountMin) * 10_000n < BigInt(toAmount) * (9_999n - slippage)) {
    throw new CrossQuoteMismatchError("minimum received");
  }
  const fromDecimals = best.fromToken?.decimals;
  const toDecimals = best.toToken?.decimals;
  if (typeof fromDecimals !== "number" || typeof toDecimals !== "number") {
    throw new CrossQuoteMismatchError("token");
  }
  if (
    params.fromTokenDecimals != null &&
    params.fromTokenDecimals !== fromDecimals
  ) {
    throw new CrossQuoteMismatchError("token decimals");
  }

  let depositAddress: string | null = null;
  let expiresAt: string | null = null;
  let tonSwap: TonSwapOrder | null = null;
  if (mode === "firm" && insideTon) {
    tonSwap = readTonSwapOrder(best.execution, ctx.now);
  } else if (mode === "firm") {
    const execution = best.execution;
    if (
      execution?.kind !== "deposit" ||
      typeof execution.address !== "string" ||
      !isDepositAddressFor(execution.address, source)
    ) {
      throw new CrossQuoteMismatchError("deposit address");
    }
    if (execution.amount !== params.fromAmountBaseUnits) {
      throw new CrossQuoteMismatchError("deposit amount");
    }
    // No transfer of ours can carry a memo, and a deposit without it is lost.
    if (execution.memo != null) throw new CrossQuoteMismatchError("deposit memo");
    const expiry =
      typeof execution.expiresAt === "string" ? Date.parse(execution.expiresAt) : NaN;
    if (!Number.isFinite(expiry) || expiry <= ctx.now) {
      throw new CrossQuoteMismatchError("expired");
    }
    if (sameAddress(execution.address, params.fromAddress, source)) {
      throw new CrossQuoteMismatchError("deposit address");
    }
    depositAddress = execution.address;
    expiresAt = execution.expiresAt as string;
  }

  // On EVM the deposit is an ordinary transaction, so it takes the same
  // simulate-then-send path as every other EVM route.
  const evmTransfer = source === "EVM" && depositAddress !== null;
  const native = isNativeTokenAddress(params.fromTokenAddress);

  return {
    fromChainId: params.fromChainId,
    toChainId: params.toChainId,
    fromTokenSymbol: str(best.fromToken?.symbol),
    fromTokenDecimals: fromDecimals,
    toTokenSymbol: str(best.toToken?.symbol),
    toTokenDecimals: toDecimals,
    fromAmountBaseUnits: params.fromAmountBaseUnits,
    toAmountBaseUnits: toAmount,
    toAmountMinBaseUnits: toAmountMin,
    toolName: str(best.providerName) || (insideTon ? "STON.fi" : "NEAR Intents"),
    toolKey: insideTon ? "stonfi" : "near-intents",
    gasCostBaseUnits: insideTon ? TON_SWAP_TYPICAL_FEE_NANO.toString() : null,
    gasCostSymbol: insideTon ? TON_NATIVE_SYMBOL : null,
    gasCostDecimals: insideTon ? 9 : 18,
    feeCostBaseUnits: null,
    feeCostSymbol: null,
    feeCostDecimals: 18,
    slippage: Number(slippage) / 10_000,
    estimatedDurationSeconds:
      typeof best.etaSeconds === "number" ? best.etaSeconds : null,
    approvalAddress: null,
    transactionRequest: evmTransfer
      ? {
          to: native ? (depositAddress as string) : params.fromTokenAddress,
          data: native
            ? "0x"
            : encodeErc20TransferData(
                depositAddress as string,
                params.fromAmountBaseUnits,
              ),
          value: native ? params.fromAmountBaseUnits : "0",
          chainId: params.fromChainId,
          gasLimit: null,
          gasPrice: null,
          maxFeePerGas: null,
          maxPriorityFeePerGas: null,
        }
      : null,
    txFormat: insideTon ? "ton" : evmTransfer ? "evm" : "deposit",
    solanaTransactionData: null,
    solanaTransactionSourceField: null,
    solanaTransactionFormat: null,
    solanaTransactionByteLength: null,
    tronTransactionData: null,
    tronTransactionSourceField: null,
    tronTransactionShape: null,
    tronFromAddress: null,
    tronFeeLimit: null,
    tronNeedsApproval: false,
    executable: true,
    executionStatus: "executable",
    executionReason: "Executable transfer.",
    sourceChainType: source,
    destinationChainType: destination,
    routeProvider: insideTon ? "stonfi" : "near-intents",
    // The router keeps no deal record for these yet.
    quoteId: null,
    usd: readDepositUsd(
      best,
      Number(unitsToDecimal(BigInt(params.fromAmountBaseUnits), fromDecimals)),
      Number(unitsToDecimal(BigInt(toAmount), toDecimals)),
    ),
    deposit: insideTon
      ? null
      : {
          address: depositAddress,
          amountBaseUnits: params.fromAmountBaseUnits,
          expiresAt,
          receiptId: str(best.receipt?.correlationId) || null,
        },
    tonSwap,
  };
}

const MAX_UINT64 = (1n << 64n) - 1n;
/** Longer than any deadline the router sets. */
const TON_SWAP_MAX_LIFETIME_SECONDS = 3_600;

function readTonSwapOrder(
  execution: NonNullable<CrossQuoteResponse["best"]>["execution"],
  now: number,
): TonSwapOrder {
  if (execution?.kind !== "ton-swap") throw new CrossQuoteMismatchError("swap order");
  const { router, queryId, deadline, feeAddress, feeBps, trackingId } = execution;
  if (typeof router !== "string" || !isKnownTonSwapRouter(router)) {
    throw new CrossQuoteMismatchError("exchange contract");
  }
  if (typeof queryId !== "string" || !UINT.test(queryId) || BigInt(queryId) > MAX_UINT64) {
    throw new CrossQuoteMismatchError("swap number");
  }
  const seconds = now / 1000;
  if (
    typeof deadline !== "number" ||
    !Number.isInteger(deadline) ||
    deadline <= seconds ||
    deadline > seconds + TON_SWAP_MAX_LIFETIME_SECONDS
  ) {
    throw new CrossQuoteMismatchError("deadline");
  }
  if (
    typeof feeBps !== "number" ||
    !Number.isInteger(feeBps) ||
    feeBps < 0 ||
    feeBps > TON_SWAP_MAX_FEE_BPS ||
    (feeBps > 0 && (typeof feeAddress !== "string" || !isValidTonAddress(feeAddress)))
  ) {
    throw new CrossQuoteMismatchError("fee");
  }
  if (typeof trackingId !== "string" || !/^stonfi:[\w:-]{1,150}$/u.test(trackingId)) {
    throw new CrossQuoteMismatchError("tracking id");
  }
  return {
    router,
    queryId,
    deadline,
    feeAddress: feeBps > 0 ? (feeAddress as string) : null,
    feeBps,
    trackingId,
  };
}

function str(value: unknown): string {
  return typeof value === "string" ? value : "";
}

// ── TRON network fee ─────────────────────────────────────────────────────────

/** Energy price on TRON mainnet, sun per unit. */
const TRON_ENERGY_PRICE_SUN = 100n;
/** USDT transfer to an address that holds none yet, plus bandwidth. */
const TRC20_DEPOSIT_FEE_SUN = 13_500_000n;
/** Plain TRX transfer to a new address: 1.1 TRX activation plus bandwidth. */
const TRX_DEPOSIT_FEE_SUN = 1_400_000n;

/**
 * TRX that must stay in the wallet for this route. A contract call that runs out
 * of energy fails on-chain and still burns the TRX, so the check comes first.
 */
export function tronFeeRequiredSun(
  quote: BridgeQuote,
  isNative: boolean,
  stakedEnergy: number,
): bigint {
  let fee: bigint;
  if (quote.routeProvider === "near-intents") {
    fee = isNative ? TRX_DEPOSIT_FEE_SUN : TRC20_DEPOSIT_FEE_SUN;
  } else {
    fee =
      quote.gasCostSymbol?.toUpperCase() === "TRX" &&
      quote.gasCostBaseUnits &&
      UINT.test(quote.gasCostBaseUnits)
        ? BigInt(quote.gasCostBaseUnits)
        : 0n;
  }
  const covered = BigInt(Math.max(0, Math.floor(stakedEnergy))) * TRON_ENERGY_PRICE_SUN;
  // Bandwidth and activation are not paid with energy, so keep 1.4 TRX at least.
  const left = fee > covered ? fee - covered : 0n;
  return left > TRX_DEPOSIT_FEE_SUN ? left : TRX_DEPOSIT_FEE_SUN;
}
