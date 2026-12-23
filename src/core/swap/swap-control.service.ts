// src/core/swap/swap-control.service.ts
//
// Talks to getsimpl-api about a swap before and after it is signed:
//   checkSwap()          runs it without sending, right before signing
//   reportSentSwap()     tells the API which quote a sent transaction used
//   loadSwapDeal()       what was promised and what the network really delivered
// None of these can block or change a transaction by failing.

import { getBatchPrices } from "../prices/simpl-market-api.service";
import { getRequiredChainById } from "../networks/chain-registry";
import { parseSwapCheck, type SwapCheck, type SwapToCheck } from "./swap-check";
import { isEvmTxHash, parseDeal, type SwapDeal } from "./swap-deals";
import { usdOf, type SwapCosts } from "./swap-amounts";
import { isNativeSwapToken } from "./swap-targets";

const API_BASE_URL = (
  import.meta.env.VITE_SIMPL_API_URL ||
  import.meta.env.VITE_SIMPL_SWAP_PROXY_URL ||
  "https://api.getsimpl.io"
)
  .trim()
  .replace(/\/+$/u, "");

const TIMEOUT_MS = 12_000;

async function request(path: string, body?: unknown): Promise<{ status: number; payload: unknown }> {
  const response = await fetch(`${API_BASE_URL}${path}`, {
    signal: AbortSignal.timeout(TIMEOUT_MS),
    ...(body === undefined
      ? {}
      : {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body),
        }),
  });
  return { status: response.status, payload: await response.json().catch(() => null) };
}

/** Never throws: no answer is "unknown". */
export async function checkSwap(swap: SwapToCheck): Promise<SwapCheck> {
  try {
    const { status, payload } = await request("/v1/trade/check", {
      ...swap,
      tx: { ...swap.tx, value: BigInt(swap.tx.value || "0").toString() },
    });
    return status === 200 ? parseSwapCheck(payload) : { status: "unknown" };
  } catch {
    return { status: "unknown" };
  }
}

// ── Prices for the review screen ────────────────────────────────────────────

/** Dollar price of one unit. Null = not known. */
export type SwapPrices = { sell: number | null; buy: number | null; coin: number | null };

export const NO_PRICES: SwapPrices = { sell: null, buy: null, coin: null };

/** Never throws. For a swap inside one network. */
export async function readSwapPrices(input: {
  chainId: number;
  sellToken: string;
  buyToken: string;
}): Promise<SwapPrices> {
  const { chainId } = input;
  const address = (token: string) => (isNativeSwapToken(token) ? null : token);
  const assets = [address(input.sellToken), address(input.buyToken), null];
  const batch = await getBatchPrices(
    [...new Set(assets)].map((token) => ({ chainId, address: token })),
  );
  const priceOf = (token: string | null): number | null => {
    const wanted = token?.toLowerCase() ?? "native";
    const price = batch?.items.find((item) => item.address?.toLowerCase() === wanted)?.price;
    return typeof price === "number" && price > 0 ? price : null;
  };
  const [sell, buy, coin] = assets.map(priceOf);
  return { sell, buy, coin };
}

/** What a swap inside one network costs, in dollars. */
export function swapCosts(input: {
  prices: SwapPrices;
  sellAmount: bigint;
  sellDecimals: number;
  networkFeeWei: bigint;
  simplFeeBps: number | undefined;
}): SwapCosts {
  const { prices, simplFeeBps } = input;
  const sold = usdOf(input.sellAmount, input.sellDecimals, prices.sell);
  return {
    network: input.networkFeeWei > 0n ? usdOf(input.networkFeeWei, 18, prices.coin) : null,
    route: null,
    provider: null,
    simpl: sold !== null && simplFeeBps !== undefined ? (sold * simplFeeBps) / 10_000 : null,
  };
}

export const nativeCoinOf = (chainId: number): { symbol: string; decimals: number } =>
  getRequiredChainById(chainId).nativeCurrency;

// ── Sent swaps ──────────────────────────────────────────────────────────────

const REPORTS_KEY = "simple:swapReports:v1";
const MAX_REPORTS = 50;
/** After this the API can no longer prove a swap it never heard of. */
const REPORT_FOR_MS = 7 * 24 * 60 * 60_000;

/** A sent swap the API has not confirmed yet. Holds public data only. */
type SwapReport = {
  owner: string;
  sentAt: number;
  body: {
    quoteId: string;
    txHash: string;
    display: {
      sellSymbol: string;
      sellDecimals: number;
      buySymbol: string;
      buyDecimals: number;
      costs: SwapCosts;
    };
  };
};

function readReports(): SwapReport[] {
  try {
    const stored = JSON.parse(localStorage.getItem(REPORTS_KEY) ?? "[]") as unknown;
    if (!Array.isArray(stored)) return [];
    return (stored as SwapReport[]).filter(
      (report) =>
        typeof report?.owner === "string" &&
        typeof report.sentAt === "number" &&
        typeof report.body?.txHash === "string",
    );
  } catch {
    return [];
  }
}

function writeReports(reports: SwapReport[]): void {
  try {
    localStorage.setItem(REPORTS_KEY, JSON.stringify(reports.slice(0, MAX_REPORTS)));
  } catch {
    // Storage full or disabled: the swap itself is not affected.
  }
}

/** Call when a swap leaves the wallet. Remembered until the API confirms it. */
export function reportSentSwap(input: {
  owner: string;
  quoteId: string | null | undefined;
  hash: string;
  display: SwapReport["body"]["display"];
}): void {
  const { owner, quoteId, hash, display } = input;
  if (!quoteId || !isEvmTxHash(hash)) return;
  writeReports([
    { owner, sentAt: Date.now(), body: { quoteId, txHash: hash, display } },
    ...readReports().filter((report) => report.body.txHash !== hash),
  ]);
  void reportPendingSwaps(owner);
}

/** Never throws. Safe to call at any time. */
export async function reportPendingSwaps(owner: string): Promise<void> {
  const waiting = readReports().filter(
    (report) => report.owner.toLowerCase() === owner.toLowerCase(),
  );
  for (const { body, sentAt } of waiting) {
    const tooOld = Date.now() - sentAt > REPORT_FOR_MS;
    const status = await request("/v1/trade/deals", body).then(
      (answer) => answer.status,
      () => 0,
    );
    // 400 and 409 are final refusals. An outage, or an API that does not have
    // the list yet (404), is tried again later.
    if (tooOld || status === 200 || status === 202 || status === 400 || status === 409) {
      writeReports(readReports().filter((report) => report.body.txHash !== body.txHash));
    }
  }
}

/** Null when the API does not know this swap. Throws when it can't be asked. */
export async function loadSwapDeal(owner: string, hash: string): Promise<SwapDeal | null> {
  await reportPendingSwaps(owner);
  const { status, payload } = await request(
    `/v1/trade/deals?owner=${encodeURIComponent(owner)}`,
  );
  if (status !== 200) throw new Error("Swap history is not available.");
  const deals = (payload as { deals?: unknown } | null)?.deals;
  const list = Array.isArray(deals) ? deals.map(parseDeal) : [];
  return list.find((deal) => deal?.hash.toLowerCase() === hash.toLowerCase()) ?? null;
}
