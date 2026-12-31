// src/chains/ton/ton.nfts.ts
//
// NFTs on TON (TEP-62). Each NFT is its own contract that knows its owner, so
// the list comes from an indexer behind the Simpl gateway, and a transfer is a
// message from the owner's wallet to that contract.

import { Address, beginCell, type Cell } from "@ton/core";
import { cleanNftText, looksLikeSpamNft } from "../../core/nft/nft-safety";
import { nftImageUrls } from "../../core/nft/nft-media";
import { nftId, type NftPage, type WalletNft } from "../../core/nft/nft.types";
import { tonApiClient, type TonNftDto } from "../../core/ton/tonApiClient";
import type { TonChainConfig } from "./ton.config";

const OP_NFT_TRANSFER = 0x5fcc3d14;

// Attached for gas; the unspent part returns to the sender.
export const NFT_ATTACHED_NANO = 50_000_000n; // 0.05
// Balance needed to send: the above plus the wallet's own fee.
export const NFT_FEE_RESERVE_NANO = 60_000_000n; // 0.06

export function buildNftTransferBody(params: { recipient: Address; sender: Address }): Cell {
  return beginCell()
    .storeUint(OP_NFT_TRANSFER, 32)
    .storeUint(0, 64) // query id
    .storeAddress(params.recipient)
    .storeAddress(params.sender) // receives the unspent GRAM
    .storeBit(false) // no custom payload
    .storeCoins(1n) // makes the contract notify the recipient
    .storeBit(false) // empty forward payload
    .endCell();
}

export function toTonNft(chainId: number, owner: string, dto: TonNftDto): WalletNft | null {
  let contract: string;
  try {
    contract = Address.parse(dto.address ?? "").toString();
  } catch {
    return null;
  }
  const name = cleanNftText(dto.name, 80);
  const collection = cleanNftText(dto.collectionName, 60);
  return {
    id: nftId(chainId, contract, null),
    chainId,
    standard: "ton",
    owner,
    contract,
    tokenId: null,
    name: name ?? `${contract.slice(0, 4)}…${contract.slice(-4)}`,
    collection,
    quantity: "1",
    // Reviewed collections may have words like "reward" in their names.
    suspicious: dto.trusted !== true && looksLikeSpamNft(name, collection, dto.description),
    metadataUri: null,
    media: {
      name,
      description: cleanNftText(dto.description, 600),
      imageUrls: (dto.imageUrls ?? []).flatMap((url) => nftImageUrls(url, "")),
      attributes: (dto.attributes ?? []).flatMap((attribute) => {
        const label = cleanNftText(attribute.name, 60);
        const value = cleanNftText(attribute.value, 80);
        return label && value ? [{ name: label, value }] : [];
      }),
    },
  };
}

export async function loadTonNftPage(
  config: TonChainConfig,
  owner: string,
  cursor: string | null,
): Promise<NftPage> {
  const page = await tonApiClient.getNfts(config, owner, Number(cursor ?? 0));
  return {
    items: (page.items ?? []).flatMap((dto) => toTonNft(config.chainId, owner, dto) ?? []),
    cursor: typeof page.nextOffset === "number" ? String(page.nextOffset) : null,
  };
}
