// src/core/swap/swap-targets.ts
//
// Client-side guard on WHERE a swap may send the user's funds. Pure.
//
// The transaction and the approval spender are built by getsimpl-api. This list
// is defence in depth: if the API or the network path were compromised, the
// wallet still never approves or calls an unknown contract. It mirrors the
// dashboard (features/trade/domain/swapTargets.ts) and the API
// (src/trade/router/targets.ts): change all three together.

export const NATIVE_SENTINEL = "0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee";

// Every router below is also the approval spender, one address on all three chains.
const MAINNET_TARGETS: readonly string[] = [
  "0x0000000000001fF3684f28c67538d4D072C22734", // 0x AllowanceHolder
  "0x1231DEB6f5749EF6cE6943a275A1D3E7486F4EaE", // LI.FI Diamond
  "0x6131B5fae19EA4f9D964eAc0408E4408b66337b5", // KyberSwap MetaAggregationRouterV2
  "0x6A000F20005980200259B80c5102003040001068", // Velora (ParaSwap) Augustus v6.2
  "0x6352a56caadC4F1E25CD6c75970Fa768A3304e64", // OpenOcean Exchange V2
].map((address) => address.toLowerCase());

const SWAP_TARGETS: Record<number, readonly string[]> = {
  1: MAINNET_TARGETS,
  56: MAINNET_TARGETS,
  8453: MAINNET_TARGETS,
  // Testnet: Uniswap SwapRouter02.
  11155111: ["0x3bfa4769fb09eefc5a80d6e87c3b9c650f7ae48e"],
};

export function isTrustedSwapTarget(
  chainId: number,
  address: string | null | undefined,
): boolean {
  return Boolean(address) && (SWAP_TARGETS[chainId] ?? []).includes(address!.toLowerCase());
}

export function isNativeSwapToken(address: string): boolean {
  return address.toLowerCase() === NATIVE_SENTINEL;
}

/** The quote points somewhere this wallet does not send swaps to. Never signed. */
export class SwapBlockedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SwapBlockedError";
  }
}

/** Throws SwapBlockedError unless both the call and the approval go to known swap contracts. */
export function assertKnownSwapContracts(
  chainId: number,
  to: string,
  spender: string | null,
): void {
  if (!isTrustedSwapTarget(chainId, to)) {
    throw new SwapBlockedError("The swap targets an unrecognised contract.");
  }
  if (spender !== null && !isTrustedSwapTarget(chainId, spender)) {
    throw new SwapBlockedError("The approval targets an unrecognised contract.");
  }
}

function parseQuantity(value: string | undefined): bigint | null {
  if (!value) return 0n;
  return /^(0x[0-9a-fA-F]+|[0-9]+)$/.test(value) ? BigInt(value) : null;
}

/**
 * Throws SwapBlockedError unless the transaction goes to a known swap contract,
 * the approval names a known one, and the native value attached is not more
 * than what the user sells (zero when selling a token).
 */
export function assertSafeSwap(input: {
  chainId: number;
  sellToken: string;
  sellAmount: string | undefined;
  transaction: { to?: string; data?: string; value?: string } | null | undefined;
  spender: string | null;
}): void {
  const { chainId, transaction, spender } = input;

  if (!transaction?.to || !transaction.data) {
    throw new Error("The swap quote has no transaction.");
  }
  assertKnownSwapContracts(chainId, transaction.to, spender);

  const value = parseQuantity(transaction.value);
  const sell = parseQuantity(input.sellAmount);
  if (value === null || sell === null) {
    throw new SwapBlockedError("The swap carries a malformed amount.");
  }
  if (value > (isNativeSwapToken(input.sellToken) ? sell : 0n)) {
    throw new SwapBlockedError("The swap would send more than the chosen amount.");
  }
}
