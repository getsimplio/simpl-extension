// src/core/nft/evm-nft.ts
//
// ERC-721 and ERC-1155 on EVM networks. A public node can't answer "which NFTs
// does this address hold", so the user names the contract (and the token id when
// the contract can't list tokens) and everything else is read from the chain.

import { Contract, Interface, JsonRpcProvider, ZeroAddress, formatEther, getAddress, isAddress } from "ethers";
import { networkService } from "../networks/network.service";
import { cleanNftText, looksLikeSpamNft } from "./nft-safety";
import type { SavedNft } from "./nft-store";
import { NftError, nftId, type NftSendPreview, type NftStandard, type WalletNft } from "./nft.types";

const ABI = [
  "function supportsInterface(bytes4) view returns (bool)",
  "function name() view returns (string)",
  "function ownerOf(uint256) view returns (address)",
  "function tokenURI(uint256) view returns (string)",
  "function tokenOfOwnerByIndex(address,uint256) view returns (uint256)",
  "function uri(uint256) view returns (string)",
];
const COUNT_721 = ["function balanceOf(address) view returns (uint256)"];
const COUNT_1155 = ["function balanceOf(address,uint256) view returns (uint256)"];
const TRANSFER = new Interface([
  "function safeTransferFrom(address from, address to, uint256 tokenId)",
  "function safeTransferFrom(address from, address to, uint256 id, uint256 amount, bytes data)",
]);

const ID_721 = "0x80ac58cd";
const ID_1155 = "0xd9b67a26";
const ID_ENUMERABLE = "0x780e9d63";
// Most items shown from one self-listing contract.
const MAX_LISTED = 50;

export type NftReference = { contract: string; tokenId: string | null };

// Accepts a bare contract address or a link from an explorer or marketplace.
export function parseNftReference(input: string): NftReference | null {
  const text = input.trim();
  const match = text.match(/0x[0-9a-f]{40}(?![0-9a-f])/iu);
  if (!match || match.index === undefined || !isAddress(match[0])) return null;
  const rest = text.slice(match.index + match[0].length);
  const tokenId = rest.match(/^\/(\d{1,78})(?![\w.])/u) ?? rest.match(/[?&]a=(\d{1,78})(?!\w)/u);
  return { contract: getAddress(match[0]), tokenId: tokenId ? BigInt(tokenId[1]).toString() : null };
}

function connect(chainId: number): JsonRpcProvider {
  const chain = networkService.getRequiredChainById(chainId);
  return new JsonRpcProvider(chain.rpcUrl, chain.chainId, { staticNetwork: true });
}

// A contract's "no" (revert, or no such function) as opposed to a dead node.
function isContractAnswer(error: unknown): boolean {
  const code = (error as { code?: unknown } | null)?.code;
  return code === "CALL_EXCEPTION" || code === "BAD_DATA";
}

async function orElse<T>(call: Promise<T>, fallback: T): Promise<T> {
  try {
    return await call;
  } catch (error) {
    if (isContractAnswer(error)) return fallback;
    throw new NftError("NFT_NETWORK");
  }
}

function resolveUri(uri: string, tokenId: string): string {
  // ERC-1155: "{id}" stands for the id as 64 lower-case hex digits.
  return uri.replaceAll("{id}", BigInt(tokenId).toString(16).padStart(64, "0"));
}

async function readItem(
  provider: JsonRpcProvider,
  input: { chainId: number; owner: string; contract: string; tokenId: string; standard: NftStandard },
): Promise<WalletNft | null> {
  const { chainId, owner, contract, tokenId, standard } = input;
  const nft = new Contract(contract, ABI, provider);
  let quantity = 1n;
  if (standard === "erc1155") {
    const counter = new Contract(contract, COUNT_1155, provider);
    quantity = await orElse(counter.balanceOf(owner, tokenId) as Promise<bigint>, 0n);
  } else {
    const holder = await orElse(nft.ownerOf(tokenId) as Promise<string>, ZeroAddress);
    if (holder.toLowerCase() !== owner.toLowerCase()) quantity = 0n;
  }
  if (quantity === 0n) return null;

  const [rawName, rawUri] = await Promise.all([
    orElse(nft.name() as Promise<string>, ""),
    orElse((standard === "erc1155" ? nft.uri(tokenId) : nft.tokenURI(tokenId)) as Promise<string>, ""),
  ]);
  const collection = cleanNftText(rawName, 60);
  const shortId = tokenId.length > 12 ? `${tokenId.slice(0, 6)}…${tokenId.slice(-4)}` : tokenId;
  return {
    id: nftId(chainId, contract, tokenId),
    chainId,
    standard,
    owner,
    contract,
    tokenId,
    name: collection ? `${collection} #${shortId}` : `#${shortId}`,
    collection,
    quantity: quantity.toString(),
    suspicious: looksLikeSpamNft(collection),
    metadataUri: rawUri ? resolveUri(rawUri, tokenId) : null,
    media: null,
  };
}

// The owner's items behind one saved entry. Empty when they no longer hold any.
export async function readSavedNft(saved: SavedNft, owner: string): Promise<WalletNft[]> {
  const { chainId, contract, tokenId } = saved;
  const provider = connect(chainId);
  try {
    const nft = new Contract(contract, ABI, provider);
    const supports = (id: string) => orElse(nft.supportsInterface(id) as Promise<boolean>, false);
    const [is721, is1155] = await Promise.all([supports(ID_721), supports(ID_1155)]);
    if (!is721 && !is1155) throw new NftError("NFT_NOT_FOUND");
    const standard = is721 ? "erc721" : "erc1155";

    let ids = tokenId === null ? [] : [tokenId];
    if (tokenId === null && is721 && (await supports(ID_ENUMERABLE))) {
      const counter = new Contract(contract, COUNT_721, provider);
      const held = await orElse(counter.balanceOf(owner) as Promise<bigint>, 0n);
      const indexes = Array.from({ length: Math.min(Number(held), MAX_LISTED) }, (_, index) => index);
      const listed = await Promise.all(
        indexes.map((index) => orElse(nft.tokenOfOwnerByIndex(owner, index) as Promise<bigint | null>, null)),
      );
      ids = listed.flatMap((id) => (id === null ? [] : [id.toString()]));
    }

    const items = await Promise.all(
      ids.map((id) => readItem(provider, { chainId, owner, contract, tokenId: id, standard })),
    );
    return items.flatMap((item) => item ?? []);
  } finally {
    provider.destroy();
  }
}

// Whether a contract can be added without a token id.
export async function canListOwnTokens(chainId: number, contract: string): Promise<boolean> {
  const provider = connect(chainId);
  try {
    const nft = new Contract(contract, ABI, provider);
    return await orElse(nft.supportsInterface(ID_ENUMERABLE) as Promise<boolean>, false);
  } finally {
    provider.destroy();
  }
}

export function buildEvmNftTransfer(
  nft: WalletNft,
  recipient: string,
  quantity: bigint,
): { to: string; data: string } {
  if (!isAddress(recipient)) throw new NftError("NFT_BAD_RECIPIENT");
  const to = getAddress(recipient);
  if ([ZeroAddress, nft.contract, nft.owner].some((a) => a.toLowerCase() === to.toLowerCase())) {
    throw new NftError("NFT_BAD_RECIPIENT");
  }
  if (quantity < 1n || quantity > BigInt(nft.quantity)) throw new NftError("NFT_BAD_QUANTITY");
  // The "safe" form reverts when the recipient is a contract that can't hold NFTs.
  const data =
    nft.standard === "erc1155"
      ? TRANSFER.encodeFunctionData("safeTransferFrom(address,address,uint256,uint256,bytes)", [
          nft.owner, to, nft.tokenId, quantity, "0x",
        ])
      : TRANSFER.encodeFunctionData("safeTransferFrom(address,address,uint256)", [
          nft.owner, to, nft.tokenId,
        ]);
  return { to: nft.contract, data };
}

// Reads the chain again and lets the node run the transfer, without signing.
export async function previewEvmNftTransfer(
  nft: WalletNft,
  recipient: string,
  quantity: bigint,
): Promise<NftSendPreview> {
  const transaction = buildEvmNftTransfer(nft, recipient, quantity);
  const chain = networkService.getRequiredChainById(nft.chainId);
  const provider = connect(nft.chainId);
  try {
    const current = await readItem(provider, {
      chainId: nft.chainId,
      owner: nft.owner,
      contract: nft.contract,
      tokenId: nft.tokenId ?? "",
      standard: nft.standard,
    });
    if (!current || BigInt(current.quantity) < quantity) throw new NftError("NFT_NOT_OWNED");

    const [gas, fees, balance] = await Promise.all([
      provider.estimateGas({ from: nft.owner, ...transaction }),
      provider.getFeeData(),
      provider.getBalance(nft.owner),
    ]);
    const fee = gas * (fees.maxFeePerGas ?? fees.gasPrice ?? 0n);
    if (balance < fee) throw new NftError("NFT_NO_GAS");
    return {
      networkFee: Number(formatEther(fee)).toFixed(8).replace(/\.?0+$/u, ""),
      networkFeeIsMaximum: fees.maxFeePerGas !== null,
      nativeSymbol: chain.nativeCurrency.symbol,
      accountDeposit: null,
    };
  } catch (error) {
    if (error instanceof NftError) throw error;
    const code = (error as { code?: unknown } | null)?.code;
    if (code === "INSUFFICIENT_FUNDS") throw new NftError("NFT_NO_GAS");
    throw new NftError(isContractAnswer(error) ? "NFT_TRANSFER_BLOCKED" : "NFT_NETWORK");
  } finally {
    provider.destroy();
  }
}
