// scripts/check-cross-swap.ts
//
// Swaps with Bitcoin, TRON and TON: the router's answer moves the user's coins,
// so every field that names an address or an amount must match the request.
// Run: npm run check:cross-swap

import {
  CrossQuoteMismatchError,
  canSendDeposit,
  isForeignToRouter,
  lifiCanServe,
  toBridgeQuote,
  tronFeeRequiredSun,
  usesCrossSwapScreen,
  type CrossQuoteResponse,
} from "../src/core/bridge/cross-quote";
import {
  LIFI_NATIVE_ADDRESS,
  LIFI_SOLANA_CHAIN_ID,
  LIFI_SOLANA_NATIVE_MINT,
  LIFI_TRON_CHAIN_ID,
  LIFI_TRON_NATIVE_ADDRESS,
} from "../src/core/bridge/lifi-constants";
import { normalizeTonAddress } from "../src/chains/ton/ton.address";
import type {
  BridgeChainFamily,
  BridgeQuote,
  BridgeQuoteParams,
} from "../src/core/bridge/lifi-bridge.service";

let failures = 0;
function check(name: string, ok: boolean): void {
  console.log(`${ok ? "✓" : "✗"} ${name}`);
  if (!ok) failures += 1;
}

const BTC = 5_757_000_001;
const SOL = 5_757_000_101;
const TON = 5_757_000_201;
const BTC_ME = "bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq";
const BTC_DEPOSIT = "bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4";
const EVM_ME = "0x1111111111111111111111111111111111111111";
const EVM_DEPOSIT = "0x2222222222222222222222222222222222222222";
const EVM_USDT = "0xdAC17F958D2ee523a2206206994597C13D831ec7";
const TON_DEPOSIT = "EQCxE6mUtQJKFnGfaROTKOt1lZbDiiX1kCixRv7Nw2Id_sDs";
const TON_ME = "EQAvlWFDxGF2lXm67y4yzC17wYKD9A0guwPkMs1gOsM__NOT";
const NOW = Date.parse("2026-12-23T10:00:00Z");

const family = (id: number): BridgeChainFamily =>
  id === BTC ? "UTXO" : id === TON ? "TON" : id === LIFI_TRON_CHAIN_ID ? "TVM" : id === LIFI_SOLANA_CHAIN_ID ? "SVM" : "EVM";

const btcToEth: BridgeQuoteParams = {
  fromChainId: BTC,
  toChainId: 1,
  fromTokenAddress: LIFI_NATIVE_ADDRESS,
  toTokenAddress: LIFI_NATIVE_ADDRESS,
  fromAmountBaseUnits: "100000",
  fromAddress: BTC_ME,
  toAddress: EVM_ME,
  slippageBps: 50,
  fromTokenDecimals: 8,
};

function answer(params: BridgeQuoteParams, deposit: string): CrossQuoteResponse {
  return {
    mode: "firm",
    fromChain: params.fromChainId === LIFI_SOLANA_CHAIN_ID ? SOL : params.fromChainId,
    toChain: params.toChainId,
    fromAmount: params.fromAmountBaseUnits,
    fromAddress: params.fromAddress,
    recipient: params.toAddress,
    best: {
      provider: "near-intents",
      providerName: "NEAR Intents",
      fromToken: { symbol: "X", decimals: params.fromTokenDecimals },
      toToken: { symbol: "ETH", decimals: 18 },
      toAmount: "1000000",
      toAmountMin: "995000",
      etaSeconds: 600,
      execution: {
        kind: "deposit",
        address: deposit,
        memo: null,
        amount: params.fromAmountBaseUnits,
        expiresAt: "2026-12-23T10:05:00Z",
      },
      receipt: { correlationId: "abc" },
    },
  };
}

function convert(
  response: CrossQuoteResponse,
  params: BridgeQuoteParams = btcToEth,
  mode: "price" | "firm" = "firm",
): BridgeQuote {
  return toBridgeQuote(response, {
    params,
    mode,
    now: NOW,
    bridgeChainType: family,
    readLifiQuote: (raw) =>
      ({ fromChainId: 0, toChainId: 0, toTokenDecimals: 18, toolName: "SunSwap", raw }) as unknown as BridgeQuote,
  });
}

function refused(name: string, change: (r: CrossQuoteResponse) => void, params = btcToEth, deposit = BTC_DEPOSIT) {
  const response = structuredClone(answer(params, deposit));
  change(response);
  try {
    convert(response, params);
    check(name, false);
  } catch (error) {
    check(name, error instanceof CrossQuoteMismatchError);
  }
}

console.log("Bitcoin deposit:");
const btc = convert(answer(btcToEth, BTC_DEPOSIT));
check("is an executable transfer to the deposit address", btc.executable && btc.txFormat === "deposit" && btc.deposit?.address === BTC_DEPOSIT);
check("keeps the exact amount", btc.deposit?.amountBaseUnits === "100000");
check("needs no approval", btc.approvalAddress === null && btc.transactionRequest === null);
check("keeps the provider's quote id", btc.deposit?.receiptId === "abc");

const price = answer(btcToEth, BTC_DEPOSIT);
price.best!.execution = null;
check("a price has no address to send to", convert(price, btcToEth, "price").deposit?.address === null);

console.log("\nRefused answers:");
refused("another recipient", (r) => { r.recipient = EVM_DEPOSIT; });
refused("missing recipient", (r) => { r.recipient = undefined; });
refused("another refund address", (r) => { r.fromAddress = BTC_DEPOSIT; });
refused("another amount", (r) => { r.fromAmount = "200000"; });
refused("another deposit amount", (r) => { r.best!.execution!.amount = "200000"; });
refused("another source network", (r) => { r.fromChain = 1; });
refused("another destination network", (r) => { r.toChain = 56; });
refused("deposit address of another network", (r) => { r.best!.execution!.address = EVM_DEPOSIT; });
refused("Bitcoin address with a broken checksum", (r) => { r.best!.execution!.address = `${BTC_DEPOSIT.slice(0, -1)}5`; });
refused("deposit back to the sender", (r) => { r.best!.execution!.address = BTC_ME; });
refused("deposit that needs a memo", (r) => { r.best!.execution!.memo = "123"; });
refused("expired deposit", (r) => { r.best!.execution!.expiresAt = "2026-12-23T09:59:00Z"; });
refused("missing deposit", (r) => { r.best!.execution = null; });
refused("minimum below the chosen slippage", (r) => { r.best!.toAmountMin = "900000"; });
refused("minimum above the estimate", (r) => { r.best!.toAmountMin = "2000000"; });
refused("other decimals for the sold token", (r) => { r.best!.fromToken!.decimals = 18; });
refused("unknown provider", (r) => { r.best!.provider = "someone"; });

console.log("\nEVM and TON deposits:");
const usdtToBtc: BridgeQuoteParams = {
  ...btcToEth, fromChainId: 1, toChainId: BTC, fromTokenAddress: EVM_USDT,
  fromAmountBaseUnits: "50000000", fromAddress: EVM_ME, toAddress: BTC_ME, fromTokenDecimals: 6,
};
const usdt = convert(answer(usdtToBtc, EVM_DEPOSIT), usdtToBtc);
check(
  "a token deposit is transfer(deposit, amount) on the token contract",
  usdt.txFormat === "evm" &&
    usdt.transactionRequest?.to === EVM_USDT &&
    usdt.transactionRequest.value === "0" &&
    usdt.transactionRequest.data ===
      `0xa9059cbb${EVM_DEPOSIT.slice(2).padStart(64, "0")}${(50_000_000).toString(16).padStart(64, "0")}`,
);
const ethToBtc = { ...usdtToBtc, fromTokenAddress: LIFI_NATIVE_ADDRESS };
const eth = convert(answer(ethToBtc, EVM_DEPOSIT), ethToBtc);
check(
  "an ETH deposit is a plain value transfer",
  eth.transactionRequest?.to === EVM_DEPOSIT && eth.transactionRequest.data === "0x" && eth.transactionRequest.value === "50000000",
);
refused("zero deposit address", (r) => { r.best!.execution!.address = LIFI_NATIVE_ADDRESS; }, usdtToBtc, EVM_DEPOSIT);

const tonToEth: BridgeQuoteParams = {
  ...btcToEth, fromChainId: TON, fromAddress: normalizeTonAddress(TON_ME), fromTokenDecimals: 9,
};
try {
  const own = structuredClone(answer(tonToEth, TON_DEPOSIT));
  own.fromAddress = TON_ME;
  check("a TON address in another spelling is the same address", convert(own, tonToEth).deposit?.address === TON_DEPOSIT);
} catch {
  check("a TON address in another spelling is the same address", false);
}

console.log("\nRouting:");
check("TRON, Bitcoin and TON open the cross screen", [LIFI_TRON_CHAIN_ID, BTC, TON].every(usesCrossSwapScreen) && ![1, 56, 8453, SOL].some(usesCrossSwapScreen));
check("LI.FI is no fallback for Bitcoin", !lifiCanServe(btcToEth) && !lifiCanServe(usdtToBtc));
check("TRON own swaps go to the router, Ethereum ones do not", !isForeignToRouter({ ...btcToEth, fromChainId: LIFI_TRON_CHAIN_ID, toChainId: LIFI_TRON_CHAIN_ID }) && isForeignToRouter({ ...btcToEth, fromChainId: 1, toChainId: 1 }));
check("a jetton the wallet cannot send is not paid by deposit", !canSendDeposit(TON, "UQB6xbjR8KNOkrbYweX3A5Smt8jZ6vASNFZ4mrze8BI0Vlbe"));
check("SPL tokens and listed jettons are", canSendDeposit(LIFI_SOLANA_CHAIN_ID, "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v") && canSendDeposit(TON, "EQCxE6mUtQJKFnGfaROTKOt1lZbDiiX1kCixRv7Nw2Id_sDs"));
check("SOL, TRC-20 and ERC-20 are", canSendDeposit(LIFI_SOLANA_CHAIN_ID, LIFI_SOLANA_NATIVE_MINT) && canSendDeposit(LIFI_TRON_CHAIN_ID, "TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t") && canSendDeposit(1, EVM_USDT));
const lifi = convert(
  { ...answer(usdtToBtc, ""), best: { provider: "lifi", lifiQuote: { action: {} }, toToken: { decimals: 8 } } },
  usdtToBtc,
);
check("a LI.FI route keeps our network ids and BTC decimals", lifi.toChainId === BTC && lifi.toTokenDecimals === 8 && lifi.routeProvider === "lifi");

console.log("\nDollar figures:");
let lifiRaw: Record<string, unknown> = {};
toBridgeQuote(
  { ...answer(usdtToBtc, ""), best: { provider: "lifi", lifiQuote: { action: {}, estimate: {}, fromToken: { symbol: "USDT", decimals: 6 }, gasCosts: [{ amountUSD: "0.1" }] } } },
  { params: usdtToBtc, mode: "firm", now: NOW, bridgeChainType: family, readLifiQuote: (raw) => {
    lifiRaw = raw as Record<string, unknown>;
    return {} as BridgeQuote;
  } },
);
check(
  "a LI.FI route is read with the tokens and costs the API puts on top",
  JSON.stringify([(lifiRaw.action as { fromToken?: unknown }).fromToken, (lifiRaw.estimate as { gasCosts?: unknown }).gasCosts]) ===
    JSON.stringify([{ symbol: "USDT", decimals: 6 }, [{ amountUSD: "0.1" }]]),
);
const priced = answer(btcToEth, BTC_DEPOSIT);
const withUsd = convert(
  { ...priced, best: { ...priced.best, fromAmountUsd: 100, toAmountUsd: 99, networkCostUsd: 0.5, simplFeeBps: 20, providerFeeBps: 1 } },
  btcToEth,
);
check(
  "a deposit route states its price and costs",
  withUsd.usd.sell !== null && Math.abs(withUsd.usd.sell - 100_000) < 1e-6 &&
    Math.abs((withUsd.usd.costs.simpl ?? 0) - 0.2) < 1e-9 && Math.abs((withUsd.usd.costs.provider ?? 0) - 0.01) < 1e-9 && withUsd.usd.costs.network === 0.5,
);
const noUsd = convert(answer(btcToEth, BTC_DEPOSIT), btcToEth);
check("without them nothing is invented", noUsd.usd.sell === null && noUsd.usd.costs.network === null && noUsd.usd.costs.simpl === null);

console.log("\nInside TON:");
const TON_USDT = TON_DEPOSIT;
const STON_ROUTER = "EQCS4UEa5UaJLzOyyKieqQOQ2P9M-7kXpkO5HnP3Bv250cN3";
const tonSwap: BridgeQuoteParams = {
  fromChainId: TON,
  toChainId: TON,
  fromTokenAddress: LIFI_NATIVE_ADDRESS,
  toTokenAddress: TON_USDT,
  fromAmountBaseUnits: "1000000000",
  fromAddress: TON_ME,
  toAddress: TON_ME,
  slippageBps: 50,
  fromTokenDecimals: 9,
};
const order = {
  kind: "ton-swap",
  router: STON_ROUTER,
  queryId: "42",
  deadline: NOW / 1000 + 900,
  feeAddress: null as unknown,
  feeBps: 0 as unknown,
  trackingId: `stonfi:${STON_ROUTER}:${TON_ME}:42`,
};
const stonAnswer = (over: Partial<typeof order> = {}, params = tonSwap): CrossQuoteResponse => {
  const base = answer(params, "");
  return { ...base, best: { ...base.best, provider: "stonfi", providerName: "STON.fi", execution: { ...order, ...over } } };
};
const ton = convert(stonAnswer(), tonSwap);
check("is an executable swap, not a deposit", ton.executable && ton.txFormat === "ton" && ton.deposit === null && ton.tonSwap?.router === STON_ROUTER && ton.routeProvider === "stonfi");
check("a price has no order yet", convert(stonAnswer(), tonSwap, "price").tonSwap === null);
for (const [name, over] of [
  ["an exchange contract outside the list", { router: TON_ME }],
  ["a deposit instead of a swap", { kind: "deposit" }],
  ["a past deadline", { deadline: NOW / 1000 - 1 }],
  ["a deadline far away", { deadline: NOW / 1000 + 86_400 }],
  ["a fee above 1%", { feeBps: 101, feeAddress: TON_ME }],
  ["a fee with nowhere to go", { feeBps: 20 }],
  ["a swap number that does not fit", { queryId: "18446744073709551616" }],
  ["a strange tracking id", { trackingId: "x&y" }],
] as [string, Partial<typeof order>][]) {
  try {
    convert(stonAnswer(over), tonSwap);
    check(`refuses ${name}`, false);
  } catch (error) {
    check(`refuses ${name}`, error instanceof CrossQuoteMismatchError);
  }
}
for (const [name, params] of [
  ["another network", { ...tonSwap, toChainId: 1, toAddress: EVM_ME }],
  ["another receiver", { ...tonSwap, toAddress: TON_DEPOSIT }],
] as [string, BridgeQuoteParams][]) {
  try {
    convert(stonAnswer({}, params), params);
    check(`refuses ${name}`, false);
  } catch (error) {
    check(`refuses ${name}`, error instanceof CrossQuoteMismatchError);
  }
}

console.log("\nTRON network fee:");
const sun = (n: number) => BigInt(Math.round(n * 1e6));
const contract = { routeProvider: "lifi", gasCostSymbol: "TRX", gasCostBaseUnits: "73500000" } as unknown as BridgeQuote;
const deposit = { routeProvider: "near-intents" } as unknown as BridgeQuote;
check("a contract swap needs the quoted fee", tronFeeRequiredSun(contract, true, 0) === sun(73.5));
check("staked energy lowers it", tronFeeRequiredSun(contract, true, 700_000) === sun(3.5));
check("bandwidth is always kept", tronFeeRequiredSun(contract, true, 10_000_000) === sun(1.4));
check("a TRX deposit is cheap, a TRC-20 one is not", tronFeeRequiredSun(deposit, true, 0) === sun(1.4) && tronFeeRequiredSun(deposit, false, 0) === sun(13.5));
check("TRX marker is LI.FI's own", LIFI_TRON_NATIVE_ADDRESS.startsWith("T"));

console.log("");
if (failures > 0) {
  console.error(`CROSS SWAP CHECK FAILED: ${failures}`);
  process.exit(1);
}
console.log("CROSS SWAP CHECK OK");
