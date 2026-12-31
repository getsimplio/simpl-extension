// scripts/check-nft.ts
//
// Checks for NFTs: what is recognised, what is set aside as spam, and what the
// wallet would sign to move one. No network. Run with: npm run check:nft

import { Address } from "@ton/core";
import { PublicKey } from "@solana/web3.js";
import { Interface } from "ethers";
import type { NftStandard, WalletNft } from "../src/core/nft/nft.types";

const values = new Map<string, string>();
globalThis.localStorage = {
  getItem: (key: string) => values.get(key) ?? null,
  setItem: (key: string, value: string) => void values.set(key, value),
} as Storage;

const { buildEvmNftTransfer, parseNftReference } = await import("../src/core/nft/evm-nft");
const { cleanNftText, looksLikeSpamNft } = await import("../src/core/nft/nft-safety");
const { loadNftMedia, parseJsonDataUri, parseNftMetadata } = await import("../src/core/nft/nft-media");
const { nftStore } = await import("../src/core/nft/nft-store");
const { isNftHolding, parseMetaplexRecord, toSolanaNft } = await import(
  "../src/chains/solana/solana.nfts"
);
const { buildProgrammableTransfer } = await import("../src/chains/solana/solana.nft-transfer");
const { METAPLEX_METADATA_PROGRAM_ID } = await import("../src/chains/solana/solana.tokens");
const { buildNftTransferBody, toTonNft } = await import("../src/chains/ton/ton.nfts");

let failures = 0;
function ok(label: string, condition: boolean): void {
  console.log(`${condition ? "PASS" : "FAIL"}: ${label}`);
  if (!condition) failures += 1;
}
function code(run: () => unknown): string {
  try {
    run();
    return "none";
  } catch (error) {
    return String((error as { code?: unknown }).code);
  }
}

const OWNER = "0x1111111111111111111111111111111111111111";
const OTHER = "0x2222222222222222222222222222222222222222";
const CONTRACT = "0xBC4CA0EdA7647A8aB7C2061c2E118A18a936f13D";

// ── Links ───────────────────────────────────────────────────────────────────
const id = (text: string) => parseNftReference(text)?.tokenId;
ok("OpenSea link", id(`https://opensea.io/item/ethereum/${CONTRACT}/12`) === "12");
ok("Etherscan NFT link", id(`https://etherscan.io/nft/${CONTRACT}/007`) === "7");
ok("Etherscan token link", id(`https://etherscan.io/token/${CONTRACT}?a=12`) === "12");
ok("bare contract has no token id", id(CONTRACT.toLowerCase()) === null);
ok("contract comes back checksummed", parseNftReference(CONTRACT.toLowerCase())?.contract === CONTRACT);
ok("a transaction hash is not a contract", parseNftReference(`0x${"ab".repeat(32)}`) === null);
ok("a wrong checksum is refused", parseNftReference(CONTRACT.replace("BC", "bC")) === null);

// ── Spam and text ───────────────────────────────────────────────────────────
for (const name of ["Claim 5000 USDC", "$1000 gift", "visit usdt-gift.com", "ClaimU\u200BSDC . com", "ＡＩＲＤＲＯＰ now"]) {
  ok(`set aside: ${name}`, looksLikeSpamNft(name));
}
for (const name of ["Bored Ape #1", "Mr. Fox", "Orbit 17", "Билет на форум"]) {
  ok(`kept: ${name}`, !looksLikeSpamNft(name));
}
ok("direction and invisible characters are dropped", cleanNftText("a\u202Eb\u200Bc", 9) === "abc");
ok("long names are cut", cleanNftText("x".repeat(99), 10)?.length === 11);

// ── Metadata ────────────────────────────────────────────────────────────────
const json = { name: "One", image: "ipfs://cid/1.png", attributes: [{ trait_type: "Sea", value: 6 }, 3] };
ok("base64 data URI", JSON.stringify(parseJsonDataUri(`data:application/json;base64,${btoa(JSON.stringify(json))}`)) === JSON.stringify(json));
ok("plain data URI with a stray %", (parseJsonDataUri('data:application/json;utf8,{"name":"50%"}') as { name: string })?.name === "50%");
ok("broken data URI", parseJsonDataUri("data:application/json;base64,%%%") === null);
const media = parseNftMetadata(json, "https://example.org/");
ok("ipfs picture becomes https", Boolean(media?.imageUrls.length && media.imageUrls.every((url) => url.startsWith("https://"))));
ok("bad attributes are skipped", media?.attributes.length === 1 && media.attributes[0].value === "6");
ok("script links are not pictures", parseNftMetadata({ image: "javascript:alert(1)" }, "")?.imageUrls.length === 0);
ok("html is not a picture", parseNftMetadata({ image: "data:text/html,<b>" }, "")?.imageUrls.length === 0);

// ── EVM transfer ────────────────────────────────────────────────────────────
const nft = (standard: NftStandard, quantity = "1"): WalletNft => ({
  id: "x", chainId: 1, standard, owner: OWNER, contract: CONTRACT, tokenId: "12", name: "x",
  collection: null, quantity, suspicious: false, metadataUri: null, media: null,
});
const abi = new Interface([
  "function safeTransferFrom(address,address,uint256)",
  "function safeTransferFrom(address,address,uint256,uint256,bytes)",
]);
const args = (tx: { data: string }) => abi.parseTransaction(tx)?.args.join(",");
const one = buildEvmNftTransfer(nft("erc721"), OTHER, 1n);
ok("ERC-721 goes to the contract", one.to === CONTRACT);
ok("ERC-721 arguments", args(one) === `${OWNER},${OTHER},12`);
ok("ERC-1155 arguments", args(buildEvmNftTransfer(nft("erc1155", "3"), OTHER, 2n)) === `${OWNER},${OTHER},12,2,0x`);
for (const [label, to] of [["zero address", `0x${"0".repeat(40)}`], ["own address", OWNER], ["NFT contract", CONTRACT], ["junk", "abc"]]) {
  ok(`refused recipient: ${label}`, code(() => buildEvmNftTransfer(nft("erc721"), to, 1n)) === "NFT_BAD_RECIPIENT");
}
ok("more than held is refused", code(() => buildEvmNftTransfer(nft("erc1155", "3"), OTHER, 4n)) === "NFT_BAD_QUANTITY");
ok("zero is refused", code(() => buildEvmNftTransfer(nft("erc1155", "3"), OTHER, 0n)) === "NFT_BAD_QUANTITY");

// ── Solana ──────────────────────────────────────────────────────────────────
ok("one indivisible unit is an NFT", isNftHolding({ decimals: 0, amount: "1" }));
ok("tokens are not NFTs", !isNftHolding({ decimals: 6, amount: "1" }) && !isNftHolding({ decimals: 0, amount: "2" }));

const collection = new PublicKey(new Uint8Array(32).fill(7));
const ruleSet = new PublicKey(new Uint8Array(32).fill(8));
const u32 = (value: number) => [value & 255, (value >> 8) & 255, 0, 0];
const text = (value: string, size: number) => [...u32(size), ...new TextEncoder().encode(value.padEnd(size, "\0"))];
const head = [4, ...new Array(64).fill(1), ...text("Fox #1", 32), ...text("FOX", 10), ...text("https://a.b/1.json", 200)];
const record = parseMetaplexRecord(new Uint8Array([
  ...head, 0, 0, // seller fee
  1, ...u32(1), ...new Array(34).fill(2), // one creator
  1, 1, 1, 255, // sold, mutable, edition nonce
  1, 4, // programmable
  1, 1, ...collection.toBytes(), // verified collection
  0, 0, // uses, collection details
  1, 0, 1, ...ruleSet.toBytes(),
]));
ok("Metaplex name and link", record?.name === "Fox #1" && record.uri === "https://a.b/1.json");
ok("Metaplex collection and rules", record?.verifiedCollection === collection.toBase58() && record.ruleSet === ruleSet.toBase58());
const short = parseMetaplexRecord(new Uint8Array(head));
ok("an old, shorter record still reads", short?.name === "Fox #1" && short.tokenStandard === null);
ok("junk is not a record", parseMetaplexRecord(new Uint8Array(70)) === null);

const MINT = new PublicKey(new Uint8Array(32).fill(9));
const owner = new PublicKey("86xCnPeV69n6t3DnyGvkKobf9FdN2H9oiVDdaMpo2MMY");
const about = { chainId: 101, owner: owner.toBase58(), mint: MINT.toBase58(), collection: null };
ok("programmable kind", toSolanaNft(about, record).standard === "solanaProgrammable");
ok("no record is set aside", toSolanaNft(about, null).suspicious);
const move = buildProgrammableTransfer({ owner, recipient: collection, mint: MINT, ruleSet });
ok("programmable transfer goes to Metaplex", move.programId.equals(METAPLEX_METADATA_PROGRAM_ID));
ok("only the owner signs it", move.keys.filter((key) => key.isSigner).every((key) => key.pubkey.equals(owner)));

// ── TON ─────────────────────────────────────────────────────────────────────
const from = Address.parse(`0:${"1".repeat(64)}`);
const to = Address.parse(`0:${"2".repeat(64)}`);
const body = buildNftTransferBody({ recipient: to, sender: from }).beginParse();
ok("TON transfer code", body.loadUint(32) === 0x5fcc3d14 && body.loadUint(64) === 0);
ok("TON new owner, then change to the sender", body.loadAddress().equals(to) && body.loadAddress().equals(from));
ok("TON payloads", !body.loadBit() && body.loadCoins() === 1n && !body.loadBit() && body.remainingBits === 0);
const item = { address: to.toRawString(), collectionAddress: null, collectionName: null, name: "Claim at x.com", description: null, imageUrls: [], attributes: [], trusted: false };
ok("TON lure is set aside", toTonNft(607, "me", item)?.suspicious === true);
ok("TON reviewed item is kept", toTonNft(607, "me", { ...item, trusted: true })?.suspicious === false);
ok("TON bad address is dropped", toTonNft(607, "me", { ...item, address: "junk" }) === null);

// ── Saved on this device ────────────────────────────────────────────────────
const saved = { chainId: 1, owner: CONTRACT, contract: CONTRACT, tokenId: "12" };
nftStore.save(saved);
nftStore.save({ ...saved, contract: CONTRACT.toLowerCase() });
ok("saved once, found in any letter case", nftStore.listSaved(1, CONTRACT.toLowerCase()).length === 1);
ok("saved per account and network", nftStore.listSaved(1, OTHER).length === 0 && nftStore.listSaved(56, CONTRACT).length === 0);
nftStore.setHidden("a", true);
ok("hidden", nftStore.hidden().has("a"));
nftStore.setHidden("a", false);
ok("shown again", !nftStore.hidden().has("a"));
values.set("simple:savedNfts:v1", "{broken");
ok("broken storage reads as empty", nftStore.listSaved(1, CONTRACT).length === 0);
ok("no metadata link, no request", (await loadNftMedia(nft("erc721"))) === null);

console.log(failures ? `\nNFT CHECK FAILED (${failures})` : "\nNFT CHECK PASSED");
process.exit(failures ? 1 : 0);
