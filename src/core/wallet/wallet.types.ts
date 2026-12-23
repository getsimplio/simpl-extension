// src/core/wallet/wallet.types.ts

import type {
  WalletAccount,
  WalletAccountId,
  WalletAccountsState,
} from "../accounts/account.types";
import type { EvmPrivateKey } from "../accounts/derivation";
import type { NativeBalance } from "../balances/balance.service";
import type { MnemonicWordCount } from "../mnemonic/mnemonic.service";
import type { WalletState } from "../storage/storage.types";
import type { WalletAssetBalance } from "../tokens/token-balance.service";
import type { EncryptedVault, VaultPayload } from "../vault/vault.types";

export type WalletRuntimeStatus = "not_initialized" | "locked" | "unlocked";

export type WalletRuntimeState =
  | {
      status: "not_initialized";
      unlockedAt: null;
    }
  | {
      status: "locked";
      unlockedAt: null;
    }
  | {
      status: "unlocked";
      unlockedAt: string;
    };

export type CreateNewWalletInput = {
  password: string;
  wordCount?: MnemonicWordCount;
};

export type CreateNewWalletResult = {
  mnemonic: string;
  encryptedVault: EncryptedVault;
  walletState: WalletState;
  selectedAccount: WalletAccount;
};

export type ImportWalletInput = {
  mnemonic: string;
  password: string;
};

export type ImportWalletResult = {
  encryptedVault: EncryptedVault;
  walletState: WalletState;
  selectedAccount: WalletAccount;
};

export type UnlockWalletInput = {
  password: string;
};

export type UnlockWalletResult = {
  walletState: WalletState;
  selectedAccount: WalletAccount | null;
  runtimeState: WalletRuntimeState;
};

export type AddAccountInput = {
  password?: string;
  label?: string;
};

export type AddAccountResult = {
  walletState: WalletState;
  addedAccount: WalletAccount;
  selectedAccount: WalletAccount;
};

export type SelectAccountInput = {
  accountId: WalletAccountId;
};

export type SelectAccountResult = {
  walletState: WalletState;
  selectedAccount: WalletAccount;
};

export type RevealSeedPhraseInput = {
  password: string;
};

export type RevealSeedPhraseResult = {
  mnemonic: string;
};

export type RevealPrivateKeyInput = {
  password: string;
  accountId?: WalletAccountId;
};

export type RevealPrivateKeyResult = {
  account: WalletAccount;
  privateKey: EvmPrivateKey;
};

// A single exportable private key for an account. "shared" means one secp256k1
// key backs both the EVM and TRON addresses (private-key imports). Values are
// returned only after password verification and must never be persisted.
export type ExportedKeyFamily = "evm" | "tron" | "shared";

export type ExportedPrivateKey = {
  family: ExportedKeyFamily;
  label: string;
  privateKey: string;
  note?: string;
};

export type ExportAccountKeysInput = {
  accountId?: WalletAccountId;
  password: string;
};

export type ExportAccountKeysResult = {
  account: WalletAccount;
  keys: ExportedPrivateKey[];
};

// A public address row for an account, shown on the Accounts screen
// independently of the selected network. Never carries private key material.
export type AccountAddressFamily =
  | "evm"
  | "tron"
  | "bitcoin"
  | "solana"
  | "ton";

export type AccountDisplayAddress = {
  family: AccountAddressFamily;
  label: string;
  address: string;
  explorerUrl?: string;
};

export type GetSelectedBalanceResult = NativeBalance;

export type GetSelectedPortfolioResult = {
  assets: WalletAssetBalance[];
  updatedAt: string;
};

export type SendSelectedAssetInput = {
  asset: WalletAssetBalance;
  toAddress: string;
  amount: string;
  password?: string;
  // Bitcoin only: the chosen fee rate (sat/vB) from the send form's preset. The
  // service falls back to a "normal" quote when omitted. Ignored by EVM/TRON.
  feeRateSatPerVb?: number;
  // TON only: text comment for the recipient. Exchanges use it to credit the
  // deposit to the right customer.
  comment?: string;
  // Solana and TON only: called with the transaction hash right before the
  // broadcast. The promise settles later, once the network has processed or
  // definitively dropped the transfer.
  onSubmitted?: (hash: string) => void;
};

// Real costs of a Solana token or TON jetton transfer, for the review screen.
// Amounts are display strings in the network's native asset.
export type SendPreview = {
  networkFee: string;
  // True when `networkFee` is a ceiling and the unspent part is refunded.
  networkFeeIsMaximum: boolean;
  nativeSymbol: string;
  // One-off deposit for opening the recipient's token account, if needed.
  accountDeposit: string | null;
  // Set when the token itself withholds a fee, so less arrives than is sent.
  recipientReceives: string | null;
};

// A token transfer addressed by chain and contract instead of by the currently
// selected network. Solana (SPL / Token-2022) and TON (trusted jettons).
export type SendTokenOnChainInput = {
  chainId: number;
  // Mint address on Solana, jetton master on TON.
  tokenAddress: string;
  recipient: string;
  // Integer base units, e.g. 1_000_000n for 1 USDT.
  amount: bigint;
  comment?: string;
  password?: string;
  onSubmitted?: (hash: string) => void;
};

export type SendTokenOnChainResult = {
  hash: string;
  explorerUrl: string | null;
};

export type SendSelectedAssetResult = {
  hash: string;
  chainId: number;
  assetSymbol: string;
  amount: string;
  toAddress: string;
  explorerUrl: string | null;
};

export type WalletOverview = {
  runtimeState: WalletRuntimeState;
  walletState: WalletState;
  selectedAccount: WalletAccount | null;
};

export type InternalUnlockedVault = {
  payload: VaultPayload;
  unlockedAt: string;
};

export type WalletBootstrapResult = {
  runtimeState: WalletRuntimeState;
  walletState: WalletState;
  encryptedVault: EncryptedVault | null;
  selectedAccount: WalletAccount | null;
};

export type WalletCreateInitialStateResult = {
  accountsState: WalletAccountsState;
  walletState: WalletState;
};