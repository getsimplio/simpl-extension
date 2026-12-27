// src/core/transactions/activity.service.ts
//
// The account's activity as every screen shows it: the wallet's own records
// plus live transfers of the selected network.

import type { WalletAccount } from "../accounts/account.types";
import { walletService } from "../wallet/wallet.service";
import { mergeActivity } from "./activity-merge";
import {
  transactionHistoryService,
  type TransactionHistoryItem,
} from "./transaction-history.service";

export function listLocalActivity(
  account: WalletAccount,
): TransactionHistoryItem[] {
  const bitcoinAddresses =
    "bitcoinAddresses" in account && account.bitcoinAddresses
      ? Object.values(account.bitcoinAddresses).flatMap((pair) => [
          pair.receive,
          pair.change,
        ])
      : [];

  return transactionHistoryService.listByAddresses([
    account.address,
    "tronAddress" in account ? account.tronAddress : null,
    "solanaAddress" in account ? account.solanaAddress : null,
    "tonAddress" in account ? account.tonAddress : null,
    ...bitcoinAddresses,
  ]);
}

// The address of TON, TRON, Solana or Bitcoin is saved on the first look at that
// network, so the copy a screen holds may still miss it, and with it every own
// transfer there. Reads the saved account instead.
export async function withSavedAddresses(account: WalletAccount): Promise<WalletAccount> {
  const saved = await walletService.getSelectedAccount().catch(() => null);
  return saved?.id === account.id ? saved : account;
}

// Each source answers for the selected network only and [] elsewhere. A failed
// read leaves the wallet's own records in place.
export async function loadActivity(
  account: WalletAccount,
): Promise<TransactionHistoryItem[]> {
  const live = await Promise.all(
    [
      walletService.getSelectedBitcoinActivity(),
      walletService.getSelectedSolanaActivity(),
      walletService.getSelectedTonActivity(),
      walletService.getSelectedIncomingTransfers(),
    ].map((source) => source.catch(() => [])),
  );
  // After the reads above, which may have saved an address.
  return mergeActivity(
    listLocalActivity(await withSavedAddresses(account)),
    live.flat(),
  );
}
