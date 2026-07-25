// src/core/address-book/address-book.repository.ts
//
// Thin persistence for the local address book over chrome.storage.local (the same
// KeyValueStorageAdapter the wallet uses). CRUD/validation live in the service;
// this layer only reads/writes the raw list.

import {
  createDefaultStorageAdapter,
  type KeyValueStorageAdapter,
} from "../storage/storage.repository";
import type { AddressBookEntry } from "./address-book.types";

// chrome.storage.local key. Deliberately NOT wallet-scoped: contacts belong to the
// user, not a specific vault, so they SURVIVE a wallet reset / re-import.
// StorageRepository.clearWalletScopedStorage() intentionally leaves this key
// alone; only a full clearAll() (chrome.storage.clear) removes it.
const ADDRESS_BOOK_STORAGE_KEY = "addressBook";

function isEntry(value: unknown): value is AddressBookEntry {
  if (typeof value !== "object" || value === null) return false;
  const e = value as Partial<AddressBookEntry>;
  return (
    typeof e.id === "string" &&
    typeof e.label === "string" &&
    typeof e.address === "string" &&
    typeof e.addressKey === "string" &&
    typeof e.family === "string"
  );
}

export class AddressBookRepository {
  constructor(
    private readonly adapter: KeyValueStorageAdapter = createDefaultStorageAdapter()
  ) {}

  async list(): Promise<AddressBookEntry[]> {
    const result = await this.adapter.get([ADDRESS_BOOK_STORAGE_KEY]);
    const raw = result[ADDRESS_BOOK_STORAGE_KEY];
    return Array.isArray(raw) ? raw.filter(isEntry) : [];
  }

  async saveAll(entries: AddressBookEntry[]): Promise<void> {
    await this.adapter.set({ [ADDRESS_BOOK_STORAGE_KEY]: entries });
  }
}

export const addressBookRepository = new AddressBookRepository();
