// src/core/nft/nft-store.ts
//
// What the user told the wallet about NFTs, kept on this device: items added by
// hand on EVM networks, and items they hid.

const SAVED_KEY = "simple:savedNfts:v1";
const HIDDEN_KEY = "simple:hiddenNfts:v1";

export type SavedNft = {
  chainId: number;
  // The account it was added for, lower case.
  owner: string;
  contract: string;
  // null: the contract lists its tokens itself, so all of the owner's are shown.
  tokenId: string | null;
};

function read<T>(key: string, isValid: (value: unknown) => value is T): T[] {
  try {
    const parsed: unknown = JSON.parse(globalThis.localStorage?.getItem(key) ?? "[]");
    return Array.isArray(parsed) ? parsed.filter(isValid) : [];
  } catch {
    return [];
  }
}

function write(key: string, value: unknown[]): void {
  try {
    globalThis.localStorage?.setItem(key, JSON.stringify(value));
  } catch {
    // Storage is optional here.
  }
}

function isSavedNft(value: unknown): value is SavedNft {
  const item = value as Partial<SavedNft> | null;
  return (
    typeof item?.chainId === "number" &&
    typeof item.owner === "string" &&
    typeof item.contract === "string" &&
    (item.tokenId === null || typeof item.tokenId === "string")
  );
}

const isString = (value: unknown): value is string => typeof value === "string";

function same(a: SavedNft, b: SavedNft): boolean {
  return (
    a.chainId === b.chainId &&
    a.owner.toLowerCase() === b.owner.toLowerCase() &&
    a.contract.toLowerCase() === b.contract.toLowerCase() &&
    a.tokenId === b.tokenId
  );
}

export const nftStore = {
  listSaved(chainId: number, owner: string): SavedNft[] {
    return read(SAVED_KEY, isSavedNft).filter(
      (item) => item.chainId === chainId && item.owner === owner.toLowerCase(),
    );
  },

  save(item: SavedNft): void {
    const entry = { ...item, owner: item.owner.toLowerCase() };
    const others = read(SAVED_KEY, isSavedNft).filter((saved) => !same(saved, entry));
    write(SAVED_KEY, [...others, entry]);
  },

  hidden(): Set<string> {
    return new Set(read(HIDDEN_KEY, isString));
  },

  setHidden(id: string, hidden: boolean): void {
    const ids = this.hidden();
    if (hidden) ids.add(id);
    else ids.delete(id);
    write(HIDDEN_KEY, [...ids]);
  },
};
