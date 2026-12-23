// src/core/swap/swap-check.ts
//
// "What would happen if I signed this now." getsimpl-api runs the approval and
// the swap on the current state of the network without sending them. Pure: the
// request is made in swap-control.service.ts.
//
// The answer decides what the review screen allows: a swap that would fail
// can't be signed, one that could not be checked can, with a warning. Anything
// that is not a clear answer counts as "could not be checked".

import { toUnits } from "./swap-amounts";

export type SwapFailReason =
  | "price_moved"
  | "insufficient_balance"
  | "approval_reset"
  | "approval_failed"
  | "reverted";

export type SwapCheck =
  /** Base units. `received` is null when the tokens arrive on another network. */
  | { status: "passes"; sold: bigint; received: bigint | null }
  | { status: "fails"; reason: SwapFailReason }
  | { status: "unknown" };

/** The swap to run, exactly as it would be signed. */
export type SwapToCheck = {
  chainId: number;
  toChainId: number;
  from: string;
  sellToken: string;
  buyToken: string;
  sellAmount: string;
  /** Contract that needs access to the sold token; null for the network's own coin. */
  spender: string | null;
  tx: { to: string; data: string; value: string };
};

const FAIL_REASONS: readonly SwapFailReason[] = [
  "price_moved",
  "insufficient_balance",
  "approval_reset",
  "approval_failed",
  "reverted",
];

export function parseSwapCheck(payload: unknown): SwapCheck {
  if (!payload || typeof payload !== "object") return { status: "unknown" };
  const body = payload as Record<string, unknown>;
  if (body.status === "fails") {
    const reason = FAIL_REASONS.find((known) => known === body.reason) ?? "reverted";
    return { status: "fails", reason };
  }
  const sold = toUnits(body.sold);
  if (body.status !== "passes" || sold === null) return { status: "unknown" };
  return { status: "passes", sold, received: toUnits(body.received) };
}

/**
 * How much less than the quoted amount really arrives, in whole percent, when it
 * is below the guaranteed minimum. The contract guarantees that minimum, so
 * getting less means the token keeps a part of every transfer. 0 = nothing kept.
 */
export function keptByToken(
  check: SwapCheck | null,
  quoted: bigint | null,
  minimum: bigint | null,
): number {
  if (check?.status !== "passes" || check.received === null) return 0;
  if (!quoted || minimum === null || check.received >= minimum) return 0;
  return Math.max(1, Number(((quoted - check.received) * 100n) / quoted));
}
