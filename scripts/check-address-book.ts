// scripts/check-address-book.ts
//
// Exercises the local address-book service against an in-memory adapter (no
// chrome, no network). Mirrors the other check:* scripts.

import { MemoryStorageAdapter } from "../src/core/storage/storage.repository";
import { AddressBookRepository } from "../src/core/address-book/address-book.repository";
import {
  AddressBookError,
  AddressBookService,
  bookFamilyFromChainId,
} from "../src/core/address-book/address-book.service";
import { ETHEREUM_MAINNET_CHAIN_ID, SOLANA_MAINNET_CHAIN_ID } from "../src/core/networks/chain-registry";

const EVM_LOWER = "0xd8da6bf26964af9d7eed9e03e53415d37aa96045";
const EVM_CHECKSUM = "0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045";
const SOLANA = "So11111111111111111111111111111111111111112";
const TRON = "TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t";
const BTC = "bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4";

let failures = 0;
function check(label: string, cond: boolean): void {
  console.log(`${cond ? "PASS" : "FAIL"} — ${label}`);
  if (!cond) failures += 1;
}
async function throwsAddressBookError(fn: () => Promise<unknown>): Promise<boolean> {
  try {
    await fn();
    return false;
  } catch (e) {
    return e instanceof AddressBookError;
  }
}

console.log("START ADDRESS-BOOK CHECK\n");

const svc = new AddressBookService(new AddressBookRepository(new MemoryStorageAdapter()));

// family mapping (solana → svm)
check("bookFamilyFromChainId(ethereum) === evm", bookFamilyFromChainId(ETHEREUM_MAINNET_CHAIN_ID) === "evm");
check("bookFamilyFromChainId(solana) === svm", bookFamilyFromChainId(SOLANA_MAINNET_CHAIN_ID) === "svm");

// create EVM → checksummed display form
const evm = await svc.create({ label: "Cold", address: EVM_LOWER, family: "evm" });
check("EVM stored checksummed", evm.address === EVM_CHECKSUM);
check("EVM addressKey lowercased", evm.addressKey === EVM_LOWER);

// idempotent: checksummed input dedups to the same entry
const evmAgain = await svc.create({ label: "Dup", address: EVM_CHECKSUM, family: "evm" });
check("EVM create is idempotent (same id)", evmAgain.id === evm.id);
check("no duplicate row", (await svc.list()).length === 1);

// other families accept valid, reject garbage + wrong-family
const sol = await svc.create({ label: "Sol", address: SOLANA, family: "svm" });
check("Solana entry created", sol.family === "svm" && sol.address === SOLANA);
const tron = await svc.create({ label: "Tron", address: TRON, family: "tron" });
check("Tron entry created", tron.family === "tron");
const btc = await svc.create({ label: "BTC", address: BTC, family: "bitcoin" });
check("Bitcoin (bech32) entry created, key lowercased", btc.family === "bitcoin" && btc.addressKey === BTC.toLowerCase());

check("garbage EVM rejected", await throwsAddressBookError(() => svc.create({ label: "x", address: "0x123", family: "evm" })));
check("EVM address under svm rejected", await throwsAddressBookError(() => svc.create({ label: "x", address: EVM_LOWER, family: "svm" })));
check("empty label rejected", await throwsAddressBookError(() => svc.create({ label: "  ", address: SOLANA, family: "svm" })));

// listByFamily + findByAddress
check("listByFamily(evm) has 1", (await svc.listByFamily("evm")).length === 1);
check("findByAddress case-insensitive", (await svc.findByAddress("evm", EVM_CHECKSUM.toUpperCase()))?.id === evm.id);

// update + toggle + remove
const renamed = await svc.update(evm.id, { label: "Treasury", isFavorite: true });
check("update label + favorite", renamed?.label === "Treasury" && renamed?.isFavorite === true);
const toggled = await svc.toggleFavorite(evm.id);
check("toggleFavorite flips", toggled?.isFavorite === false);
await svc.remove(sol.id);
check("remove drops the entry", (await svc.findByAddress("svm", SOLANA)) === null);

// export → import round-trip (dedup on re-import)
const exported = await svc.exportForSync();
check("export shape uses chainType", exported.length === 3 && exported.every((e) => typeof e.chainType === "string"));
const { imported, skipped } = await svc.importItems(exported);
check("re-import is fully deduped (0 imported)", imported === 0 && skipped === 3);
const fresh = new AddressBookService(new AddressBookRepository(new MemoryStorageAdapter()));
const freshRes = await fresh.importItems(exported);
check("import into empty book adds all", freshRes.imported === 3 && (await fresh.list()).length === 3);

console.log(`\n${failures === 0 ? "ALL PASS" : `${failures} FAILURE(S)`}`);
process.exit(failures === 0 ? 0 : 1);
