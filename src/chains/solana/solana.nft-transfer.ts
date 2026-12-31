// src/chains/solana/solana.nft-transfer.ts
//
// Transfer of a programmable NFT. Its token account is permanently frozen, so a
// plain token transfer always fails: the Metaplex program moves it instead and
// applies the collection's own rules. Other NFTs go through solana.spl-transfer.

import {
  ComputeBudgetProgram,
  Keypair,
  PublicKey,
  SYSVAR_INSTRUCTIONS_PUBKEY,
  SystemProgram,
  Transaction,
  TransactionInstruction,
  TransactionMessage,
  VersionedTransaction,
} from "@solana/web3.js";
import {
  ACCOUNT_SIZE,
  ASSOCIATED_TOKEN_PROGRAM_ID,
  TOKEN_PROGRAM_ID,
  getAssociatedTokenAddressSync,
  unpackAccount,
} from "@solana/spl-token";
import { NftError } from "../../core/nft/nft.types";
import { isValidSolanaAddress } from "./solana.address";
import { signAndBroadcastSolanaTransaction, type OnSubmitted } from "./solana.broadcast";
import type { SolanaChainConfig } from "./solana.config";
import { SolanaError, normalizeSolanaError, solanaErrorFor } from "./solana.errors";
import { readMetaplexRecord } from "./solana.nfts";
import { withSolanaRead } from "./solana.rpc";
import { METAPLEX_METADATA_PROGRAM_ID, deriveMetadataPda } from "./solana.tokens";
import type { SolanaSendResult } from "./solana.types";

const AUTH_RULES_PROGRAM_ID = new PublicKey("auth9SigNpDKz4sJJ1DfCTuZrZNSAgh9sFD3rboVmgg");
const COMPUTE_UNITS = 400_000;
const PRIORITY_PRICE = 20_000; // micro-lamports per unit
const LAMPORTS_PER_SIGNATURE = 5_000n;
const TOKEN_RECORD_SIZE = 80;
const TRANSFER_V1 = [49, 0];

export type ProgrammableNftPlan = {
  instructions: TransactionInstruction[];
  networkFeeLamports: bigint;
  accountRentLamports: bigint;
};

function pda(...seeds: Uint8Array[]): PublicKey {
  const all = [new TextEncoder().encode("metadata"), METAPLEX_METADATA_PROGRAM_ID.toBytes(), ...seeds];
  return PublicKey.findProgramAddressSync(all, METAPLEX_METADATA_PROGRAM_ID)[0];
}

function tokenRecordPda(mint: PublicKey, token: PublicKey): PublicKey {
  return pda(mint.toBytes(), new TextEncoder().encode("token_record"), token.toBytes());
}

export function buildProgrammableTransfer(input: {
  owner: PublicKey;
  recipient: PublicKey;
  mint: PublicKey;
  ruleSet: PublicKey | null;
}): TransactionInstruction {
  const { owner, recipient, mint, ruleSet } = input;
  const source = getAssociatedTokenAddressSync(mint, owner, true);
  const destination = getAssociatedTokenAddressSync(mint, recipient, true);
  const read = (pubkey: PublicKey) => ({ pubkey, isSigner: false, isWritable: false });
  const write = (pubkey: PublicKey) => ({ pubkey, isSigner: false, isWritable: true });
  const data = new Uint8Array(11); // discriminator, amount (u64), no extra rule data
  data.set(TRANSFER_V1);
  data[2] = 1;
  return new TransactionInstruction({
    programId: METAPLEX_METADATA_PROGRAM_ID,
    keys: [
      write(source),
      read(owner),
      write(destination),
      read(recipient),
      read(mint),
      write(deriveMetadataPda(mint)),
      read(pda(mint.toBytes(), new TextEncoder().encode("edition"))),
      write(tokenRecordPda(mint, source)),
      write(tokenRecordPda(mint, destination)),
      { pubkey: owner, isSigner: true, isWritable: false },
      { pubkey: owner, isSigner: true, isWritable: true },
      read(SystemProgram.programId),
      read(SYSVAR_INSTRUCTIONS_PUBKEY),
      read(TOKEN_PROGRAM_ID),
      read(ASSOCIATED_TOKEN_PROGRAM_ID),
      // The program's own id means "not given".
      read(ruleSet ? AUTH_RULES_PROGRAM_ID : METAPLEX_METADATA_PROGRAM_ID),
      read(ruleSet ?? METAPLEX_METADATA_PROGRAM_ID),
    ],
    data: Buffer.from(data),
  });
}

// All reads and checks, with public data only. The node runs the exact transfer
// before anything is signed, so a rule that forbids it shows up here.
export async function prepareProgrammableNftTransfer(params: {
  config: SolanaChainConfig;
  ownerAddress: string;
  mintAddress: string;
  recipient: string;
}): Promise<ProgrammableNftPlan> {
  const { config, ownerAddress, mintAddress, recipient } = params;
  if (!isValidSolanaAddress(recipient)) throw solanaErrorFor("INVALID_SOLANA_ADDRESS");
  if (recipient === ownerAddress) throw solanaErrorFor("RECIPIENT_IS_SENDER");

  try {
    const owner = new PublicKey(ownerAddress);
    const mint = new PublicKey(mintAddress);
    const to = new PublicKey(recipient);
    // Only an ordinary wallet: a token account, a program or an address nobody
    // has a key for would swallow the NFT.
    if (!PublicKey.isOnCurve(to.toBytes())) throw solanaErrorFor("RECIPIENT_NOT_WALLET");

    const source = getAssociatedTokenAddressSync(mint, owner, true);
    const destination = getAssociatedTokenAddressSync(mint, to, true);
    const keys = [
      source, tokenRecordPda(mint, source), destination, tokenRecordPda(mint, destination), owner, to,
    ];
    const [record, accounts, tokenRent, recordRent, minimum] = await Promise.all([
      readMetaplexRecord(config, mintAddress),
      withSolanaRead(config, (c) => c.getMultipleAccountsInfo(keys)),
      withSolanaRead(config, (c) => c.getMinimumBalanceForRentExemption(ACCOUNT_SIZE)),
      withSolanaRead(config, (c) => c.getMinimumBalanceForRentExemption(TOKEN_RECORD_SIZE)),
      withSolanaRead(config, (c) => c.getMinimumBalanceForRentExemption(0)),
    ]);
    const [sourceInfo, recordInfo, destinationInfo, destinationRecordInfo, ownerInfo, toInfo] = accounts;

    if (toInfo && !toInfo.owner.equals(SystemProgram.programId)) {
      throw solanaErrorFor("RECIPIENT_NOT_WALLET");
    }
    if (!record || !sourceInfo || unpackAccount(source, sourceInfo).amount !== 1n) {
      throw new NftError("NFT_NOT_OWNED");
    }
    // Token record: key, bump, state. Anything but "unlocked" can't move.
    if (recordInfo && recordInfo.data[2] !== 0) throw new NftError("NFT_LOCKED");

    const networkFeeLamports =
      LAMPORTS_PER_SIGNATURE + BigInt((COMPUTE_UNITS * PRIORITY_PRICE) / 1_000_000);
    const accountRentLamports =
      BigInt(destinationInfo ? 0 : tokenRent) + BigInt(destinationRecordInfo ? 0 : recordRent);
    const spend = networkFeeLamports + accountRentLamports;
    const lamports = BigInt(ownerInfo?.lamports ?? 0);
    if (lamports < spend + BigInt(minimum)) {
      throw solanaErrorFor(
        accountRentLamports > 0n ? "INSUFFICIENT_SOL_FOR_ACCOUNT" : "INSUFFICIENT_SOL_FOR_FEE",
      );
    }

    const instructions = [
      ComputeBudgetProgram.setComputeUnitLimit({ units: COMPUTE_UNITS }),
      ComputeBudgetProgram.setComputeUnitPrice({ microLamports: PRIORITY_PRICE }),
      buildProgrammableTransfer({
        owner,
        recipient: to,
        mint,
        ruleSet: record.ruleSet ? new PublicKey(record.ruleSet) : null,
      }),
    ];

    const message = new TransactionMessage({
      payerKey: owner,
      recentBlockhash: PublicKey.default.toBase58(),
      instructions,
    }).compileToLegacyMessage();
    const simulation = await withSolanaRead(config, (c) =>
      c.simulateTransaction(new VersionedTransaction(message), {
        sigVerify: false,
        replaceRecentBlockhash: true,
      }),
    );
    if (simulation.value.err) throw new NftError("NFT_TRANSFER_BLOCKED");

    return { instructions, networkFeeLamports, accountRentLamports };
  } catch (error) {
    if (error instanceof SolanaError || error instanceof NftError) throw error;
    throw normalizeSolanaError(error, "BUILD_TX_FAILED");
  }
}

export async function sendProgrammableNft(params: {
  config: SolanaChainConfig;
  fromSecretKey: Uint8Array;
  mintAddress: string;
  recipient: string;
  onSubmitted?: OnSubmitted;
}): Promise<SolanaSendResult> {
  const { config, fromSecretKey, mintAddress, recipient, onSubmitted } = params;
  let signer: Keypair;
  try {
    signer = Keypair.fromSecretKey(fromSecretKey);
  } catch {
    throw solanaErrorFor("SIGNING_FAILED");
  }
  const plan = await prepareProgrammableNftTransfer({
    config,
    ownerAddress: signer.publicKey.toBase58(),
    mintAddress,
    recipient,
  });
  return signAndBroadcastSolanaTransaction({
    config,
    transaction: new Transaction().add(...plan.instructions),
    signer,
    onSubmitted,
  });
}
