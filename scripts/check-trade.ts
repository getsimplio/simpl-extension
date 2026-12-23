// scripts/check-trade.ts
//
// Unit smoke for the swap/bridge reliability layer (Stage 6): quote model, fee
// matrix, slippage/price-impact policy, preflight, error taxonomy, statuses.
// Run: npm run check:trade

import {
  isQuoteExpired,
  computeMinReceived,
  isQuoteConfirmable,
  highestWarningLevel,
  type SimplQuote,
} from "../src/core/trade/quote-model";
import {
  getFeePolicy,
  feeIsProductionSafe,
  isSimplFeeBpsValid,
  FEE_MATRIX,
} from "../src/core/trade/fee-policy";
import {
  evaluateSlippage,
  evaluatePriceImpact,
  clampSlippageBps,
  ABSOLUTE_MAX_SLIPPAGE_BPS,
  HARD_MAX_SLIPPAGE_BPS,
} from "../src/core/trade/slippage-policy";
import { runPreflight, type PreflightContext } from "../src/core/trade/preflight";
import { classifyTradeError, normalizeTradeError } from "../src/core/trade/trade-errors";
import { getTradeStatusInfo } from "../src/core/trade/trade-status";
import {
  parseTradeApiResponse,
  adaptLegacyZeroX,
  adaptLegacyLifi,
  mergeWarnings,
  isTradeQuoteExpired,
  isTradeQuoteConfirmable,
  TradeQuoteParseError,
  type SimplTradeWarning,
} from "../src/core/trade/quote-response";
import { parseRoutedSwap, toRouterSlippageBps, unwrapZeroXPayload } from "../src/core/swap/routed-quote";
import { keptByToken, parseSwapCheck } from "../src/core/swap/swap-check";
import { dealDifference, isDealOpen, parseDeal } from "../src/core/swap/swap-deals";
import { formatUsd, shortAmount, shortUnits, totalCosts, unitsToDecimal } from "../src/core/swap/swap-amounts";
import { readBridgeUsd, unwrapBridgePayload } from "../src/core/bridge/bridge-payload";
import { assertKnownSwapContracts, assertSafeSwap, isTrustedSwapTarget, NATIVE_SENTINEL, SwapBlockedError } from "../src/core/swap/swap-targets";

let failures = 0;
function check(name: string, passed: boolean, detail?: string): void {
  if (passed) console.log(`  ✓ ${name}`);
  else {
    failures += 1;
    console.log(`  ✗ ${name}${detail ? ` — ${detail}` : ""}`);
  }
}

const NOW = 1_000_000;

function makeQuote(over: Partial<SimplQuote> = {}): SimplQuote {
  return {
    id: "q1",
    kind: "swap",
    provider: "zeroex",
    fromChainId: 1,
    toChainId: 1,
    fromToken: { symbol: "USDC", decimals: 6, amount: "1000000" },
    toToken: { symbol: "WETH", decimals: 18, estimatedAmount: "500000000000000", amount: "500000000000000" },
    fees: {},
    slippageBps: 50,
    expiresAt: NOW + 30_000,
    warnings: [],
    simulation: { status: "passed" },
    ...over,
  };
}

console.log("START SWAP/BRIDGE RELIABILITY CHECK\n");

// ── Quote model ──────────────────────────────────────────────────────────────
console.log("Quote model:");
check("fresh quote not expired", !isQuoteExpired(makeQuote(), NOW));
check("past-expiry quote is expired", isQuoteExpired(makeQuote({ expiresAt: NOW - 1 }), NOW));
check("minReceived applies slippage", computeMinReceived("1000000", 50) === "995000");
check("confirmable when fresh + passed", isQuoteConfirmable(makeQuote(), NOW));
check("not confirmable when expired", !isQuoteConfirmable(makeQuote({ expiresAt: NOW - 1 }), NOW));
check("not confirmable with blocked warning",
  !isQuoteConfirmable(makeQuote({ warnings: [{ code: "X", level: "blocked", message: "no" }] }), NOW));
check("not confirmable when simulation failed",
  !isQuoteConfirmable(makeQuote({ simulation: { status: "failed" } }), NOW));
check("highest warning level surfaced",
  highestWarningLevel(makeQuote({ warnings: [{ code: "a", level: "info", message: "" }, { code: "b", level: "danger", message: "" }] })) === "danger");

// ── Fee matrix ───────────────────────────────────────────────────────────────
console.log("\nFee enforcement matrix:");
check("0x swap fee is provider_enforced", getFeePolicy("zeroex", "swap")?.enforcement === "provider_enforced");
check("LI.FI fee is backend_authoritative (NOT client)", getFeePolicy("lifi", "bridge")?.enforcement === "backend_authoritative");
check("Jupiter fee is backend_authoritative", getFeePolicy("jupiter", "swap")?.enforcement === "backend_authoritative");
check("router fee is backend_authoritative", getFeePolicy("router", "swap")?.enforcement === "backend_authoritative");
check("0x fee is production-safe", feeIsProductionSafe(getFeePolicy("zeroex", "swap")!));
check("LI.FI fee is production-safe", feeIsProductionSafe(getFeePolicy("lifi", "bridge")!));
check("router fee is production-safe", feeIsProductionSafe(getFeePolicy("router", "swap")!));
check("every fee policy requiring production is proxy/provider enforced",
  FEE_MATRIX.filter((p) => p.allowProduction && p.enforcement !== "unsupported")
    .every((p) => p.enforcement === "provider_enforced" || p.enforcement === "backend_authoritative"));
check("fee bps bounds: 50 valid, 5000 invalid", isSimplFeeBpsValid(50) && !isSimplFeeBpsValid(5000));

// ── Slippage / price impact ─────────────────────────────────────────────────
console.log("\nSlippage / price impact:");
check("default slippage → info", evaluateSlippage(50).level === "info");
check("elevated slippage → warning", evaluateSlippage(200).level === "warning");
check("high slippage → danger + requires ack", (() => { const d = evaluateSlippage(800); return d.level === "danger" && d.requiresAcknowledgement === true && !d.allowed; })());
check("high slippage allowed WITH ack", evaluateSlippage(800, { acknowledged: true }).allowed);
check("absurd slippage (50%) → blocked", !evaluateSlippage(5000).allowed && evaluateSlippage(5000).level === "blocked");
check("clamp never exceeds absolute max", clampSlippageBps(5000) === ABSOLUTE_MAX_SLIPPAGE_BPS);
check("clamp floors at ≥1", clampSlippageBps(0) === 1);
check("HARD_MAX < ABSOLUTE_MAX", HARD_MAX_SLIPPAGE_BPS < ABSOLUTE_MAX_SLIPPAGE_BPS);
check("price impact 0.5% → info", evaluatePriceImpact(0.5).level === "info");
check("price impact 2% → warning", evaluatePriceImpact(2).level === "warning");
check("price impact 7% → danger + ack", evaluatePriceImpact(7).requiresAcknowledgement === true);
check("price impact 20% → blocked", !evaluatePriceImpact(20).allowed);
check("unknown price impact → not blocked, unavailable", evaluatePriceImpact(undefined).allowed);

// ── Preflight ────────────────────────────────────────────────────────────────
console.log("\nPreflight:");
const okCtx: PreflightContext = {
  quote: makeQuote(),
  nowMs: NOW,
  walletUnlocked: true,
  watchOnly: false,
  riskPassed: true,
  onCorrectChain: true,
  hasEnoughBalance: true,
  hasEnoughGas: true,
  allowanceSufficient: true,
};
check("clean context passes preflight", runPreflight(okCtx).ok);
check("watch-only blocks", !runPreflight({ ...okCtx, watchOnly: true }).ok);
check("locked blocks", !runPreflight({ ...okCtx, walletUnlocked: false }).ok);
check("risk-not-passed blocks", !runPreflight({ ...okCtx, riskPassed: false }).ok);
check("insufficient gas blocks", !runPreflight({ ...okCtx, hasEnoughGas: false }).ok);
check("expired quote blocks", !runPreflight({ ...okCtx, quote: makeQuote({ expiresAt: NOW - 1 }) }).ok);
check("simulation failed blocks", !runPreflight({ ...okCtx, quote: makeQuote({ simulation: { status: "failed" } }) }).ok);
check("extreme price impact blocks", !runPreflight({ ...okCtx, quote: makeQuote({ priceImpact: 20 }) }).ok);
check("approval-required is a warning, not a block",
  (() => { const r = runPreflight({ ...okCtx, allowanceSufficient: false }); return r.ok && r.warnings.some((w) => w.code === "ALLOWANCE_REQUIRED"); })());
check("bridge invalid destination blocks",
  !runPreflight({ ...okCtx, quote: makeQuote({ kind: "bridge", toChainId: 8453 }), destinationAddressValid: false }).ok);

// ── Error taxonomy ────────────────────────────────────────────────────────────
console.log("\nError taxonomy:");
check("insufficient funds → INSUFFICIENT_BALANCE", classifyTradeError("insufficient funds for transfer") === "INSUFFICIENT_BALANCE");
check("user rejected → TX_REJECTED", classifyTradeError(new Error("User rejected the request")) === "TX_REJECTED");
check("blockhash expired → QUOTE_EXPIRED", classifyTradeError("Blockhash not found") === "QUOTE_EXPIRED");
check("no route → ROUTE_UNAVAILABLE", classifyTradeError("No route found") === "ROUTE_UNAVAILABLE");
check("429 → PROVIDER_RATE_LIMITED", classifyTradeError("HTTP 429 too many requests") === "PROVIDER_RATE_LIMITED");
check("unknown → UNKNOWN_ERROR", classifyTradeError("weird gibberish xyz") === "UNKNOWN_ERROR");
const norm = normalizeTradeError(new Error("execution reverted: 0xdeadbeef secret payload"));
check("normalized message never leaks the raw payload",
  !norm.message.includes("0xdeadbeef") && !norm.technical.includes("0xdeadbeef"));
check("normalized error has a retry strategy", typeof norm.retry === "string");

// ── Statuses ──────────────────────────────────────────────────────────────────
console.log("\nStatuses:");
check("quote_expired can retry", getTradeStatusInfo("quote_expired").canRetry);
check("transaction_confirmed is terminal", getTradeStatusInfo("transaction_confirmed").terminal);
check("bridge_waiting_destination is non-terminal", !getTradeStatusInfo("bridge_waiting_destination").terminal);

// ── getsimpl-api v2 quote parser (format=v2 migration) ───────────────────────
console.log("\nv2 quote parser:");

// A v2 envelope is normalized from its inner `quote`, and top-level warnings merge in.
const v2 = parseTradeApiResponse(
  {
    version: 2,
    quote: {
      kind: "swap",
      provider: "zeroex",
      fromToken: { symbol: "USDC", amount: "1000000" },
      toToken: { symbol: "WETH", estimatedAmount: "5", minAmount: "4" },
      fees: { simplFeeBps: 50, providerFee: "10", networkFee: "20", totalFeeUsd: 1.5 },
      expiresAt: NOW + 30_000,
    },
    warnings: [{ code: "SLIPPAGE_HIGH", level: "warning", message: "high" }],
  },
  { kind: "swap", provider: "zeroex" },
);
check("v2 envelope → normalized quote", v2.provider === "zeroex" && v2.toToken.estimatedAmount === "5");
check("v2 fee breakdown preserved", v2.fees.simplFeeBps === 50 && v2.fees.totalFeeUsd === 1.5);
check("v2 envelope-level warnings merge into quote", v2.warnings.some((w) => w.code === "SLIPPAGE_HIGH"));
check("v2 quote NOT flagged legacy", v2.legacy !== true);

// A directly-normalized quote (no envelope) parses too.
const direct = parseTradeApiResponse(
  { kind: "bridge", provider: "lifi", fromToken: { symbol: "USDC" }, toToken: { symbol: "USDC" }, fees: {} },
  { kind: "bridge", provider: "lifi" },
);
check("direct normalized quote parses", direct.kind === "bridge" && direct.provider === "lifi");

// Legacy raw 0x → adapter path; simplFee is UNAVAILABLE (never assumed 0).
const legacyZx = parseTradeApiResponse(
  {
    sellToken: "0xUSDC",
    buyToken: "0xWETH",
    buyAmount: "5",
    minBuyAmount: "4",
    totalNetworkFee: "20",
    fees: { integratorFee: { amount: "10", token: "0xUSDC", type: "volume" } },
    issues: { allowance: { spender: "0xspender" } },
    transaction: { to: "0x", data: "0x" },
  },
  { kind: "swap", provider: "zeroex" },
);
check("legacy 0x adapts via fallback", legacyZx.legacy === true && legacyZx.provider === "zeroex");
check("legacy 0x maps buyAmount → estimatedAmount", legacyZx.toToken.estimatedAmount === "5");
check("legacy 0x maps totalNetworkFee → networkFee", legacyZx.fees.networkFee === "20");
check("legacy 0x maps integratorFee → providerFee", legacyZx.fees.providerFee === "10");
check("legacy 0x simplFee is UNAVAILABLE (not 0)", legacyZx.fees.simplFeeBps === undefined && legacyZx.fees.simplFeeAmount === undefined);
check("legacy 0x surfaces the approval spender", legacyZx.approval?.spender === "0xspender");
check("adaptLegacyZeroX direct call agrees", adaptLegacyZeroX({ buyAmount: "5" }).toToken.estimatedAmount === "5");

// Legacy raw LI.FI → adapter path.
const legacyLifi = parseTradeApiResponse(
  { fromChainId: 1, toChainId: 8453, fromToken: { symbol: "USDC" }, toToken: { symbol: "USDC" }, feeCostBaseUnits: "12", txRequest: { to: "0x" } },
  { kind: "bridge", provider: "lifi" },
);
check("legacy LI.FI adapts via fallback", legacyLifi.legacy === true && legacyLifi.fees.providerFee === "12");
check("adaptLegacyLifi direct call agrees", adaptLegacyLifi({ feeCostBaseUnits: "9" }).fees.providerFee === "9");

// Unknown shapes fail loudly (never silently mis-parsed).
let threw = false;
try {
  parseTradeApiResponse({ totally: "unknown" }, { kind: "swap", provider: "zeroex" });
} catch (e) {
  threw = e instanceof TradeQuoteParseError;
}
check("unknown shape throws TradeQuoteParseError", threw);

// Warning de-dup (first wins).
const a: SimplTradeWarning[] = [{ code: "X", level: "warning", message: "1" }];
const b: SimplTradeWarning[] = [{ code: "X", level: "danger", message: "2" }, { code: "Y", level: "info", message: "3" }];
const merged = mergeWarnings(a, b);
check("mergeWarnings de-dupes by code, first wins", merged.length === 2 && merged[0].message === "1");

// Confirmability mirrors the reliability layer.
check("v2 fresh quote is confirmable", isTradeQuoteConfirmable(v2, NOW));
check("expired v2 quote not confirmable", !isTradeQuoteConfirmable({ ...v2, expiresAt: NOW - 1 }, NOW));
check("blocked-warning quote not confirmable",
  !isTradeQuoteConfirmable({ ...v2, warnings: [{ code: "B", level: "blocked", message: "no" }] }, NOW));
check("isTradeQuoteExpired agrees with expiry", isTradeQuoteExpired({ expiresAt: NOW - 1 }, NOW) && !isTradeQuoteExpired({ expiresAt: NOW + 1 }, NOW));

// ── Multi-provider router quote + contract allowlist ─────────────────────────
console.log("\nRouter quote:");
const USDC = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
const VELORA = "0x6A000F20005980200259B80c5102003040001068";
const TAKER = "0x1111111111111111111111111111111111111111";
const routeRequest = { chainId: 8453, sellToken: USDC, buyToken: NATIVE_SENTINEL, sellAmount: "1000000", taker: TAKER };
const routeBody = {
  id: "q", chainId: "8453", sellToken: USDC.toLowerCase(), buyToken: NATIVE_SENTINEL, sellAmount: "1000000", taker: TAKER, feeBps: 20,
  best: {
    provider: "paraswap", buyAmount: "500", minBuyAmount: "490", gasWei: "7",
    tx: { to: VELORA, data: "0xabcd", value: "0", gas: "210000" }, approval: { spender: VELORA, required: true },
  },
  candidates: [{ provider: "paraswap" }, { provider: "lifi" }],
};
const throwsWith = (run: () => unknown, kind: new (message: string) => Error = Error): boolean => {
  try { run(); return false; } catch (error) { return error instanceof kind; }
};
const routed = parseRoutedSwap(routeBody, routeRequest);
check("amounts, network fee and simpl fee are read",
  routed.buyAmount === "500" && routed.minBuyAmount === "490" && routed.totalNetworkFee === "7" && routed.simplFeeBps === 20);
check("winner is named and the comparison counted",
  routed.route?.fills?.[0]?.source === "Velora" && routed.comparedProviders === 2);
check("transaction and spender are read", routed.transaction?.to === VELORA && routed.allowanceTarget === VELORA);
check("an answer for another amount is refused", throwsWith(() => parseRoutedSwap(routeBody, { ...routeRequest, sellAmount: "2" })));
check("an answer for another wallet is refused", throwsWith(() => parseRoutedSwap(routeBody, { ...routeRequest, taker: USDC })));
check("an answer for another network is refused", throwsWith(() => parseRoutedSwap(routeBody, { ...routeRequest, chainId: 1 })));
check("a price never carries a transaction", parseRoutedSwap(routeBody, { ...routeRequest, taker: null }).transaction === undefined);
check("a body without amounts is refused", throwsWith(() => parseRoutedSwap({ ...routeBody, best: {} }, routeRequest)));
check("slippage stays within what the router accepts", toRouterSlippageBps(1500) === 1000 && toRouterSlippageBps(50) === 50);
const unwrapped = unwrapZeroXPayload({ version: 2, quote: { fees: { simplFeeBps: 45 } }, legacy: { buyAmount: "5", sellAmount: "9" } });
check("0x v2 envelope is unwrapped", unwrapped.buyAmount === "5" && unwrapped.sellAmount === "9" && unwrapped.simplFeeBps === 45);
check("the quote id is kept for reporting the swap",
  routed.quoteId === "q" && unwrapZeroXPayload({ version: 2, quote: { id: "z" }, legacy: {} }).quoteId === "z");
check("plain 0x body passes through", unwrapZeroXPayload({ buyAmount: "5" }).buyAmount === "5");

console.log("\nSwap contract allowlist:");
const safe = { chainId: 8453, sellToken: USDC, sellAmount: "1000000", transaction: { to: VELORA, data: "0xabcd", value: "0" }, spender: VELORA as string | null };
const blocked = (over: Partial<typeof safe>) => throwsWith(() => assertSafeSwap({ ...safe, ...over }), SwapBlockedError);
check("a known contract passes", !throwsWith(() => assertSafeSwap(safe)));
check("an unknown contract is blocked", blocked({ transaction: { ...safe.transaction, to: TAKER } }));
check("an unknown approval spender is blocked", blocked({ spender: TAKER }));
check("native value on a token sale is blocked", blocked({ transaction: { ...safe.transaction, value: "1" } }));
const native = { sellToken: NATIVE_SENTINEL, sellAmount: "100", spender: null };
check("native sale may attach exactly the sold amount",
  !throwsWith(() => assertSafeSwap({ ...safe, ...native, transaction: { ...safe.transaction, value: "0x64" } })));
check("native sale may not attach more", blocked({ ...native, transaction: { ...safe.transaction, value: "101" } }));
check("a malformed value is blocked", blocked({ transaction: { ...safe.transaction, value: "1.5" } }));
check("an unlisted network has no trusted contracts", !isTrustedSwapTarget(10, VELORA));

check("only known contracts for a swap between networks",
  !throwsWith(() => assertKnownSwapContracts(8453, VELORA, null)) &&
  throwsWith(() => assertKnownSwapContracts(8453, TAKER, null), SwapBlockedError) &&
  throwsWith(() => assertKnownSwapContracts(8453, VELORA, TAKER), SwapBlockedError));

// ── Check before signing ─────────────────────────────────────────────────────
console.log("\nCheck before signing:");
const passed = parseSwapCheck({ status: "passes", sold: "100", received: "95", gasUsed: "1" });
check("a passing answer carries what leaves and what arrives",
  passed.status === "passes" && passed.sold === 100n && passed.received === 95n);
const crossPassed = parseSwapCheck({ status: "passes", sold: "100", received: null });
check("another network: what arrives is not known", crossPassed.status === "passes" && crossPassed.received === null);
const failedCheck = parseSwapCheck({ status: "fails", reason: "price_moved" });
check("a failing answer carries its reason", failedCheck.status === "fails" && failedCheck.reason === "price_moved");
const oddReason = parseSwapCheck({ status: "fails", reason: "something new" });
check("an unknown reason still counts as failing", oddReason.status === "fails" && oddReason.reason === "reverted");
check("anything unclear is 'could not be checked', never a pass",
  [null, "ok", {}, { status: "passes" }, { status: "passes", sold: "-1" }, { status: "ok", sold: "1" }]
    .every((answer) => parseSwapCheck(answer).status === "unknown"));
check("a token that keeps a part is noticed", keptByToken(passed, 100n, 99n) === 5);
check("a normal price move above the minimum is not", keptByToken(passed, 100n, 95n) === 0);
check("no minimum, no answer or another network: nothing to compare",
  keptByToken(passed, 100n, null) === 0 && keptByToken(null, 100n, 99n) === 0 && keptByToken(crossPassed, 100n, 99n) === 0);

console.log("\nSwap figures:");
check("base units become exact decimals",
  unitsToDecimal(1500000n, 6) === "1.5" && unitsToDecimal(1n, 18) === "0.000000000000000001" && unitsToDecimal(7n, 0) === "7");
check("amounts are cut, never rounded up", shortAmount("0.22799") === "0.2279" && shortAmount("4097.41239") === "4,097.4123");
check("small amounts keep their digits", shortUnits(12345n, 9) === "0.00001234");
check("dollars", formatUsd(0.004) === "< $0.01" && formatUsd(1234.5) === "$1,234.50" && formatUsd(0) === "$0.00");
check("a total is not shown when a part is unknown",
  totalCosts({ network: null, route: null, provider: null, simpl: 1 }) === null &&
  totalCosts({ network: 1, route: null, provider: 2, simpl: 1 }) === 4);

// ── Swap card in the history ─────────────────────────────────────────────────
console.log("\nSwap card:");
const HASH = `0x${"a".repeat(64)}`;
const rawDeal = {
  status: "done", provider: "lifi", feeBps: 20, costs: { network: 0.02, route: null, provider: 0.1, simpl: 0.24 },
  sell: { chainId: 8453, token: USDC, symbol: "USDC", decimals: 6, quotedAmount: "120000000", actualAmount: "120000000", txHash: HASH },
  buy: { chainId: 56, token: null, symbol: "BNB", decimals: 18, quotedAmount: "1000", minAmount: "990" },
  received: { amount: "1003", symbol: "BNB", decimals: 18, chainId: 56, txHash: HASH },
  networkFee: "5", sentAt: "2026-12-23T10:00:00.000Z", finishedAt: "2026-12-23T10:00:48.000Z",
};
const deal = parseDeal(rawDeal);
check("promised and received are read",
  deal?.buy.quoted === 1000n && deal.received?.amount === 1003n && deal.finishedAt! - deal.sentAt === 48_000);
check("the difference is received minus promised", deal !== null && dealDifference(deal) === 3n);
const refunded = parseDeal({ ...rawDeal, status: "refunded", received: { ...rawDeal.received, symbol: "USDC", decimals: 6 } });
check("a returned token is not compared with the promise", refunded !== null && dealDifference(refunded) === null);
const running = parseDeal({ ...rawDeal, status: "moving", received: null, finishedAt: null });
check("a running swap has no result yet", running !== null && isDealOpen(running.status) && running.received === null);
check("broken entries are skipped",
  [null, {}, { ...rawDeal, status: "new" }, { ...rawDeal, sell: { ...rawDeal.sell, txHash: "0x1" } }, { ...rawDeal, buy: {} }]
    .every((entry) => parseDeal(entry) === null));

// ── Quote between networks (format=v2 envelope) ──────────────────────────────
console.log("\nQuote between networks:");
// Field layout as api.getsimpl.io answers it.
const bridgeRaw = unwrapBridgePayload({
  version: 2,
  quote: { id: "b1" },
  legacy: {
    action: { fromChainId: 8453, toChainId: 56 },
    estimate: { fromAmount: "20000", toAmount: "66930", toAmountMin: "66595", executionDuration: 40 },
    fromToken: { symbol: "USDC", decimals: 6, priceUSD: "1" },
    toToken: { symbol: "BNB", decimals: 18, priceUSD: "447.9" },
    feeCosts: [
      { amount: "150", amountUSD: "0.30", feeSplit: { lifiFee: "50", integratorFee: "100" } },
      { amount: "2", amountUSD: "0.05" },
    ],
    gasCosts: [{ amount: "13", amountUSD: "0.02" }],
    transactionRequest: { to: VELORA, data: "0x" },
  },
}) as { quoteId?: string; action: { fromToken?: { decimals?: number } }; estimate: { toAmount?: string; feeCosts?: unknown[] }; transactionRequest?: unknown };
check("the envelope is opened",
  bridgeRaw.quoteId === "b1" && bridgeRaw.estimate.toAmount === "66930" && Boolean(bridgeRaw.transactionRequest));
check("tokens and costs are found at the top level",
  bridgeRaw.action.fromToken?.decimals === 6 && bridgeRaw.estimate.feeCosts?.length === 2);
const bridgeUsd = readBridgeUsd(bridgeRaw);
const near = (value: number | null, expected: number) => value !== null && Math.abs(value - expected) < 1e-9;
check("the fee is split between simpl, the provider and the route",
  near(bridgeUsd.costs.simpl, 0.2) && near(bridgeUsd.costs.provider, 0.1) && near(bridgeUsd.costs.route, 0.05) && near(bridgeUsd.costs.network, 0.02));
check("prices are read", bridgeUsd.sell === 1 && bridgeUsd.buy === 447.9);
const plain = { estimate: { toAmount: "5" }, transactionRequest: {} };
check("a plain LI.FI answer passes through", unwrapBridgePayload(plain) === plain);

console.log("");
if (failures > 0) {
  console.log(`SWAP/BRIDGE RELIABILITY CHECK FAILED — ${failures} failing check(s)`);
  process.exit(1);
}
console.log("SWAP/BRIDGE RELIABILITY CHECK PASSED");
