// src/core/swap/routed-quote.ts
//
// Reads the answer of getsimpl-api's multi-provider router (/v1/trade/quote and
// /v1/trade/price) into the shape the Swap screen already renders. Pure.

import type { ZeroXSwapPrice, ZeroXSwapQuoteTransaction } from "./zeroXSwapService";

export type RoutedSwapRequest = {
  chainId: number;
  sellToken: string;
  buyToken: string;
  sellAmount: string;
  // Null for a price: the answer then carries no transaction.
  taker: string | null;
};

export type RoutedSwap = ZeroXSwapPrice & {
  transaction?: ZeroXSwapQuoteTransaction;
};

// The router accepts 0.01% to 10%.
const MAX_ROUTER_SLIPPAGE_BPS = 1_000;

export function toRouterSlippageBps(slippageBps: number): number {
  return Math.max(1, Math.min(MAX_ROUTER_SLIPPAGE_BPS, Math.round(slippageBps)));
}

export const PROVIDER_LABELS: Record<string, string> = {
  "0x": "0x",
  lifi: "LI.FI",
  kyber: "KyberSwap",
  paraswap: "Velora",
  openocean: "OpenOcean",
  uniswap: "Uniswap",
};

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" ? (value as Record<string, unknown>) : {};
}

function text(value: unknown): string | undefined {
  return typeof value === "string" && value !== "" ? value : undefined;
}

function amount(value: unknown): string | undefined {
  const raw = text(value);
  return raw && /^[0-9]+$/.test(raw) ? raw : undefined;
}

export function parseRoutedSwap(payload: unknown, request: RoutedSwapRequest): RoutedSwap {
  const body = asRecord(payload);
  const best = asRecord(body.best);
  const buyAmount = amount(best.buyAmount);
  const minBuyAmount = amount(best.minBuyAmount);

  if (!buyAmount || !minBuyAmount) {
    throw new Error("Malformed swap quote.");
  }

  // The answer must be about the swap that was asked for.
  const same = (value: unknown, expected: string) =>
    String(value ?? "").toLowerCase() === expected.toLowerCase();
  if (
    !same(body.chainId, String(request.chainId)) ||
    !same(body.sellToken, request.sellToken) ||
    !same(body.buyToken, request.buyToken) ||
    !same(body.sellAmount, request.sellAmount) ||
    (request.taker !== null && !same(body.taker, request.taker))
  ) {
    throw new Error("The swap quote is for a different swap.");
  }

  const provider = text(best.provider) ?? "unknown";
  const tx = asRecord(best.tx);
  const to = text(tx.to);
  const data = text(tx.data);
  const feeBps = Number(body.feeBps);

  return {
    sellToken: request.sellToken,
    buyToken: request.buyToken,
    sellAmount: request.sellAmount,
    buyAmount,
    minBuyAmount,
    liquidityAvailable: true,
    totalNetworkFee: amount(best.gasWei),
    allowanceTarget: text(asRecord(best.approval).spender),
    quoteId: text(body.id),
    route: { fills: [{ source: PROVIDER_LABELS[provider] ?? provider }] },
    comparedProviders: Array.isArray(body.candidates) ? body.candidates.length : 1,
    ...(Number.isFinite(feeBps) ? { simplFeeBps: feeBps } : {}),
    ...(request.taker !== null && to && data
      ? {
          transaction: {
            to,
            data,
            value: text(tx.value) ?? "0",
            ...(text(tx.gas) ? { gas: text(tx.gas) } : {}),
          },
        }
      : {}),
  };
}

/**
 * getsimpl-api answers a 0x request made with format=v2 with an envelope: the
 * 0x fields the Swap screen reads sit under `legacy`. A plain 0x body passes
 * through unchanged.
 */
export function unwrapZeroXPayload<T extends ZeroXSwapPrice>(payload: unknown): T {
  const body = asRecord(payload);
  if (body.version !== 2) return payload as T;

  const quote = asRecord(body.quote);
  const fees = asRecord(quote.fees);
  return {
    ...asRecord(body.legacy),
    quoteId: text(quote.id),
    ...(typeof fees.simplFeeBps === "number" ? { simplFeeBps: fees.simplFeeBps } : {}),
  } as T;
}
