// src/core/bridge/cross-route.service.ts
//
// Client of the Simpl cross router (getsimpl-api docs/trade-api.md):
//   POST /v1/trade/cross/quote     best route across providers
//   GET  /v1/trade/cross/tokens    tokens on Bitcoin and TON
//   GET  /v1/trade/cross/status    progress of a deposit swap
//   POST /v1/trade/cross/deposit   optional hint that the deposit was sent
//
// The router covers every pair the LI.FI endpoint covers and adds Bitcoin, TON
// and swaps inside TRON. While the router is not deployed, or fails, pairs that
// LI.FI serves fall back to its own endpoint, so nothing that worked stops.

import { SwapBlockedError } from "../swap/swap-targets";
import {
  BITCOIN_MAINNET_CHAIN_ID,
  TON_MAINNET_CHAIN_ID,
} from "../networks/chain-registry";
import { displayTonNativeName, displayTonNativeSymbol } from "../../chains/ton/ton.tokens";
import {
  API_BASE_URL,
  BridgeHttpError,
  BridgeQuoteError,
  NoBridgeRouteError,
  bridgeChainType,
  bridgeDebugLog,
  classifyQuoteError,
  fetchJson,
  getBridgeChains,
  getBridgeQuote,
  getBridgeStatus,
  getBridgeTokens,
  readLifiQuote,
  type BridgeChain,
  type BridgeQuote,
  type BridgeQuoteParams,
  type BridgeStatusResult,
  type BridgeToken,
} from "./lifi-bridge.service";
import {
  CrossQuoteMismatchError,
  canSendDeposit,
  isCrossRouterOnlyChain,
  isForeignToRouter,
  lifiCanServe,
  toBridgeQuote,
  toSimplChainId,
  type CrossQuoteResponse,
} from "./cross-quote";
import { LIFI_NATIVE_ADDRESS } from "./lifi-constants";
import { formatUnits } from "ethers";
import { t } from "../../i18n";

/** The router waits up to 13 s for a slow provider. */
const QUOTE_TIMEOUT_MS = 25_000;

const ROUTER_ONLY_CHAINS: BridgeChain[] = [
  {
    id: BITCOIN_MAINNET_CHAIN_ID,
    key: "bitcoin",
    name: "Bitcoin",
    chainType: "UTXO",
    logoUrl: null,
    nativeSymbol: "BTC",
    blockExplorerUrl: null,
    signable: true,
  },
  {
    id: TON_MAINNET_CHAIN_ID,
    key: "ton",
    name: "TON",
    chainType: "TON",
    logoUrl: null,
    nativeSymbol: displayTonNativeSymbol("TON"),
    blockExplorerUrl: null,
    signable: true,
  },
];

const BITCOIN_TOKEN: BridgeToken = {
  chainId: BITCOIN_MAINNET_CHAIN_ID,
  address: LIFI_NATIVE_ADDRESS,
  symbol: "BTC",
  name: "Bitcoin",
  decimals: 8,
  logoUrl: null,
  priceUsd: null,
  isNative: true,
};

export async function getSwapChains(): Promise<BridgeChain[]> {
  const lifi = await getBridgeChains();
  return [...lifi, ...ROUTER_ONLY_CHAINS];
}

type RawCrossToken = {
  chainId?: unknown;
  address?: unknown;
  isNative?: unknown;
  symbol?: unknown;
  decimals?: unknown;
  priceUsd?: unknown;
};

/** Tokens on Bitcoin or TON. Empty while the router does not serve the network. */
async function getRouterTokens(
  chainId: number,
  side: "from" | "to",
): Promise<BridgeToken[]> {
  const data = await fetchJson<{ tokens?: RawCrossToken[] }>(
    `${API_BASE_URL}/v1/trade/cross/tokens?chain=${chainId}`,
  );
  const rows = Array.isArray(data?.tokens) ? data.tokens : [];
  const tokens = rows.flatMap((raw): BridgeToken[] => {
    if (raw.chainId !== chainId) return [];
    if (typeof raw.symbol !== "string" || typeof raw.decimals !== "number") return [];
    const isNative = raw.isNative === true;
    if (!isNative && typeof raw.address !== "string") return [];
    const ton = chainId === TON_MAINNET_CHAIN_ID && isNative;
    return [
      {
        chainId,
        address: isNative ? LIFI_NATIVE_ADDRESS : (raw.address as string),
        symbol: ton ? displayTonNativeSymbol(raw.symbol) : raw.symbol,
        name: ton ? displayTonNativeName("Toncoin") : raw.symbol,
        decimals: raw.decimals,
        logoUrl: null,
        priceUsd: typeof raw.priceUsd === "number" ? raw.priceUsd : null,
        isNative,
      },
    ];
  });
  // LI.FI can pay out in BTC but not take it, so Bitcoin stays a choice to receive
  // even when the deposit provider is off and lists nothing.
  if (chainId === BITCOIN_MAINNET_CHAIN_ID) {
    return side === "to" || tokens.length > 0 ? [BITCOIN_TOKEN] : [];
  }
  return side === "to"
    ? tokens
    : tokens.filter((token) => canSendDeposit(chainId, token.address));
}

export async function getSwapTokens(
  chainId: number,
  side: "from" | "to",
): Promise<BridgeToken[]> {
  return isCrossRouterOnlyChain(chainId)
    ? getRouterTokens(chainId, side)
    : getBridgeTokens(chainId);
}

/**
 * Bitcoin and TON tokens for the token picker. A network that the router does not
 * serve right now is left out instead of being offered as a dead choice.
 */
export async function getRouterOnlyTokens(
  side: "from" | "to",
): Promise<BridgeToken[]> {
  const lists = await Promise.all(
    ROUTER_ONLY_CHAINS.map((chain) => getRouterTokens(chain.id, side).catch(() => [])),
  );
  return lists.flat();
}

// ── Quote ────────────────────────────────────────────────────────────────────

function errorCode(error: BridgeHttpError): string {
  const raw = error.bodyJson?.error;
  const code =
    raw && typeof raw === "object" ? (raw as { code?: unknown }).code : raw;
  return typeof code === "string" ? code.toUpperCase() : "";
}

/** The provider's own floor, when that is why there is no route. */
function readMinimum(error: BridgeHttpError, params: BridgeQuoteParams): string | null {
  const raw = error.bodyJson?.error as
    | { details?: { minAmount?: unknown; minUsd?: unknown } }
    | undefined;
  const { minAmount, minUsd } = raw?.details ?? {};
  if (
    typeof minAmount === "string" &&
    /^[1-9]\d{0,38}$/u.test(minAmount) &&
    params.fromTokenDecimals != null
  ) {
    return `${formatUnits(minAmount, params.fromTokenDecimals)} ${params.fromTokenSymbol ?? ""}`.trim();
  }
  return typeof minUsd === "number" && minUsd > 0 ? `$${minUsd}` : null;
}

/** The router itself is missing or broken, as opposed to having no route. */
function isRouterUnavailable(error: unknown): boolean {
  if (error instanceof BridgeHttpError) {
    if (error.status === 404) return errorCode(error) === "NOT_FOUND";
    return error.status >= 500;
  }
  // Network failure or timeout. A mismatching answer is not an outage.
  return !(error instanceof CrossQuoteMismatchError);
}

export type RouteQuoteOptions = {
  mode: "price" | "firm";
  /** Provider the user reviewed. Required to get a firm quote from the router. */
  provider?: BridgeQuote["routeProvider"];
};

export async function getRouteQuote(
  params: BridgeQuoteParams,
  options: RouteQuoteOptions,
): Promise<BridgeQuote> {
  // Reviewed on the LI.FI endpoint (router unavailable then): stay on it.
  if (options.mode === "firm" && !options.provider) return getBridgeQuote(params);
  if (isForeignToRouter(params)) return getBridgeQuote(params);

  const depositOk = canSendDeposit(params.fromChainId, params.fromTokenAddress);
  if (!depositOk && !lifiCanServe(params)) {
    throw new BridgeQuoteError(
      "invalidToken",
      "Swapping this token isn't available yet. Swap the network's own coin instead.",
    );
  }
  const provider = options.provider ?? (depositOk ? undefined : "lifi");

  try {
    const response = await fetchJson<CrossQuoteResponse>(
      `${API_BASE_URL}/v1/trade/cross/quote`,
      {
        method: "POST",
        timeoutMs: QUOTE_TIMEOUT_MS,
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          fromChain: toSimplChainId(params.fromChainId),
          toChain: toSimplChainId(params.toChainId),
          fromToken: params.fromTokenAddress,
          toToken: params.toTokenAddress,
          fromAmount: params.fromAmountBaseUnits,
          fromAddress: params.fromAddress,
          toAddress: params.toAddress,
          slippageBps: params.slippageBps,
          mode: options.mode,
          ...(provider ? { provider } : {}),
        }),
      },
    );
    return toBridgeQuote(response, {
      params,
      mode: options.mode,
      now: Date.now(),
      bridgeChainType,
      readLifiQuote,
    });
  } catch (error) {
    bridgeDebugLog("cross:quote-error", {
      fromChain: params.fromChainId,
      toChain: params.toChainId,
      kind: error instanceof Error ? error.name : "unknown",
    });
    if (error instanceof SwapBlockedError) throw error;
    if (isRouterUnavailable(error)) {
      // A firm request keeps its provider: a different route is a different deal.
      if (lifiCanServe(params) && provider !== "near-intents") {
        return getBridgeQuote(params);
      }
      if (error instanceof BridgeHttpError && error.status === 404) {
        throw new NoBridgeRouteError();
      }
      throw error;
    }
    if (error instanceof BridgeHttpError) {
      if (error.status === 404) {
        const minimum = readMinimum(error, params);
        if (minimum) {
          throw new BridgeQuoteError("amountTooLow", t("bridge.minimumNow", { amount: minimum }), 404);
        }
        throw new NoBridgeRouteError();
      }
      throw classifyQuoteError(error, params);
    }
    throw new BridgeQuoteError(
      "failed",
      "The swap provider returned a quote that doesn't match your request. Nothing was sent. Try again.",
    );
  }
}

// ── Progress of a routed swap ─────────────────────────────────────────────────

export type RouteStatusResult = BridgeStatusResult & {
  /** The provider sent the coins back instead of completing the swap. */
  refunded: boolean;
};

export async function getRouteStatus(params: {
  txHash: string;
  fromChainId: number;
  toChainId: number;
  bridgeKey?: string | null;
  depositAddress?: string | null;
  trackingId?: string | null;
}): Promise<RouteStatusResult> {
  const { depositAddress, trackingId } = params;
  if (!depositAddress && !trackingId) {
    return { ...(await getBridgeStatus(params)), refunded: false };
  }
  const search = new URLSearchParams(
    trackingId ? { trackingId } : { depositAddress: depositAddress as string },
  );
  const raw = await fetchJson<{
    status?: string;
    substatus?: string | null;
    receiving?: { txHash?: string | null } | null;
  }>(`${API_BASE_URL}/v1/trade/cross/status?${search.toString()}`);
  const status = (raw?.status ?? "").toUpperCase();
  return {
    status:
      status === "DONE" || status === "FAILED" || status === "NOT_FOUND"
        ? status
        : "PENDING",
    receivingTxHash: raw?.receiving?.txHash ?? null,
    refunded: raw?.substatus === "REFUNDED",
  };
}

/** Speeds the swap up; the provider also finds the deposit without it. */
export async function reportDeposit(
  depositAddress: string,
  txHash: string,
): Promise<void> {
  try {
    await fetchJson(`${API_BASE_URL}/v1/trade/cross/deposit`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ depositAddress, txHash }),
    });
  } catch {
    // Best effort by design.
  }
}
