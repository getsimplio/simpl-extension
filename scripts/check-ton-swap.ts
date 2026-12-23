// scripts/check-ton-swap.ts
//
// The message that starts a swap inside TON: byte for byte what the official
// STON.fi SDK builds, and nothing the server says can change where money goes.
// Run: npm run check:ton-swap

import { Address } from "@ton/core";
import {
  TON_SWAP_MAX_GAS_NANO,
  buildTonSwapMessage,
  tonSwapGasNeeded,
  type TonSwapRequest,
} from "../src/chains/ton/ton.swap";

let failures = 0;
function check(name: string, ok: boolean): void {
  console.log(`${ok ? "✓" : "✗"} ${name}`);
  if (!ok) failures += 1;
}

function refuses(name: string, run: () => unknown): void {
  try {
    run();
    check(name, false);
  } catch {
    check(name, true);
  }
}

// Made with @ston-fi/sdk 3.0.1 against TON mainnet (token wallets read on-chain).
const OWNER = "EQCJ3Wwh6HUsOjWa5Hn7kjwmxZGR_63cZOp0sqi8CVc_kGhP";
const VECTORS = [
  {router: "EQB3ncyBUTjZUA5EnFKR5_EnOMI9V1tTEAAPaiU71gc4TiUt", offer: null, ask: "EQCxE6mUtQJKFnGfaROTKOt1lZbDiiX1kCixRv7Nw2Id_sDs", feeBps: 0, to: "EQARULUYsmJq1RiZ-YiH-IJLcAZUVkVff-KBPwEmmaQGH6aC", value: "1419567890", bodyHash: "54ca7adc15a16ab757ee628fbd7f21ba08d18ecea9050c8d701f7a87ece193d7"},
  {router: "EQB3ncyBUTjZUA5EnFKR5_EnOMI9V1tTEAAPaiU71gc4TiUt", offer: "EQCxE6mUtQJKFnGfaROTKOt1lZbDiiX1kCixRv7Nw2Id_sDs", ask: null, feeBps: 0, to: "EQCVt-ROAT3n68E_finGmLdvz8i_vxfQHZ7BeHbWDfPIn326", value: "170000000", bodyHash: "927c66587c765ac11dd2f1a38b520fbb227aacd3c422a5aba49ef8231764671b"},
  {router: "EQB3ncyBUTjZUA5EnFKR5_EnOMI9V1tTEAAPaiU71gc4TiUt", offer: "EQCvxJy4eG8hyHBFsZ7eePxrRsUQSFE_jpptRAYBmcG_DOGS", ask: "EQCxE6mUtQJKFnGfaROTKOt1lZbDiiX1kCixRv7Nw2Id_sDs", feeBps: 0, to: "EQCW6A3HnJCcU9_HceKS0p497XMONLQMHdumuIE0a8AflpLY", value: "220000000", bodyHash: "c7999c14a01628407173ae27837a290c6c69b85f9cac018187f026f030b17fac"},
  {router: "EQCS4UEa5UaJLzOyyKieqQOQ2P9M-7kXpkO5HnP3Bv250cN3", offer: null, ask: "EQCxE6mUtQJKFnGfaROTKOt1lZbDiiX1kCixRv7Nw2Id_sDs", feeBps: 20, to: "EQCSIMGBps_qzRG3uPYhON8bucyCtu0mYdL1-u4gSz77IBa3", value: "1544567890", bodyHash: "2bfe28fcde7caa6bb18d7e19f61da19fa1479bd00a5ddce16cffb2f16bd1a756"},
  {router: "EQCS4UEa5UaJLzOyyKieqQOQ2P9M-7kXpkO5HnP3Bv250cN3", offer: "EQCxE6mUtQJKFnGfaROTKOt1lZbDiiX1kCixRv7Nw2Id_sDs", ask: null, feeBps: 0, to: "EQCVt-ROAT3n68E_finGmLdvz8i_vxfQHZ7BeHbWDfPIn326", value: "300000000", bodyHash: "b038595dcf41301564853be1f96bca3bdc6c58bf61ef0989364f996db884be13"},
  {router: "EQAyD7O8CvVdR8AEJcr96fHI1ifFq21S8QMt1czi5IfJPyfA", offer: "EQCvxJy4eG8hyHBFsZ7eePxrRsUQSFE_jpptRAYBmcG_DOGS", ask: null, feeBps: 45, to: "EQCW6A3HnJCcU9_HceKS0p497XMONLQMHdumuIE0a8AflpLY", value: "300000000", bodyHash: "c7433f03c8143a6c6b056e54e1b8c92b2ce9eb49d3893a6af0d85bbfc6f2b174"},
  {router: "EQDx--jUU9PUtHltPYZX7wdzIi0SPY3KZ8nvOs0iZvQJd6Ql", offer: null, ask: "EQAvlWFDxGF2lXm67y4yzC17wYKD9A0guwPkMs1gOsM__NOT", feeBps: 20, to: "EQDwOyDlewGw8MkeXgZ_oOmPTIhJIlaJwhJmf4ffIPKv-294", value: "1544567890", bodyHash: "6af1270b55bd9b8c832dd5f57d3a41968514cea7e77ff4c3faa6aed0584e7c7e"},
];

const request = (v: (typeof VECTORS)[number]): TonSwapRequest => ({
  order: {
    router: v.router,
    queryId: "77",
    deadline: 1_800_000_000,
    feeAddress: v.feeBps > 0 ? OWNER : null,
    feeBps: v.feeBps,
    trackingId: "x",
  },
  offerMaster: v.offer,
  askMaster: v.ask,
  amount: 1_234_567_890n,
  minAskAmount: 987_654_321n,
  owner: Address.parse(OWNER),
});

console.log("Same bytes as the official SDK:");
VECTORS.forEach((v, i) => {
  const message = buildTonSwapMessage(request(v));
  const name = `#${i + 1} ${v.offer?.slice(-4) ?? "GRAM"} to ${v.ask?.slice(-4) ?? "GRAM"} on ${v.router.slice(0, 6)}`;
  check(`${name}: contract`, message.to.toString() === v.to);
  check(`${name}: attached GRAM`, message.value.toString() === v.value);
  check(`${name}: contents`, message.body.hash().toString("hex") === v.bodyHash);
});

console.log("Refusals:");
const base = request(VECTORS[3]);
refuses("an exchange contract outside the list", () =>
  buildTonSwapMessage({ ...base, order: { ...base.order, router: VECTORS[3].ask as string } }));
refuses("a built-in object name as a contract", () =>
  buildTonSwapMessage({ ...base, order: { ...base.order, router: "constructor" } }));
refuses("a token outside the wallet's list", () => buildTonSwapMessage({ ...base, askMaster: OWNER }));
refuses("GRAM for GRAM", () => buildTonSwapMessage({ ...base, askMaster: null }));
refuses("a token for itself", () => buildTonSwapMessage({ ...base, offerMaster: base.askMaster }));
refuses("no minimum to receive", () => buildTonSwapMessage({ ...base, minAskAmount: 0n }));
refuses("a fee above 1%", () => buildTonSwapMessage({ ...base, order: { ...base.order, feeBps: 101 } }));

console.log("Gas:");
const gas = VECTORS.map((v) => tonSwapGasNeeded(v.router, v.offer === null, v.ask === null));
check("the limit covers every route", gas.every((g) => g !== null && g <= TON_SWAP_MAX_GAS_NANO));
check("an unknown contract has no estimate", tonSwapGasNeeded("x", true, false) === null);

if (failures > 0) {
  console.error(`${failures} check(s) failed`);
  process.exit(1);
}
console.log("All TON swap checks passed.");
