// src/core/swap/swap-deals.ts
//
// One finished or running swap as getsimpl-api measured it on the network: what
// was promised and what really arrived. Pure: requests are in
// swap-control.service.ts.

import { NO_COSTS, toUnits, type SwapCosts } from "./swap-amounts";

const DEAL_STATUSES = [
  "pending",
  "moving",
  "refunding",
  "done",
  "partial",
  "refunded",
  "failed",
  "unknown",
] as const;

export type SwapDealStatus = (typeof DEAL_STATUSES)[number];

export type SwapDealSide = {
  chainId: number;
  /** Null for a token the API could not name by address. */
  token: string | null;
  symbol: string;
  decimals: number;
};

/** Amounts are base units. Null = not measured. */
export type SwapDeal = {
  hash: string;
  status: SwapDealStatus;
  provider: string;
  feeBps: number | null;
  costs: SwapCosts;
  sell: SwapDealSide & { quoted: bigint; actual: bigint | null };
  buy: SwapDealSide & { quoted: bigint; min: bigint | null };
  received: (Omit<SwapDealSide, "token"> & { amount: bigint; hash: string | null }) | null;
  /** Paid to the first network, in its own coin. */
  networkFee: bigint | null;
  sentAt: number;
  finishedAt: number | null;
};

/** Still changing by itself. */
export const isDealOpen = (status: SwapDealStatus): boolean =>
  status === "pending" || status === "moving" || status === "refunding";

const HASH_RE = /^0x[0-9a-fA-F]{64}$/;
export const isEvmTxHash = (hash: string): boolean => HASH_RE.test(hash);

const asRecord = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" ? (value as Record<string, unknown>) : {};
const asText = (value: unknown): string | null =>
  typeof value === "string" && value !== "" ? value : null;
const asNumber = (value: unknown): number | null =>
  typeof value === "number" && Number.isFinite(value) ? value : null;
const asTime = (value: unknown): number | null => {
  const time = typeof value === "string" ? Date.parse(value) : NaN;
  return Number.isFinite(time) ? time : null;
};

function parseSide(raw: Record<string, unknown>): SwapDealSide | null {
  const chainId = asNumber(raw.chainId);
  const decimals = asNumber(raw.decimals);
  const symbol = asText(raw.symbol);
  if (chainId === null || decimals === null || symbol === null) return null;
  return { chainId, decimals, symbol, token: asText(raw.token) };
}

export function parseDeal(payload: unknown): SwapDeal | null {
  const raw = asRecord(payload);
  const rawSell = asRecord(raw.sell);
  const rawBuy = asRecord(raw.buy);
  const rawReceived = asRecord(raw.received);
  const rawCosts = asRecord(raw.costs);

  const status = DEAL_STATUSES.find((known) => known === raw.status);
  const hash = asText(rawSell.txHash);
  const sell = parseSide(rawSell);
  const buy = parseSide(rawBuy);
  const quotedSell = toUnits(rawSell.quotedAmount);
  const quotedBuy = toUnits(rawBuy.quotedAmount);
  const sentAt = asTime(raw.sentAt) ?? asTime(raw.createdAt);
  if (!status || !hash || !isEvmTxHash(hash) || !sell || !buy || !quotedSell || !quotedBuy || sentAt === null) {
    return null;
  }

  const received = parseSide(rawReceived);
  const receivedAmount = toUnits(rawReceived.amount);

  return {
    hash,
    status,
    provider: asText(raw.provider) ?? "",
    feeBps: asNumber(raw.feeBps),
    costs: raw.costs
      ? {
          network: asNumber(rawCosts.network),
          route: asNumber(rawCosts.route),
          provider: asNumber(rawCosts.provider),
          simpl: asNumber(rawCosts.simpl),
        }
      : NO_COSTS,
    sell: { ...sell, quoted: quotedSell, actual: toUnits(rawSell.actualAmount) },
    buy: { ...buy, quoted: quotedBuy, min: toUnits(rawBuy.minAmount) },
    received:
      received && receivedAmount !== null
        ? {
            chainId: received.chainId,
            symbol: received.symbol,
            decimals: received.decimals,
            amount: receivedAmount,
            hash: asText(rawReceived.txHash),
          }
        : null,
    networkFee: toUnits(raw.networkFee),
    sentAt,
    finishedAt: asTime(raw.finishedAt),
  };
}

/** Received minus promised, in base units; null when the two can't be compared. */
export function dealDifference(deal: SwapDeal): bigint | null {
  const { received, buy } = deal;
  if (deal.status !== "done" || !received) return null;
  if (received.symbol !== buy.symbol || received.decimals !== buy.decimals) return null;
  return received.amount - buy.quoted;
}
