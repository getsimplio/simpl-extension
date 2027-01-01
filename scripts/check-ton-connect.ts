// scripts/check-ton-connect.ts
//
// TON Connect: which domain an ownership proof may name, the proof itself
// (checked by a separate implementation of the spec), which site transactions are
// refused, and what the approval window says about the others. No network.
// Run with: npm run check:ton-connect

import { createHash, createPublicKey, verify } from "node:crypto";
import {
  Address,
  Cell,
  beginCell,
  contractAddress,
  loadMessageRelaxed,
  loadStateInit,
  storeMessageRelaxed,
} from "@ton/core";
import { deriveTonKeyPairFromMnemonic } from "../src/chains/ton/ton.derivation";
import { buildJettonTransferBody, getJettonWalletAddress } from "../src/chains/ton/ton.jetton-transfer";
import { TRUSTED_JETTONS } from "../src/chains/ton/ton.tokens";
import {
  TonConnectError,
  previewTonTransaction,
  proofDomainFor,
  readTonConnectRequest,
  readTonDappTransaction,
  resolveProofDomain,
  signTonProof,
  toTonMessage,
  tonAddressReply,
  type TonDappMessage,
} from "../src/chains/ton/ton.connect";
import { purchaseContract, readTonPurchase } from "../src/chains/ton/ton.purchase";

let failures = 0;
function check(name: string, passed: boolean, detail?: unknown): void {
  if (passed) console.log(`  ✓ ${name}`);
  else {
    failures += 1;
    console.log(`  ✗ ${name}${detail === undefined ? "" : ` — ${JSON.stringify(detail)}`}`);
  }
}

// The code of the TonConnectError thrown, or null when nothing was thrown.
async function errorCode(run: () => unknown): Promise<number | null> {
  try {
    await run();
    return null;
  } catch (error) {
    return error instanceof TonConnectError ? error.code : -1;
  }
}

const MNEMONIC =
  "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";
const { keyPair, address: owner } = deriveTonKeyPairFromMnemonic(MNEMONIC, 0);
const ownerAddress = Address.parse(owner);
const other = new Address(0, Buffer.alloc(32, 7));
const OTHER = other.toString({ bounceable: false });
const CONTRACT = other.toString({ bounceable: true });
const base64 = (cell: Cell) => cell.toBoc().toString("base64");

// ── connect ─────────────────────────────────────────────────────────────────
console.log("Connect request:");
const manifestUrl = "https://example.com/tonconnect-manifest.json";
const connect = (items: unknown) => () => readTonConnectRequest({ manifestUrl, items });
check("address and proof are read",
  connect([{ name: "ton_addr" }, { name: "ton_proof", payload: "n" }])().proofPayload === "n");
check("a request without the address is refused", (await errorCode(connect([]))) === 1);
check("testnet is refused", (await errorCode(connect([{ name: "ton_addr", network: "-3" }]))) === 1);
check("a proof without a payload is refused",
  (await errorCode(connect([{ name: "ton_addr" }, { name: "ton_proof" }]))) === 1);

console.log("\nProof domain:");
const domain = (origin: string, app: string) => () => proofDomainFor(origin, app);
check("the site's own host", domain("https://example.com", "https://example.com")() === "example.com");
check("a parent of the site's host",
  domain("https://app.example.com", "https://example.com/")() === "example.com");
for (const [name, origin, app] of [
  ["another site", "https://evil.com", "https://example.com"],
  ["a look-alike suffix", "https://evilexample.com", "https://example.com"],
  ["a sibling subdomain", "https://a.example.com", "https://b.example.com"],
  ["a subdomain of the site", "https://example.com", "https://app.example.com"],
  ["a bare top-level name", "https://example.com", "https://com"],
] as const) {
  check(`${name} is refused`, (await errorCode(domain(origin, app))) === 3);
}
check("plain http is refused",
  (await errorCode(domain("http://example.com", "https://example.com"))) === 1);

const serve = (body: string, status = 200) => (async () => new Response(body, { status })) as typeof fetch;
const resolve = (impl: typeof fetch, url = manifestUrl, origin = "https://app.example.com") => () =>
  resolveProofDomain(origin, url, impl);
check("the manifest names the domain",
  (await resolve(serve('{"url":"https://example.com"}'))()) === "example.com");
check("a missing manifest is reported", (await errorCode(resolve(serve("", 404)))) === 2);
check("a broken manifest is reported", (await errorCode(resolve(serve("<html>")))) === 3);
check("another site's manifest is refused",
  (await errorCode(resolve(serve('{"url":"https://example.com"}'), manifestUrl, "https://evil.com"))) === 3);
check("an unreachable manifest falls back to the site's own host",
  (await resolve((async () => { throw new TypeError("CORS"); }) as typeof fetch)()) === "app.example.com");
let fetched = false;
const spy = (async () => { fetched = true; return new Response("{}"); }) as typeof fetch;
for (const url of ["http://example.com/m.json", "https://127.0.0.1/m.json", "https://localhost/m.json"]) {
  check(`${url} is never fetched`, (await errorCode(resolve(spy, url))) === 2 && !fetched);
}

// ── replies ─────────────────────────────────────────────────────────────────
console.log("\nReplies:");
const reply = tonAddressReply(keyPair.publicKey.toString("hex"));
check("raw address of the wallet", reply.address === ownerAddress.toRawString());
check("the state init belongs to that address",
  contractAddress(0, loadStateInit(Cell.fromBase64(reply.walletStateInit).beginParse())).equals(ownerAddress));

const { proof } = signTonProof({ keyPair, address: owner, domain: "пример.example.com", payload: "nonce-é" });
const sha = (...parts: Uint8Array[]) => createHash("sha256").update(Buffer.concat(parts)).digest();
const numbers = new DataView(new ArrayBuffer(16));
numbers.setInt32(0, ownerAddress.workChain, false);
numbers.setUint32(4, proof.domain.lengthBytes, true);
numbers.setBigUint64(8, BigInt(proof.timestamp), true);
const bytes = (from: number, to: number) => new Uint8Array(numbers.buffer.slice(from, to));
const text = (value: string) => new TextEncoder().encode(value);
const digest = sha(
  Uint8Array.of(255, 255),
  text("ton-connect"),
  sha(text("ton-proof-item-v2/"), bytes(0, 4), ownerAddress.hash, bytes(4, 8),
    text(proof.domain.value), bytes(8, 16), text(proof.payload)),
);
const publicKey = createPublicKey({
  key: Buffer.concat([Buffer.from("302a300506032b6570032100", "hex"), keyPair.publicKey]),
  format: "der",
  type: "spki",
});
check("the proof verifies", verify(null, digest, publicKey, Buffer.from(proof.signature, "base64")));
check("the domain length is in bytes", proof.domain.lengthBytes === text("пример.example.com").length);

// ── sendTransaction ─────────────────────────────────────────────────────────
console.log("\nTransaction request:");
const NOW = 1_800_000_000;
const read = (request: Record<string, unknown>) => () =>
  readTonDappTransaction([JSON.stringify(request)], owner, NOW);
const simple = { address: OTHER, amount: "1000" };
check("a plain transfer is read",
  read({ messages: [simple], network: "-239", from: ownerAddress.toRawString(), valid_until: NOW + 60 })()
    .validUntil === NOW + 60);
check("milliseconds are understood",
  read({ messages: [simple], valid_until: (NOW + 60) * 1000 })().validUntil === NOW + 60);
for (const [name, request, code] of [
  ["testnet", { messages: [simple], network: "-3" }, 1],
  ["another sender", { messages: [simple], from: OTHER }, 1],
  ["an expired request", { messages: [simple], valid_until: NOW }, 1],
  ["no messages", { messages: [] }, 1],
  ["five messages", { messages: Array(5).fill(simple) }, 1],
  ["structured items", { items: [{ type: "ton", ...simple }] }, 400],
  ["a raw address", { messages: [{ ...simple, address: other.toRawString() }] }, 1],
  ["a testnet address", { messages: [{ ...simple, address: other.toString({ testOnly: true }) }] }, 1],
  ["a negative amount", { messages: [{ ...simple, amount: "-1" }] }, 1],
  ["a fractional amount", { messages: [{ ...simple, amount: "0.5" }] }, 1],
  ["a broken payload", { messages: [{ ...simple, payload: "AAAA" }] }, 1],
  ["a broken stateInit", { messages: [{ ...simple, stateInit: base64(beginCell().endCell()) }] }, 1],
  ["extra currencies", { messages: [{ ...simple, extra_currency: { 100: "1" } }] }, 1],
] as const) {
  check(`${name} is refused`, (await errorCode(read(request))) === code);
}
check("params that are not JSON are refused",
  (await errorCode(() => readTonDappTransaction(["{"], owner, NOW))) === 1);

const payload = beginCell().storeUint(1, 32).endCell();
const [parsed] = read({ messages: [{ address: CONTRACT, amount: "5", payload: base64(payload) }] })().messages;
const sent = loadMessageRelaxed(
  beginCell().store(storeMessageRelaxed(toTonMessage(parsed))).endCell().beginParse(),
);
check("the signed message keeps address, bounce flag, amount and payload",
  sent.info.type === "internal" && sent.info.dest.equals(other) && sent.info.bounce &&
    sent.info.value.coins === 5n && sent.body.equals(payload));
const [soft] = read({ messages: [simple] })().messages;
check("a non-bounceable address stays so",
  (toTonMessage(soft).info as { bounce: boolean }).bounce === false);

// ── preview ─────────────────────────────────────────────────────────────────
console.log("\nApproval window:");
const usdt = TRUSTED_JETTONS[0];
const usdtWallet = getJettonWalletAddress(usdt, ownerAddress).toString();
const message = (address: string, amountNano: string, body?: Cell): TonDappMessage => ({
  address,
  amountNano,
  payload: body ? base64(body) : null,
  stateInit: null,
});
const transferBody = buildJettonTransferBody({ amount: 2_500_000n, recipient: other, sender: ownerAddress });
const preview = (...messages: TonDappMessage[]) => previewTonTransaction(messages, owner);

const known = preview(message(usdtWallet, "50000000", transferBody), message(OTHER, "1000000000"));
check("a known token shows its amount, its recipient and the total GRAM",
  known.risks.length === 0 && known.actions[0].kind === "token" && known.actions[0].recipient === OTHER &&
    JSON.stringify(known.outgoing) ===
      JSON.stringify([{ symbol: "USDT", amount: "2.5" }, { symbol: "GRAM", amount: "1.05" }]),
  known);
const twice = preview(message(usdtWallet, "1", transferBody), message(usdtWallet, "1", transferBody));
check("the same token is added up", twice.outgoing[0].amount === "5", twice);

const fake = preview(message(CONTRACT, "50000000", transferBody));
check("the same instruction to another contract is an unknown token",
  fake.risks.includes("unknownToken") && fake.actions[0].token === null && fake.outgoing.length === 1, fake);
const odd = preview(message(usdtWallet, "1", beginCell().storeUint(0x12345678, 32).endCell()));
check("an unreadable instruction to a known token account is flagged",
  odd.risks.includes("unreadableToken") && odd.actions[0].kind === "call", odd);
const cut = preview(message(usdtWallet, "1", beginCell().storeUint(0xf8a7ea5, 32).endCell()));
check("so is a cut-off transfer", cut.risks.includes("unreadableToken"), cut);
const nft = preview(message(CONTRACT, "1",
  beginCell().storeUint(0x5fcc3d14, 32).storeUint(0, 64).storeAddress(other).endCell()));
check("an NFT transfer is flagged and names the new owner",
  nft.risks.includes("nft") && nft.actions[0].recipient === OTHER, nft);
const comment = preview(message(OTHER, "1",
  beginCell().storeUint(0, 32).storeStringTail("order 7\u202e").endCell()));
check("a comment is shown without direction overrides", comment.actions[0].comment === "order 7", comment);
check("any other instruction is a contract call",
  preview(message(CONTRACT, "1", payload)).actions[0].kind === "call");

console.log("\nNFT purchases");
const SALE = Address.parse(`0:${"ab".repeat(32)}`);
const saleAddress = SALE.toString();
const pay = (address: string, amountNano: string, extra: Partial<TonDappMessage> = {}) => ({
  messages: [{ address, amountNano, payload: null, stateInit: null, ...extra }],
  validUntil: null,
});
check("a plain payment to a bounceable address may be a purchase",
  purchaseContract(pay(saleAddress, "1")) === SALE.toRawString());
check("a payment that would not bounce back is not one",
  purchaseContract(pay(SALE.toString({ bounceable: false }), "1")) === null);
check("nor is one with an instruction, without value, or with a second message",
  purchaseContract(pay(saleAddress, "1", { payload: "x" })) === null &&
    purchaseContract(pay(saleAddress, "0")) === null &&
    purchaseContract({ messages: [...pay(saleAddress, "1").messages, ...pay(OTHER, "1").messages], validUntil: null }) === null);

const offer = {
  status: "open",
  collection: { name: "Ion Gems" },
  listing: {
    address: `0:${"cd".repeat(32)}`,
    name: "Ion Gem #7\u202e",
    imageUrls: ["https://cdn.example/1.webp", "javascript:alert(1)"],
    market: "Getgems",
    saleContract: SALE.toRawString(),
    priceNano: "150000000000",
  },
};
const buy = (dto: Parameters<typeof readTonPurchase>[0], amount: bigint) =>
  readTonPurchase(dto, SALE.toRawString(), amount);
const open = buy(offer, 150_100_000_000n);
check("an open offer names the NFT and splits the amount",
  open?.status === "open" && open.name === "Ion Gem #7" && open.price === "150" && open.attached === "0.1" &&
    open.imageUrls.length === 1, open);
const raised = buy(offer, 140_000_000_000n);
check("a payment below the price is stopped", raised?.status === "priceChanged" && raised.price === "150", raised);
check("so is one for an NFT that is gone", buy({ status: "closed" }, 1n)?.status === "closed");
check("much more than the price is shown as an ordinary payment", buy(offer, 160_000_000_000n) === null);
check("so is anything the gateway does not vouch for, or an answer about another contract",
  buy({ ...offer, status: "unknown" }, 150_100_000_000n) === null &&
    buy({ ...offer, listing: { ...offer.listing, saleContract: OTHER } }, 150_100_000_000n) === null &&
    buy({ ...offer, listing: { ...offer.listing, priceNano: "1.5" } }, 150_100_000_000n) === null);

console.log("");
if (failures > 0) {
  console.log(`TON CONNECT CHECK FAILED — ${failures} failing check(s)`);
  process.exit(1);
}
console.log("TON CONNECT CHECK PASSED");
