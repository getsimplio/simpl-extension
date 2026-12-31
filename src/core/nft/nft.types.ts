// src/core/nft/nft.types.ts

export type NftStandard =
  | "erc721"
  | "erc1155"
  // Solana: an ordinary token account holding exactly one unit.
  | "solana"
  // Solana: moved by the Metaplex program, which can enforce collection rules.
  | "solanaProgrammable"
  | "ton";

export type NftAttribute = { name: string; value: string };

// What the creator published about the item. Untrusted text and picture links.
export type NftMedia = {
  name: string | null;
  description: string | null;
  // Ordered candidates for the same picture.
  imageUrls: string[];
  attributes: NftAttribute[];
};

export type WalletNft = {
  // Unique within the wallet: chain, contract and token id.
  id: string;
  chainId: number;
  standard: NftStandard;
  // The address that holds the item, in the format of its network.
  owner: string;
  // EVM contract, Solana mint or TON item address.
  contract: string;
  // EVM only.
  tokenId: string | null;
  name: string;
  collection: string | null;
  // How many the owner holds. More than one only for ERC-1155.
  quantity: string;
  // Looks like advertising or a phishing lure. Shown apart, without its picture.
  suspicious: boolean;
  // Where the creator's JSON lives; null when `media` is already known.
  metadataUri: string | null;
  media: NftMedia | null;
};

export type NftPage = {
  items: WalletNft[];
  // Pass back to load the next page; null when everything is loaded.
  cursor: string | null;
};

export type NftSendPreview = {
  networkFee: string;
  // True when `networkFee` is a ceiling and the unspent part is refunded.
  networkFeeIsMaximum: boolean;
  nativeSymbol: string;
  // One-off deposit for opening the recipient's account (Solana).
  accountDeposit: string | null;
};

export type NftErrorCode =
  | "NFT_NOT_FOUND"
  | "NFT_NOT_OWNED"
  | "NFT_BAD_RECIPIENT"
  | "NFT_BAD_QUANTITY"
  | "NFT_TRANSFER_BLOCKED"
  | "NFT_LOCKED"
  | "NFT_NO_GAS"
  | "NFT_NETWORK";

const MESSAGES: Record<NftErrorCode, string> = {
  NFT_NOT_FOUND: "No NFT found at this address on the selected network.",
  NFT_NOT_OWNED: "This account does not hold this NFT.",
  NFT_BAD_RECIPIENT: "This address cannot receive the NFT.",
  NFT_BAD_QUANTITY: "Enter a whole number up to the amount you hold.",
  NFT_TRANSFER_BLOCKED: "The collection or the recipient refuses this transfer.",
  NFT_LOCKED: "This NFT is locked, for example listed for sale or staked.",
  NFT_NO_GAS: "Not enough balance for the network fee.",
  NFT_NETWORK: "The network is unavailable. Try again later.",
};

export class NftError extends Error {
  readonly code: NftErrorCode;

  constructor(code: NftErrorCode) {
    super(MESSAGES[code]);
    this.name = "NftError";
    this.code = code;
  }
}

export function nftId(chainId: number, contract: string, tokenId: string | null): string {
  return tokenId === null ? `${chainId}:${contract}` : `${chainId}:${contract}:${tokenId}`;
}
