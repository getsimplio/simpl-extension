// src/core/balances/cross-balance.service.ts
//
// Balances the Swap screen needs on Bitcoin and TON, with the part of the
// balance that must stay behind for the network fee. Same contract as
// chain-balance.service: a failed read is "error", never a made-up zero.

import { BITCOIN_MAINNET, TX_OVERHEAD_VBYTES } from "../../chains/bitcoin/bitcoin.config";
import { loadBitcoinUtxos, sumUtxos } from "../../chains/bitcoin/bitcoin.balance";
import { scriptHexForAddress } from "../../chains/bitcoin/bitcoin.address";
import { getBitcoinFeeQuotes } from "../../chains/bitcoin/bitcoin.fees";
import { satsToBtc } from "../../chains/bitcoin/bitcoin.format";
import { estimateFeeSats } from "../../chains/bitcoin/bitcoin.transactions";
import { TON_MAINNET } from "../../chains/ton/ton.config";
import { getTonBalance } from "../../chains/ton/ton.balance";
import { getTonJettonBalances } from "../../chains/ton/ton.jettons";
import { resolveTrustedJetton } from "../../chains/ton/ton.tokens";
import { TON_FEE_RESERVE_NANO } from "../../chains/ton/ton.transactions";
import { UNAVAILABLE_BALANCE, type ResolvedBalance } from "./chain-balance.service";

export type SpendableBalance = ResolvedBalance & {
  /** Base units of the network's own coin to keep for the fee. */
  reserveBaseUnits: bigint;
};

const FAILED: SpendableBalance = {
  status: "error",
  baseUnits: null,
  formatted: null,
  reserveBaseUnits: 0n,
};

/** The reserve is the fee of sending everything at the rate swaps use. */
export async function resolveBitcoinBalance(
  addresses: string[] | null,
): Promise<SpendableBalance> {
  if (!addresses) return { ...UNAVAILABLE_BALANCE, reserveBaseUnits: 0n };
  try {
    const owned = Array.from(new Set(addresses)).map((address) => ({
      address,
      scriptHex: scriptHexForAddress(address, BITCOIN_MAINNET),
    }));
    const [utxos, fees] = await Promise.all([
      loadBitcoinUtxos(BITCOIN_MAINNET, owned),
      getBitcoinFeeQuotes(BITCOIN_MAINNET),
    ]);
    const total = sumUtxos(utxos);
    // Coin selection prices two outputs, so the maximum has to as well.
    const reserve =
      utxos.length > 0
        ? estimateFeeSats(utxos.length, 2, fees.fast.satPerVb)
        : BigInt(TX_OVERHEAD_VBYTES);
    return {
      status: "loaded",
      baseUnits: total.toString(),
      formatted: satsToBtc(total),
      reserveBaseUnits: reserve,
    };
  } catch {
    return FAILED;
  }
}

export async function resolveTonBalance(params: {
  owner: string | null;
  /** null: the network's own coin. */
  jettonMaster: string | null;
}): Promise<SpendableBalance> {
  const { owner, jettonMaster } = params;
  if (!owner) return { ...UNAVAILABLE_BALANCE, reserveBaseUnits: 0n };
  try {
    if (jettonMaster === null) {
      const balance = await getTonBalance(owner, TON_MAINNET);
      return {
        status: "loaded",
        baseUnits: balance.raw.toString(),
        formatted: balance.formatted,
        reserveBaseUnits: TON_FEE_RESERVE_NANO,
      };
    }
    // The wallet reads balances of its own jetton list only.
    const trusted = resolveTrustedJetton(jettonMaster);
    if (!trusted) return { ...UNAVAILABLE_BALANCE, reserveBaseUnits: 0n };
    const held = (await getTonJettonBalances(owner, TON_MAINNET)).find(
      (jetton) => jetton.master === trusted.master,
    );
    return {
      status: "loaded",
      baseUnits: held ? held.rawBalance.toString() : "0",
      formatted: held ? held.formatted : "0",
      reserveBaseUnits: 0n,
    };
  } catch {
    return FAILED;
  }
}
