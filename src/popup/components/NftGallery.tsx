// src/popup/components/NftGallery.tsx
//
// The NFT tab on Home: everything the selected account holds on the selected
// network. Likely spam and hidden items stay folded below, without pictures.

import { ChevronRight, Plus } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { getNetworkDisplayName, isSolanaChainId } from "../../core/networks/chain-registry";
import { loadNftPage } from "../../core/nft/nft.service";
import { nftStore } from "../../core/nft/nft-store";
import type { WalletNft } from "../../core/nft/nft.types";
import { walletService } from "../../core/wallet/wallet.service";
import { useTranslation } from "../../i18n";
import { useNftMedia } from "../hooks/useNftMedia";
import { NftImage } from "./NftImage";
import "./nft.css";

const ENOUGH = 9;
const PAGES_AT_ONCE = 4;

type NftGalleryProps = {
  accountId: string;
  chainId: number;
  // The user names the contract on networks where the wallet can't look it up.
  onAdd: (() => void) | null;
  onOpen: (nft: WalletNft) => void;
};

function NftTile({ nft, onOpen }: { nft: WalletNft; onOpen: () => void }) {
  const { media, loading } = useNftMedia(nft);
  return (
    <button type="button" className="nft-tile" aria-busy={loading} onClick={onOpen}>
      <NftImage urls={media?.imageUrls ?? []} alt="" />
      {nft.quantity === "1" ? null : <span className="nft-tile__count">×{nft.quantity}</span>}
      <span className="nft-tile__name">{media?.name ?? nft.name}</span>
      <span className="nft-tile__sub">{nft.collection ?? ""}</span>
    </button>
  );
}

function FoldedList({
  title,
  note,
  items,
  onOpen,
}: {
  title: string;
  note?: string;
  items: WalletNft[];
  onOpen: (nft: WalletNft) => void;
}) {
  if (items.length === 0) return null;
  return (
    <details className="nft-folded">
      <summary>
        {title}
        <span>{items.length}</span>
        <ChevronRight size={14} aria-hidden="true" />
      </summary>
      {note ? <p>{note}</p> : null}
      {items.map((nft) => (
        <button key={nft.id} type="button" onClick={() => onOpen(nft)}>
          {nft.name}
        </button>
      ))}
    </details>
  );
}

export function NftGallery({ accountId, chainId, onAdd, onOpen }: NftGalleryProps) {
  const { t } = useTranslation();
  const [items, setItems] = useState<WalletNft[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [status, setStatus] = useState<"loading" | "ready" | "error">("loading");
  // Answers for a previous account or network are dropped.
  const requestRef = useRef(0);

  const load = useCallback(
    async (from: string | null) => {
      const request = ++requestRef.current;
      setStatus("loading");
      if (from === null) setItems([]);
      try {
        const owner = await walletService.getSelectedReceiveAddress();
        const found: WalletNft[] = [];
        let next = from;
        // A page may hold little but spam, so a few are read at once.
        for (let read = 0; read < PAGES_AT_ONCE; read += 1) {
          const page = await loadNftPage({ chainId, owner, cursor: next });
          if (request !== requestRef.current) return;
          found.push(...page.items);
          next = page.cursor;
          if (next === null || found.filter((item) => !item.suspicious).length >= ENOUGH) break;
        }
        setItems((current) => {
          const known = new Set(current.map((item) => item.id));
          return [...current, ...found.filter((item) => !known.has(item.id))];
        });
        setCursor(next);
        setStatus("ready");
      } catch {
        if (request !== requestRef.current) return;
        setCursor(from);
        setStatus("error");
      }
    },
    [chainId],
  );

  useEffect(() => {
    void load(null);
    return () => {
      requestRef.current += 1;
    };
  }, [load, accountId]);

  const hiddenIds = nftStore.hidden();
  const hidden = items.filter((item) => hiddenIds.has(item.id));
  const shown = items.filter((item) => !hiddenIds.has(item.id));
  const clean = shown.filter((item) => !item.suspicious);
  const spam = shown.filter((item) => item.suspicious);

  return (
    <div className="nft-gallery">
      {clean.length > 0 ? (
        <div className="nft-grid">
          {clean.map((nft) => (
            <NftTile key={nft.id} nft={nft} onOpen={() => onOpen(nft)} />
          ))}
        </div>
      ) : null}

      {status === "ready" && clean.length === 0 && cursor === null ? (
        <div className="nft-empty">
          <strong>{t("nft.emptyTitle")}</strong>
          <span>
            {t(onAdd ? "nft.emptyAddBody" : "nft.emptyBody", {
              chain: getNetworkDisplayName(chainId),
            })}
          </span>
          {onAdd ? (
            <button type="button" className="btn primary" onClick={onAdd}>
              <Plus size={14} aria-hidden="true" />
              {t("nft.add")}
            </button>
          ) : null}
        </div>
      ) : null}

      {status === "loading" ? (
        <div className="home-empty" role="status">{t("common.loading")}</div>
      ) : null}

      {status === "error" ? (
        <div className="home-error" role="alert">
          <span>{t("nft.loadFailed")}</span>
          <button type="button" onClick={() => void load(cursor)}>{t("common.retry")}</button>
        </div>
      ) : null}

      {status === "ready" && cursor !== null ? (
        <div className="nft-gallery__more">
          <button type="button" className="btn secondary full" onClick={() => void load(cursor)}>
            {t("nft.showMore")}
          </button>
        </div>
      ) : null}

      <FoldedList
        title={t("nft.spam")}
        note={t("nft.spamNote")}
        items={spam}
        onOpen={onOpen}
      />
      <FoldedList
        title={t("nft.hidden")}
        items={hidden}
        onOpen={onOpen}
      />

      {isSolanaChainId(chainId) && status === "ready" ? (
        <p className="nft-gallery__note">{t("nft.solanaNote")}</p>
      ) : null}
    </div>
  );
}

export default NftGallery;
