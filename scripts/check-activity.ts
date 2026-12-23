// scripts/check-activity.ts
//
// Checks for the activity list: transfers received on every network, how they
// join the wallet's own records, and what must never be shown. Network answers
// are canned. Run with: npm run check:activity

import { Address } from "@ton/core";
import type { ParsedTransactionWithMeta } from "@solana/web3.js";
import type { TransactionHistoryItem } from "../src/core/transactions/transaction-history.service";

const { mergeActivity } = await import("../src/core/transactions/activity-merge");
const { fetchIncomingTransfers, hasIncomingHistory, mapIncomingTransfer } =
  await import("../src/core/transactions/incoming-transfers.service");
const { describeSolanaTransaction, loadSolanaActivity } = await import(
  "../src/chains/solana/solana.transactions"
);
const { SOLANA_MAINNET } = await import("../src/chains/solana/solana.config");
const { loadTonActivity } = await import("../src/chains/ton/ton.history");
const { TON_MAINNET } = await import("../src/chains/ton/ton.config");
const { TRUSTED_JETTONS } = await import("../src/chains/ton/ton.tokens");

let failures = 0;
function ok(label: string, condition: boolean): void {
  console.log(`${condition ? "PASS" : "FAIL"}: ${label}`);
  if (!condition) failures += 1;
}

const realFetch = globalThis.fetch;
type Answer = { status?: number; body: unknown };
function answerWith(answer: (url: string, body: any) => Answer): void {
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const { status = 200, body } = answer(
      String(input),
      init?.body ? JSON.parse(String(init.body)) : undefined,
    );
    return new Response(JSON.stringify(body), { status });
  }) as typeof fetch;
}

const ME = "0x1111111111111111111111111111111111111111";
const SENDER = "0x2222222222222222222222222222222222222222";
const HASH = `0x${"ab".repeat(32)}`;
const USDC = "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48";

console.log("=== received on EVM and TRON ===");
const row = (over: Record<string, unknown> = {}) => ({
  hash: HASH,
  direction: "in",
  from: SENDER,
  to: ME,
  symbol: "ETH",
  decimals: 18,
  amountRaw: "1500000000000000000",
  tokenAddress: null,
  timestamp: 1_797_000_000,
  ...over,
});
{
  const eth = mapIncomingTransfer(1, ME, row());
  ok(
    "native coin is mapped with its sender",
    eth?.amount === "1.5" &&
      eth.assetSymbol === "ETH" &&
      eth.fromAddress === SENDER &&
      eth.direction === "receive" &&
      eth.explorerUrl === `https://etherscan.io/tx/${HASH}`,
  );
  const usdc = mapIncomingTransfer(
    1,
    ME,
    row({ tokenAddress: USDC.toLowerCase(), amountRaw: "2500000", symbol: "SCAM", decimals: 2 }),
  );
  ok(
    "a token uses the wallet's own symbol and decimals, not the answer's",
    usdc?.assetSymbol === "USDC" && usdc.amount === "2.5",
  );
  ok(
    "a token the wallet does not list is dropped, whatever it calls itself",
    mapIncomingTransfer(1, ME, row({ tokenAddress: SENDER, symbol: "USDC" })) === null,
  );
  ok("BNB Chain has its own coin", mapIncomingTransfer(56, ME, row())?.assetSymbol === "BNB");
  for (const [label, bad] of [
    ["negative amount", { amountRaw: "-1" }],
    ["hash with markup", { hash: "javascript:alert(1)" }],
    ["missing time", { timestamp: undefined }],
    ["outgoing row", { direction: "out" }],
  ] as const) {
    ok(`malformed row is dropped: ${label}`, mapIncomingTransfer(1, ME, row(bad)) === null);
  }

  const tronUsdt = mapIncomingTransfer(728126428, "Tme", {
    ...row({ hash: "ab".repeat(32), amountRaw: "3000000", from: "Tsender" }),
    tokenAddress: "TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t",
  });
  ok("TRON USDT is mapped", tronUsdt?.assetSymbol === "USDT" && tronUsdt.amount === "3");
  ok(
    "TRX is mapped",
    mapIncomingTransfer(728126428, "Tme", row({ hash: "ab".repeat(32), amountRaw: "1000000" }))
      ?.assetSymbol === "TRX",
  );
  ok("test networks have no received history", !hasIncomingHistory(11155111));

  let asked = "";
  answerWith((url) => {
    asked = url;
    return { body: { items: [row()] } };
  });
  ok("rows are fetched", (await fetchIncomingTransfers(8453, ME)).length === 1);
  ok("the request names the network", asked.includes("/v1/evm/history") && asked.includes("chainId=8453"));
  for (const status of [501, 502]) {
    answerWith(() => ({ status, body: {} }));
    const failed = await fetchIncomingTransfers(1, ME).then(() => false, () => true);
    ok(`answer ${status} is a failure, not an empty history`, failed);
  }
}

console.log("=== joining with the wallet's own records ===");
{
  const base: TransactionHistoryItem = {
    ...mapIncomingTransfer(1, ME, row())!,
    direction: "send",
    fromAddress: ME,
    toAddress: SENDER,
  };
  const live = mapIncomingTransfer(1, ME, row())!;

  const swap = mergeActivity([{ ...base, direction: "swap", status: "submitted" }], [live]);
  ok(
    "a swap stays one row and takes the network's status",
    swap.length === 1 && swap[0].direction === "swap" && swap[0].status === "confirmed",
  );
  const sent = mergeActivity([base], [{ ...live, direction: "send", toAddress: ME }]);
  ok("the wallet's own send keeps its recipient", sent.length === 1 && sent[0].toAddress === SENDER);
  ok(
    "a send the wallet knows failed stays failed",
    mergeActivity([{ ...base, status: "failed" }], [{ ...live, direction: "send" }])[0].status === "failed",
  );
  ok(
    "a bridge row settles on its own",
    mergeActivity([{ ...base, direction: "bridge", status: "submitted" }], [live])[0].status === "submitted",
  );
  const two = mergeActivity([], [live, { ...live, assetSymbol: "USDC" }]);
  ok("two transfers in one transaction are two rows with own ids", new Set(two.map((i) => i.id)).size === 2);
  const order = mergeActivity(
    [{ ...base, id: "old", createdAt: "2026-01-01T00:00:00.000Z" }],
    [live],
  );
  ok("newest first", order[0].id === live.id);
}

console.log("=== Solana tokens ===");
const OWNER = "HAgk14JpMQLgt6rVgv7cBQFJWFto5Dqxi472uT3DKpqk";
const OTHER = "9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM";
const USDT_MINT = "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB";
const token = (owner: string, amount: string) => ({
  accountIndex: 1,
  mint: USDT_MINT,
  owner,
  uiTokenAmount: { amount, decimals: 6, uiAmount: null },
});
const solTx = (over: Record<string, unknown>, keys = [OTHER, OWNER]) =>
  ({
    version: 1,
    transaction: { message: { accountKeys: keys.map((pubkey) => ({ pubkey })) } },
    meta: {
      err: null,
      fee: 5000,
      preBalances: [1_000_000_000, 0],
      postBalances: [999_995_000, 0],
      preTokenBalances: [],
      postTokenBalances: [],
      ...over,
    },
  }) as unknown as ParsedTransactionWithMeta;
{
  // The usual shape: the owner is not even among the transaction's accounts.
  const received = describeSolanaTransaction(
    solTx(
      {
        preTokenBalances: [token(OTHER, "9000000")],
        postTokenBalances: [token(OTHER, "4000000"), token(OWNER, "5000000")],
      },
      [OTHER, USDT_MINT],
    ),
    OWNER,
  );
  ok(
    "received USDT is one row with amount and sender",
    received.length === 1 &&
      received[0].direction === "incoming" &&
      received[0].token?.mint === USDT_MINT &&
      received[0].amountRaw === 5_000_000n &&
      received[0].counterparty === OTHER,
  );
  const sentWithRent = describeSolanaTransaction(
    solTx(
      {
        preBalances: [1_000_000_000, 0],
        postBalances: [997_955_720, 2_039_280],
        preTokenBalances: [token(OWNER, "5000000")],
        postTokenBalances: [token(OWNER, "0"), token(OTHER, "5000000")],
      },
      [OWNER, OTHER],
    ),
    OWNER,
  );
  ok(
    "fee and account rent do not add a second row to a token send",
    sentWithRent.length === 1 && sentWithRent[0].direction === "outgoing",
  );
  const sol = describeSolanaTransaction(
    solTx({ postBalances: [499_995_000, 500_000_000] }),
    OWNER,
  );
  ok(
    "received SOL names its sender",
    sol.length === 1 && sol[0].token === null && sol[0].amountRaw === 500_000_000n && sol[0].counterparty === OTHER,
  );
  ok(
    "SOL crumbs are hidden",
    describeSolanaTransaction(solTx({ postBalances: [999_994_999, 1] }), OWNER).length === 0,
  );
  ok(
    "a transaction that only cost a fee is not a transfer",
    describeSolanaTransaction(solTx({}, [OWNER, OTHER]), OWNER).length === 0,
  );
  ok(
    "a failed transaction moved nothing",
    describeSolanaTransaction(solTx({ err: {}, postBalances: [499_995_000, 500_000_000] }), OWNER).length === 0,
  );

  const ACCOUNT = "So11111111111111111111111111111111111111112";
  const asked: string[] = [];
  const entry = (signature: string, slot: number) => ({
    signature, slot, err: null, memo: null, blockTime: 1_797_000_000 + slot, confirmationStatus: "finalized",
  });
  answerWith((url, body) => {
    if (url.endsWith("/v1/solana/portfolio")) {
      return { body: { owner: OWNER, tokens: [{ mint: USDT_MINT, tokenAccounts: [ACCOUNT], amount: "0", decimals: 6 }] } };
    }
    if (body.method === "getSignaturesForAddress") {
      asked.push(body.params[0]);
      const result = body.params[0] === ACCOUNT ? [entry("token", 2), entry("both", 1)] : [entry("both", 1), entry("broken", 3)];
      return { body: { jsonrpc: "2.0", id: body.id, result } };
    }
    if (body.params[0] === "broken") return { body: { error: { code: -32015, message: "unsupported version" } } };
    return { body: { result: solTx({ postBalances: [499_995_000, 500_000_000] }) } };
  });
  const loaded = await loadSolanaActivity(SOLANA_MAINNET, OWNER);
  ok("token accounts are asked too", asked.includes(ACCOUNT) && asked.includes(OWNER));
  ok(
    "one unreadable transaction does not lose the others, and none is doubled",
    loaded.map((i) => i.signature).join() === "token,both",
  );
  answerWith((url, body) =>
    url.endsWith("/v1/solana/portfolio")
      ? { status: 500, body: {} }
      : body.method === "getSignaturesForAddress"
        ? { body: { jsonrpc: "2.0", id: body.id, result: [entry("x", 1)] } }
        : { status: 429, body: {} },
  );
  ok(
    "nothing readable is a failure, not an empty history",
    await loadSolanaActivity(SOLANA_MAINNET, OWNER).then(() => false, () => true),
  );
}

console.log("=== TON jettons ===");
{
  const master = Address.parse(TRUSTED_JETTONS[0].master).toRawString();
  const from = "0:347ce7ba45b57353a5546954a77df66f9c0a95fd0b0c1d353cf420017f9fe41a";
  const event = { hash: "ab".repeat(32), direction: "in", from, amountNano: "5000000", timestamp: 1_797_000_000 };
  answerWith(() => ({
    body: {
      items: [
        { ...event, isJetton: true, jettonMaster: master },
        { ...event, isJetton: true, jettonMaster: from },
        { ...event, isJetton: false, jettonMaster: null, amountNano: "2000000000" },
      ],
    },
  }));
  const items = await loadTonActivity(TON_MAINNET, TRUSTED_JETTONS[1].master);
  ok("USDT and Gram are shown, an unknown jetton is not", items.length === 2);
  ok("the jetton keeps its identity", items[0].jetton?.symbol === "USDT" && items[1].jetton === null);
  ok("the sender is shown in wallet form", items[0].counterparty?.startsWith("UQ") === true);
}

globalThis.fetch = realFetch;
console.log(failures === 0 ? "\nAll activity checks passed." : `\n${failures} check(s) FAILED`);
process.exit(failures === 0 ? 0 : 1);
