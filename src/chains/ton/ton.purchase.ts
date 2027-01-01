// src/chains/ton/ton.purchase.ts
//
// Buying a listed NFT on TON is a plain transfer of its price to a sale
// contract, so offline it looks like any other transfer. The gateway reads the
// contract and tells what it sells; the window then names the NFT. Without an
// answer the transaction is shown as the transfer it is.

import { Address } from "@ton/core";
import { cleanNftText } from "../../core/nft/nft-safety";
import { nftImageUrls } from "../../core/nft/nft-media";
import { tonApiClient, type TonSaleDto } from "../../core/ton/tonApiClient";
import type { TonChainConfig } from "./ton.config";
import type { TonDappTransaction } from "./ton.connect";
import { nanoToTon } from "./ton.format";

// A purchase attaches 0.1 GRAM for the contracts. Much more than that on top of
// the price is not a purchase this window can explain.
const MAX_ATTACHED_NANO = 500_000_000n; // 0.5
const TIMEOUT_MS = 12_000;

export type TonPurchase =
  | {
      status: "open";
      name: string;
      collection: string;
      market: string;
      nft: string;
      imageUrls: string[];
      price: string;
      // Sent on top of the price for the contracts.
      attached: string;
    }
  // The NFT is sold or withdrawn, or costs more than the site asks to send.
  | { status: "closed" }
  | { status: "priceChanged"; price: string }
  | null;

// The contract to look up, when a transaction has the shape of a purchase: one
// bounceable message with value and nothing else. Bounceable matters: a payment
// that comes too late returns.
export function purchaseContract(transaction: TonDappTransaction): string | null {
  const [message] = transaction.messages;
  if (transaction.messages.length !== 1 || !message || message.payload || message.stateInit) {
    return null;
  }
  const { address, isBounceable } = Address.parseFriendly(message.address);
  if (!isBounceable || address.workChain !== 0 || BigInt(message.amountNano) === 0n) return null;
  return address.toRawString();
}

export function readTonPurchase(dto: TonSaleDto, contract: string, amountNano: bigint): TonPurchase {
  if (dto.status === "closed") return { status: "closed" };
  const { listing, collection } = dto;
  if (dto.status !== "open" || !listing || listing.saleContract?.toLowerCase() !== contract) return null;

  const name = cleanNftText(listing.name, 80);
  const collectionName = cleanNftText(collection?.name, 60);
  const market = cleanNftText(listing.market, 40);
  if (!name || !collectionName || !market || !/^[1-9]\d{0,24}$/.test(listing.priceNano ?? "")) return null;
  let nft: string;
  try {
    nft = Address.parse(listing.address ?? "").toString();
  } catch {
    return null;
  }

  const price = BigInt(listing.priceNano!);
  const attached = amountNano - price;
  if (attached < 0n) return { status: "priceChanged", price: nanoToTon(price) };
  if (attached > MAX_ATTACHED_NANO) return null;
  return {
    status: "open",
    name,
    collection: collectionName,
    market,
    nft,
    imageUrls: (listing.imageUrls ?? []).flatMap((url) => nftImageUrls(url, "")),
    price: nanoToTon(price),
    attached: nanoToTon(attached),
  };
}

export async function loadTonPurchase(
  config: TonChainConfig,
  transaction: TonDappTransaction,
): Promise<TonPurchase> {
  const contract = purchaseContract(transaction);
  if (!contract) return null;
  const dto = await Promise.race([
    tonApiClient.getSale(config, contract),
    new Promise<never>((_, reject) =>
      setTimeout(() => reject(new Error("The sale check timed out.")), TIMEOUT_MS),
    ),
  ]);
  return readTonPurchase(dto, contract, BigInt(transaction.messages[0]!.amountNano));
}
