// src/core/address-book/address-book.types.ts
//
// LOCAL, device-only address book (no server, no Simpl login). The schema mirrors
// the getsimpl-api /v1/me/address-book entry on purpose: a future OPT-IN sync —
// driven from the dashboard, which holds the Simpl session — is then a clean
// dedup-by-(family, addressKey) merge (the server already enforces that
// uniqueness). The extension itself never authenticates.

// Chain families. Matches the SERVER enum so export→server is 1:1. Note the one
// rename: the extension's ChainFamily calls Solana "solana"; here (and on the
// server) it is "svm". Map at the boundary with bookFamilyFromChainFamily().
export type AddressBookFamily = "evm" | "svm" | "bitcoin" | "ton" | "tron";

export const ADDRESS_BOOK_FAMILIES: readonly AddressBookFamily[] = [
  "evm",
  "svm",
  "bitcoin",
  "ton",
  "tron",
];

export const ADDRESS_BOOK_FAMILY_LABELS: Record<AddressBookFamily, string> = {
  evm: "EVM",
  svm: "Solana",
  bitcoin: "Bitcoin",
  ton: "TON",
  tron: "Tron",
};

export interface AddressBookEntry {
  id: string;
  label: string;
  /** Display form (EVM checksummed). */
  address: string;
  /** Normalized de-dup key (EVM lowercased; bech32 lowercased; other families verbatim). */
  addressKey: string;
  family: AddressBookFamily;
  note: string | null;
  isFavorite: boolean;
  /** ISO timestamps. */
  createdAt: string;
  updatedAt: string;
}

export interface CreateAddressBookInput {
  label: string;
  address: string;
  family: AddressBookFamily;
  note?: string | null;
  isFavorite?: boolean;
}

export interface UpdateAddressBookInput {
  label?: string;
  note?: string | null;
  isFavorite?: boolean;
}

/** Server-shaped payload for the dashboard-driven sync (chainType == family). */
export interface AddressBookSyncItem {
  label: string;
  address: string;
  chainType: AddressBookFamily;
  note: string | null;
}
