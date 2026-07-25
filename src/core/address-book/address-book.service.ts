// src/core/address-book/address-book.service.ts
//
// Business logic for the local address book: per-family address validation +
// normalization (reusing the same validators the Send flow uses), de-dup, and
// the sync-export/import seam. No network, no auth — purely local.

import { getAddress, isAddress } from "ethers";
import { isValidTronAddress } from "../../chains/tron/tron.address";
import { isValidBitcoinAddress } from "../../chains/bitcoin/bitcoin.address";
import { isValidSolanaAddress } from "../../chains/solana/solana.address";
import { isValidTonAddress } from "../../chains/ton/ton.address";
import { getBitcoinConfigByChainId } from "../../chains/bitcoin/bitcoin.config";
import {
  BITCOIN_MAINNET_CHAIN_ID,
  getChainFamily,
  type ChainFamily,
} from "../networks/chain-registry";
import {
  addressBookRepository,
  AddressBookRepository,
} from "./address-book.repository";
import {
  ADDRESS_BOOK_FAMILIES,
  type AddressBookEntry,
  type AddressBookFamily,
  type AddressBookSyncItem,
  type CreateAddressBookInput,
  type UpdateAddressBookInput,
} from "./address-book.types";

/** The extension's ChainFamily calls Solana "solana"; the book/server call it "svm". */
export function bookFamilyFromChainFamily(family: ChainFamily): AddressBookFamily {
  return family === "solana" ? "svm" : family;
}

/** Map the active wallet chainId to the book family. */
export function bookFamilyFromChainId(chainId: number): AddressBookFamily {
  return bookFamilyFromChainFamily(getChainFamily(chainId));
}

/** A user-facing validation failure (safe to show). */
export class AddressBookError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AddressBookError";
  }
}

const BECH32_PREFIX_RE = /^(bc1|tb1|bcrt1)/i;

/**
 * Validate + normalize an address for its family into a display form and a de-dup
 * key. EVM is checksummed; bech32 BTC is lowercased for the key; case-sensitive
 * families are kept verbatim. Throws AddressBookError on an invalid address —
 * matching the server's per-family validation so a synced entry can't be rejected.
 */
export function normalizeForFamily(
  family: AddressBookFamily,
  raw: string
): { address: string; addressKey: string } {
  const s = raw.trim();
  if (!s) throw new AddressBookError("Address is required.");

  switch (family) {
    case "evm": {
      if (!isAddress(s)) throw new AddressBookError("That is not a valid EVM address.");
      const checksummed = getAddress(s);
      return { address: checksummed, addressKey: checksummed.toLowerCase() };
    }
    case "svm": {
      if (!isValidSolanaAddress(s)) throw new AddressBookError("That is not a valid Solana address.");
      return { address: s, addressKey: s };
    }
    case "tron": {
      if (!isValidTronAddress(s)) throw new AddressBookError("That is not a valid Tron address.");
      return { address: s, addressKey: s };
    }
    case "ton": {
      if (!isValidTonAddress(s)) throw new AddressBookError("That is not a valid TON address.");
      return { address: s, addressKey: s };
    }
    case "bitcoin": {
      const config = getBitcoinConfigByChainId(BITCOIN_MAINNET_CHAIN_ID);
      if (!config || !isValidBitcoinAddress(s, config)) {
        throw new AddressBookError("That is not a valid Bitcoin address.");
      }
      return { address: s, addressKey: BECH32_PREFIX_RE.test(s) ? s.toLowerCase() : s };
    }
    default:
      throw new AddressBookError("Unsupported chain.");
  }
}

const nowIso = (): string => new Date().toISOString();

function newId(): string {
  const c = (globalThis as { crypto?: Crypto }).crypto;
  if (c && typeof c.randomUUID === "function") return c.randomUUID();
  return `ab-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

function coerceFamily(value: unknown): AddressBookFamily | null {
  if (typeof value !== "string") return null;
  const v = value === "solana" ? "svm" : value;
  return (ADDRESS_BOOK_FAMILIES as readonly string[]).includes(v) ? (v as AddressBookFamily) : null;
}

export class AddressBookService {
  constructor(private readonly repo: AddressBookRepository = addressBookRepository) {}

  list(): Promise<AddressBookEntry[]> {
    return this.repo.list();
  }

  async listByFamily(family: AddressBookFamily): Promise<AddressBookEntry[]> {
    return (await this.repo.list()).filter((e) => e.family === family);
  }

  /** Add an entry. Idempotent: an identical (family, addressKey) returns the existing one. */
  async create(input: CreateAddressBookInput): Promise<AddressBookEntry> {
    const label = input.label.trim();
    if (!label) throw new AddressBookError("Give this address a label.");
    const { address, addressKey } = normalizeForFamily(input.family, input.address);

    const entries = await this.repo.list();
    const existing = entries.find((e) => e.family === input.family && e.addressKey === addressKey);
    if (existing) return existing;

    const at = nowIso();
    const entry: AddressBookEntry = {
      id: newId(),
      label,
      address,
      addressKey,
      family: input.family,
      note: input.note?.trim() || null,
      isFavorite: input.isFavorite ?? false,
      createdAt: at,
      updatedAt: at,
    };
    await this.repo.saveAll([entry, ...entries]);
    return entry;
  }

  async update(id: string, patch: UpdateAddressBookInput): Promise<AddressBookEntry | null> {
    const entries = await this.repo.list();
    const idx = entries.findIndex((e) => e.id === id);
    if (idx < 0) return null;

    const next: AddressBookEntry = { ...entries[idx], updatedAt: nowIso() };
    if (patch.label !== undefined) {
      const l = patch.label.trim();
      if (!l) throw new AddressBookError("Give this address a label.");
      next.label = l;
    }
    if (patch.note !== undefined) next.note = patch.note?.trim() || null;
    if (patch.isFavorite !== undefined) next.isFavorite = patch.isFavorite;

    entries[idx] = next;
    await this.repo.saveAll(entries);
    return next;
  }

  async remove(id: string): Promise<void> {
    const entries = await this.repo.list();
    await this.repo.saveAll(entries.filter((e) => e.id !== id));
  }

  async toggleFavorite(id: string): Promise<AddressBookEntry | null> {
    const entry = (await this.repo.list()).find((e) => e.id === id);
    if (!entry) return null;
    return this.update(id, { isFavorite: !entry.isFavorite });
  }

  /** Find a saved entry for a family whose address matches (case-insensitively). */
  async findByAddress(family: AddressBookFamily, address: string): Promise<AddressBookEntry | null> {
    const key = address.trim().toLowerCase();
    return (await this.repo.list()).find((e) => e.family === family && e.addressKey.toLowerCase() === key) ?? null;
  }

  // --- sync seam (v1: manual export/import; the dashboard pushes to the server) ---

  /** Server-shaped payload (chainType == family) for a dashboard-driven import into /v1/me/address-book. */
  async exportForSync(): Promise<AddressBookSyncItem[]> {
    return (await this.repo.list()).map((e) => ({
      label: e.label,
      address: e.address,
      chainType: e.family,
      note: e.note,
    }));
  }

  /** Merge server-shaped items into the local book (validate + dedup). Returns counts. */
  async importItems(items: unknown): Promise<{ imported: number; skipped: number }> {
    if (!Array.isArray(items)) throw new AddressBookError("Import file is not a list of addresses.");
    let imported = 0;
    let skipped = 0;
    for (const raw of items) {
      if (typeof raw !== "object" || raw === null) {
        skipped += 1;
        continue;
      }
      const r = raw as { label?: unknown; address?: unknown; chainType?: unknown; family?: unknown; note?: unknown };
      const family = coerceFamily(r.chainType ?? r.family);
      if (!family || typeof r.address !== "string" || typeof r.label !== "string") {
        skipped += 1;
        continue;
      }
      try {
        const before = (await this.repo.list()).length;
        await this.create({
          label: r.label,
          address: r.address,
          family,
          note: typeof r.note === "string" ? r.note : null,
        });
        const after = (await this.repo.list()).length;
        if (after > before) imported += 1;
        else skipped += 1; // dedup hit
      } catch {
        skipped += 1; // invalid address
      }
    }
    return { imported, skipped };
  }
}

export const addressBookService = new AddressBookService();
