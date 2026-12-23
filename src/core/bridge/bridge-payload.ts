// src/core/bridge/bridge-payload.ts
//
// getsimpl-api answers a cross-network quote made with format=v2 with an
// envelope: the fields the wallet reads sit under `legacy`, the quote id under
// `quote`. There the tokens and the costs are at the top level, not inside
// `action` and `estimate` where a plain LI.FI answer has them. Pure.

import type { SwapCosts } from "../swap/swap-amounts";

const asRecord = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" ? (value as Record<string, unknown>) : {};
const asList = (value: unknown): Record<string, unknown>[] =>
  Array.isArray(value) ? value.map(asRecord) : [];
const asPositive = (value: unknown): number | null => {
  const number = typeof value === "string" || typeof value === "number" ? Number(value) : NaN;
  return Number.isFinite(number) && number > 0 ? number : null;
};

/** A plain LI.FI-shaped answer passes through unchanged. */
export function unwrapBridgePayload(payload: unknown): Record<string, unknown> {
  const body = asRecord(payload);
  if (body.version !== 2 || !body.legacy) return body;
  return { ...unwrapApiQuote(body.legacy), quoteId: asRecord(body.quote).id };
}

/** The quote inside the envelope. The cross-network router sends the same one as `lifiQuote`. */
export function unwrapApiQuote(quote: unknown): Record<string, unknown> {
  const raw = asRecord(quote);
  const action = asRecord(raw.action);
  const estimate = asRecord(raw.estimate);
  return {
    ...raw,
    action: {
      ...action,
      fromToken: action.fromToken ?? raw.fromToken,
      toToken: action.toToken ?? raw.toToken,
    },
    estimate: {
      ...estimate,
      feeCosts: estimate.feeCosts ?? raw.feeCosts,
      gasCosts: estimate.gasCosts ?? raw.gasCosts,
    },
  };
}

export type BridgeUsd = {
  /** Dollar price of one unit. */
  sell: number | null;
  buy: number | null;
  costs: SwapCosts;
};

/** Dollar figures of a deposit route, which the router states for whole amounts. */
export function readDepositUsd(
  best: Record<string, unknown>,
  sold: number,
  received: number,
): BridgeUsd {
  const amountOf = (value: unknown) => (typeof value === "number" && value >= 0 ? value : null);
  const sellUsd = asPositive(best.fromAmountUsd);
  const buyUsd = asPositive(best.toAmountUsd);
  const share = (bps: unknown) => {
    const rate = amountOf(bps);
    return sellUsd === null || rate === null ? null : (sellUsd * rate) / 10_000;
  };
  return {
    sell: sellUsd !== null && sold > 0 ? sellUsd / sold : null,
    buy: buyUsd !== null && received > 0 ? buyUsd / received : null,
    costs: {
      network: amountOf(best.networkCostUsd),
      route: null,
      provider: share(best.providerFeeBps),
      simpl: share(best.simplFeeBps),
    },
  };
}

/** Dollar figures of an unwrapped quote, as the provider states them. */
export function readBridgeUsd(raw: Record<string, unknown>): BridgeUsd {
  const action = asRecord(raw.action);
  const estimate = asRecord(raw.estimate);
  let route = 0;
  let provider = 0;
  let simpl = 0;

  for (const cost of asList(estimate.feeCosts)) {
    const usd = asPositive(cost.amountUSD);
    if (usd === null) continue;
    const amount = asPositive(cost.amount);
    const split = asRecord(cost.feeSplit);
    const ours = amount ? (usd * (asPositive(split.integratorFee) ?? 0)) / amount : 0;
    const theirs = amount ? (usd * (asPositive(split.lifiFee) ?? 0)) / amount : 0;
    simpl += ours;
    provider += theirs;
    route += Math.max(0, usd - ours - theirs);
  }

  const gas = asList(estimate.gasCosts).map((cost) => asPositive(cost.amountUSD));
  const known = gas.filter((usd): usd is number => usd !== null);

  return {
    sell: asPositive(asRecord(action.fromToken).priceUSD),
    buy: asPositive(asRecord(action.toToken).priceUSD),
    costs: {
      network: known.length > 0 ? known.reduce((sum, usd) => sum + usd, 0) : null,
      route,
      provider,
      simpl,
    },
  };
}
