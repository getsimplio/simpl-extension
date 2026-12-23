// src/core/swap/swap-quote.service.ts
//
// Prices and quotes for a swap inside one EVM network.
//
//   "Sell this much"    → getsimpl-api's router: several providers compared,
//                         the best one returned with its transaction.
//   "Receive this much" → 0x only: the router has no exact-receive mode.
//
// Fees are applied by the API. Every quote passes assertSafeSwap before the
// Swap screen can see it, whichever provider built it.

import { getRequiredChainById } from "../networks/chain-registry";
import { parseRoutedSwap, toRouterSlippageBps, type RoutedSwap } from "./routed-quote";
import { assertSafeSwap, isNativeSwapToken } from "./swap-targets";
import {
  getZeroXAllowanceSpender,
  getZeroXSwapPrice,
  getZeroXSwapQuote,
  ZeroXSwapApiError,
  type GetZeroXSwapPriceParams,
  type GetZeroXSwapQuoteParams,
  type ZeroXSwapIssues,
  type ZeroXSwapPrice,
  type ZeroXSwapQuote,
} from "./zeroXSwapService";

const API_BASE_URL = (
  import.meta.env.VITE_SIMPL_API_URL ||
  import.meta.env.VITE_SIMPL_SWAP_PROXY_URL ||
  "https://api.getsimpl.io"
)
  .trim()
  .replace(/\/+$/u, "");

export type SwapPriceParams = GetZeroXSwapPriceParams & { buyDecimals: number };
export type SwapQuoteParams = GetZeroXSwapQuoteParams & { buyDecimals: number };

const isExactReceive = (params: SwapPriceParams): boolean =>
  Boolean(params.buyAmount) && params.buyAmount !== "0";

async function requestRoute(
  mode: "price" | "quote",
  params: SwapQuoteParams,
): Promise<RoutedSwap> {
  const query = new URLSearchParams({
    chainId: String(params.chainId),
    sellToken: params.sellToken,
    buyToken: params.buyToken,
    sellAmount: params.sellAmount,
    buyDecimals: String(params.buyDecimals),
  });
  if (mode === "quote") query.set("taker", params.taker);
  if (params.slippageBps !== undefined) {
    query.set("slippageBps", String(toRouterSlippageBps(params.slippageBps)));
  }

  const response = await fetch(`${API_BASE_URL}/v1/trade/${mode}?${query.toString()}`);
  const payload = (await response.json().catch(() => null)) as { message?: unknown } | null;

  if (!response.ok) {
    throw new ZeroXSwapApiError(
      typeof payload?.message === "string" ? payload.message : "Swap quote request failed",
      response.status,
      payload,
    );
  }

  return parseRoutedSwap(payload, {
    ...params,
    taker: mode === "quote" ? params.taker : null,
  });
}

async function rpcRead(chainId: number, method: string, params: unknown[]): Promise<bigint> {
  const response = await fetch(getRequiredChainById(chainId).rpcUrl, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  const { result } = (await response.json()) as { result?: unknown };
  if (typeof result !== "string" || !/^0x[0-9a-fA-F]+$/.test(result)) {
    throw new Error(`${method} returned no value.`);
  }
  return BigInt(result);
}

const word = (address: string) => address.slice(2).toLowerCase().padStart(64, "0");

// The router does not look at the wallet, so the balance is read from the chain.
// An unreadable balance is not reported as a problem: the dry run before sending
// still catches it.
async function findBalanceIssue(params: SwapPriceParams): Promise<ZeroXSwapIssues["balance"]> {
  try {
    const balance = isNativeSwapToken(params.sellToken)
      ? await rpcRead(params.chainId, "eth_getBalance", [params.taker, "latest"])
      : await rpcRead(params.chainId, "eth_call", [
          { to: params.sellToken, data: `0x70a08231${word(params.taker)}` },
          "latest",
        ]);
    return balance < BigInt(params.sellAmount)
      ? { token: params.sellToken, actual: balance.toString(), expected: params.sellAmount }
      : null;
  } catch {
    return null;
  }
}

// Same for the allowance. If it can't be read, ask for the approval.
async function findAllowanceIssue(
  params: SwapPriceParams,
  spender: string | null,
): Promise<ZeroXSwapIssues["allowance"]> {
  if (isNativeSwapToken(params.sellToken)) return null;
  if (!spender) throw new Error("The swap quote names no approval spender.");
  try {
    const allowance = await rpcRead(params.chainId, "eth_call", [
      { to: params.sellToken, data: `0xdd62ed3e${word(params.taker)}${word(spender)}` },
      "latest",
    ]);
    return allowance < BigInt(params.sellAmount)
      ? { actual: allowance.toString(), spender }
      : null;
  } catch {
    return { spender };
  }
}

export async function getSwapPrice(params: SwapPriceParams): Promise<ZeroXSwapPrice> {
  if (isExactReceive(params)) return getZeroXSwapPrice(params);

  const [price, balance] = await Promise.all([
    requestRoute("price", params).catch((error: unknown) => {
      // An API without the price-only route yet: same comparison via the quote.
      if (error instanceof ZeroXSwapApiError && error.status === 404) {
        return requestRoute("quote", params);
      }
      throw error;
    }),
    findBalanceIssue(params),
  ]);

  return { ...price, issues: { allowance: null, balance } };
}

export async function getSwapQuote(params: SwapQuoteParams): Promise<ZeroXSwapQuote> {
  const exactReceive = isExactReceive(params);
  const quote = exactReceive
    ? await getZeroXSwapQuote(params)
    : await requestRoute("quote", params);
  const spender = getZeroXAllowanceSpender(quote);

  assertSafeSwap({
    chainId: params.chainId,
    sellToken: params.sellToken,
    sellAmount: quote.sellAmount,
    transaction: quote.transaction,
    spender,
  });

  const checked = quote as ZeroXSwapQuote;
  if (exactReceive) return checked;
  return { ...checked, issues: { allowance: await findAllowanceIssue(params, spender) } };
}
