// src/chains/ton/ton.swap.ts
//
// Swaps inside TON on STON.fi: the message that starts one. Pure, with no network
// access and no key material; ton.transactions.ts signs and sends.
//
// The Simpl router only names the pool contract, the smallest amount to accept
// and an id for tracking. Everything that decides where the money goes is fixed
// here: the exchange contracts are pinned, token wallets are computed locally from
// the wallet's own token list, and the result and any refund go to the sender. A
// wrong answer from the server can therefore spoil a price, but not redirect funds.
//
// Message layouts follow the official SDK (@ston-fi/sdk 3.0.1), and
// scripts/check-ton-swap.ts compares them with bytes the SDK produced.

import { Address, beginCell, type Cell } from "@ton/core";
import { getJettonWalletAddress } from "./ton.jetton-transfer";
import { resolveTrustedJetton, type TrustedJetton } from "./ton.tokens";

const OP_JETTON_TRANSFER = 0xf8a7ea5;
const OP_SWAP_V1 = 0x25938561;
const OP_SWAP_V2 = 0x6664de2a;
const OP_PTON_TRANSFER_V2 = 0x01f3835d;

type StonRouter = {
  version: 1 | 2;
  // The router's wallet for wrapped GRAM.
  gramWallet: string;
};

/**
 * STON.fi contracts that hold practically all liquidity of the wallet's tokens,
 * from the router list of its public API. Ours keeps the same list
 * (src/trade/cross/stonfi.ts); a contract missing here is refused.
 */
const ROUTERS: Record<string, StonRouter> = {
  "EQB3ncyBUTjZUA5EnFKR5_EnOMI9V1tTEAAPaiU71gc4TiUt": {
    version: 1,
    gramWallet: "EQARULUYsmJq1RiZ-YiH-IJLcAZUVkVff-KBPwEmmaQGH6aC",
  },
  "EQCS4UEa5UaJLzOyyKieqQOQ2P9M-7kXpkO5HnP3Bv250cN3": {
    version: 2,
    gramWallet: "EQCSIMGBps_qzRG3uPYhON8bucyCtu0mYdL1-u4gSz77IBa3",
  },
  "EQDx--jUU9PUtHltPYZX7wdzIi0SPY3KZ8nvOs0iZvQJd6Ql": {
    version: 2,
    gramWallet: "EQDwOyDlewGw8MkeXgZ_oOmPTIhJIlaJwhJmf4ffIPKv-294",
  },
  "EQAyD7O8CvVdR8AEJcr96fHI1ifFq21S8QMt1czi5IfJPyfA": {
    version: 2,
    gramWallet: "EQAyvcnP0RexLvnsQMXfKYnk18Bzl3Y-iGt6bXqFB75ugXmE",
  },
};

export function isKnownTonSwapRouter(router: string): boolean {
  return Object.hasOwn(ROUTERS, router);
}

/** What the router's answer adds to the user's own request. */
export type TonSwapOrder = {
  router: string;
  /** Unique per swap; its progress is looked up by it. Decimal uint64. */
  queryId: string;
  /** Unix seconds. Later the exchange refunds instead of swapping (v2 only). */
  deadline: number;
  /** Simpl fee, taken by the exchange from the received token (v2 only). */
  feeAddress: string | null;
  feeBps: number;
  /** Follows the swap at GET /v1/trade/cross/status. */
  trackingId: string;
};

export type TonSwapRequest = {
  order: TonSwapOrder;
  /** Jetton master, or null for GRAM. */
  offerMaster: string | null;
  askMaster: string | null;
  amount: bigint;
  minAskAmount: bigint;
  owner: Address;
};

/** The highest fee a swap message may carry. */
export const TON_SWAP_MAX_FEE_BPS = 100;
/** Fee of the user's own wallet contract, on top of what is attached. */
const WALLET_FEE_NANO = 20_000_000n;
/** Typical part of the attached GRAM that is spent; the rest comes back. */
export const TON_SWAP_TYPICAL_FEE_NANO = 70_000_000n;

type Gas = { attached: bigint; forward: bigint };

/** GRAM sent along for gas, from the SDK. Does not include a sold GRAM amount. */
function gasFor(version: 1 | 2, offersGram: boolean, asksGram: boolean): Gas {
  if (version === 1) {
    if (offersGram) return { attached: 185_000_000n, forward: 185_000_000n };
    return asksGram
      ? { attached: 170_000_000n, forward: 125_000_000n }
      : { attached: 220_000_000n, forward: 175_000_000n };
  }
  return offersGram
    ? { attached: 310_000_000n, forward: 300_000_000n }
    : { attached: 300_000_000n, forward: 240_000_000n };
}

/** GRAM needed on the balance besides a sold GRAM amount. Null: unknown contract. */
export function tonSwapGasNeeded(
  router: string,
  offersGram: boolean,
  asksGram: boolean,
): bigint | null {
  if (!isKnownTonSwapRouter(router)) return null;
  return gasFor(ROUTERS[router].version, offersGram, asksGram).attached + WALLET_FEE_NANO;
}

/** The most any route may need, for limits shown before the route is known. */
export const TON_SWAP_MAX_GAS_NANO = 310_000_000n + WALLET_FEE_NANO;

export type TonSwapMessage = { to: Address; value: bigint; body: Cell };

function trusted(master: string): TrustedJetton {
  const jetton = resolveTrustedJetton(master);
  if (!jetton) throw new Error("Unknown TON token.");
  return jetton;
}

export function buildTonSwapMessage(request: TonSwapRequest): TonSwapMessage {
  const { order, offerMaster, askMaster, amount, minAskAmount, owner } = request;
  if (!isKnownTonSwapRouter(order.router)) throw new Error("Unknown exchange contract.");
  if (amount <= 0n || minAskAmount <= 0n) throw new Error("Invalid swap amount.");
  if (offerMaster === null && askMaster === null) throw new Error("Nothing to swap.");
  if (
    offerMaster !== null &&
    askMaster !== null &&
    trusted(offerMaster) === trusted(askMaster)
  ) {
    throw new Error("Nothing to swap.");
  }

  const { version, gramWallet } = ROUTERS[order.router];
  const router = Address.parse(order.router);
  const queryId = BigInt(order.queryId);
  const gas = gasFor(version, offerMaster === null, askMaster === null);
  const routerAskWallet =
    askMaster === null
      ? Address.parse(gramWallet)
      : getJettonWalletAddress(trusted(askMaster), router);

  const swap =
    version === 1
      ? buildSwapV1({ routerAskWallet, minAskAmount, owner })
      : buildSwapV2({ routerAskWallet, minAskAmount, owner, order });

  if (offerMaster === null) {
    return {
      to: Address.parse(gramWallet),
      value: amount + gas.attached,
      body:
        version === 1
          ? buildTransfer({ queryId, amount, router, responseTo: null, forward: gas.forward, swap })
          : beginCell()
              .storeUint(OP_PTON_TRANSFER_V2, 32)
              .storeUint(queryId, 64)
              .storeCoins(amount)
              .storeAddress(owner) // refund
              .storeBit(true)
              .storeRef(swap)
              .endCell(),
    };
  }

  return {
    to: getJettonWalletAddress(trusted(offerMaster), owner),
    value: gas.attached,
    body: buildTransfer({ queryId, amount, router, responseTo: owner, forward: gas.forward, swap }),
  };
}

function buildTransfer(p: {
  queryId: bigint;
  amount: bigint;
  router: Address;
  responseTo: Address | null;
  forward: bigint;
  swap: Cell;
}): Cell {
  return beginCell()
    .storeUint(OP_JETTON_TRANSFER, 32)
    .storeUint(p.queryId, 64)
    .storeCoins(p.amount)
    .storeAddress(p.router)
    .storeAddress(p.responseTo)
    .storeBit(false) // no custom payload
    .storeCoins(p.forward)
    .storeBit(true)
    .storeRef(p.swap)
    .endCell();
}

function buildSwapV1(p: {
  routerAskWallet: Address;
  minAskAmount: bigint;
  owner: Address;
}): Cell {
  return beginCell()
    .storeUint(OP_SWAP_V1, 32)
    .storeAddress(p.routerAskWallet)
    .storeCoins(p.minAskAmount)
    .storeAddress(p.owner)
    .storeBit(false) // no referral: v1 has a fixed rate only
    .endCell();
}

function buildSwapV2(p: {
  routerAskWallet: Address;
  minAskAmount: bigint;
  owner: Address;
  order: TonSwapOrder;
}): Cell {
  const { feeAddress, feeBps, deadline } = p.order;
  if (!Number.isInteger(feeBps) || feeBps < 0 || feeBps > TON_SWAP_MAX_FEE_BPS) {
    throw new Error("Invalid swap fee.");
  }
  const details = beginCell()
    .storeCoins(p.minAskAmount)
    .storeAddress(p.owner) // receiver
    .storeCoins(0) // no custom payload
    .storeMaybeRef(null)
    .storeCoins(0) // no refund payload
    .storeMaybeRef(null)
    .storeUint(feeAddress ? feeBps : 0, 16)
    .storeAddress(feeAddress ? Address.parse(feeAddress) : null)
    .endCell();
  return beginCell()
    .storeUint(OP_SWAP_V2, 32)
    .storeAddress(p.routerAskWallet)
    .storeAddress(p.owner) // refund
    .storeAddress(p.owner) // unspent gas
    .storeUint(deadline, 64)
    .storeRef(details)
    .endCell();
}
