// src/popup/components/NftGallery.tsx
//
// The NFT tab on Home: everything the selected account holds on the selected
// network. Likely spam and hidden items stay folded below, without pictures.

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
      <span className="nft-tile__name">{media?.name ?? nft.name}</span>
      <span className="nft-tile__sub">
        {nft.quantity === "1" ? "" : `×${nft.quantity} `}
        {nft.collection ?? ""}
      </span>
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
      <summary>{title}</summary>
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
        const page = await loadNftPage({ chainId, owner, cursor: from });
        if (request !== requestRef.current) return;
        setItems((current) => {
          const known = new Set(current.map((item) => item.id));
          return [...current, ...page.items.filter((item) => !known.has(item.id))];
        });
        setCursor(page.cursor);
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
        <div className="home-empty">
          <strong>{t("nft.emptyTitle")}</strong>
          <span>
            {t(onAdd ? "nft.emptyAddBody" : "nft.emptyBody", {
              chain: getNetworkDisplayName(chainId),
            })}
          </span>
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

      {status === "ready" && (cursor !== null || onAdd) ? (
        <div className="nft-gallery__more">
          {cursor !== null ? (
            <button type="button" className="btn secondary full" onClick={() => void load(cursor)}>
              {t("nft.showMore")}
            </button>
          ) : (
            <button type="button" className="btn secondary full" onClick={() => onAdd?.()}>
              {t("nft.add")}
            </button>
          )}
        </div>
      ) : null}

      <FoldedList
        title={t("nft.spam", { count: String(spam.length) })}
        note={t("nft.spamNote")}
        items={spam}
        onOpen={onOpen}
      />
      <FoldedList
        title={t("nft.hidden", { count: String(hidden.length) })}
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
