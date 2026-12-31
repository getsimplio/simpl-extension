// src/popup/routes/AddNftPage.tsx
//
// Adds an NFT on an EVM network from a link or a contract address. It is saved
// only after the chain confirms that this account holds it.

import { useState } from "react";
import { ChevronLeft } from "lucide-react";
import type { WalletAccount } from "../../core/accounts/account.types";
import { getNetworkDisplayName } from "../../core/networks/chain-registry";
import { canListOwnTokens, parseNftReference, readSavedNft } from "../../core/nft/evm-nft";
import { nftStore, type SavedNft } from "../../core/nft/nft-store";
import { NftError, type WalletNft } from "../../core/nft/nft.types";
import { useTranslation } from "../../i18n";
import { Alert } from "../../ui/primitives";
import { NftImage } from "../components/NftImage";
import { useNftMedia } from "../hooks/useNftMedia";
import { getSendErrorMessage } from "../send-errors";
import "../components/nft.css";

function FoundNft({ nft }: { nft: WalletNft }) {
  const { media } = useNftMedia(nft, !nft.suspicious);
  return (
    <div className="nft-tile">
      <NftImage urls={media?.imageUrls ?? []} alt="" />
      <span className="nft-tile__name">{media?.name ?? nft.name}</span>
    </div>
  );
}

export function AddNftPage({
  account,
  chainId,
  onBack,
  onAdded,
}: {
  account: WalletAccount;
  chainId: number;
  onBack: () => void;
  onAdded: () => void;
}) {
  const { t } = useTranslation();
  const [link, setLink] = useState("");
  const [typedId, setTypedId] = useState("");
  const [busy, setBusy] = useState(false);
  const [needsId, setNeedsId] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [found, setFound] = useState<{ entry: SavedNft; items: WalletNft[] } | null>(null);

  const reference = parseNftReference(link);
  const idValid = /^\d{0,78}$/u.test(typedId.trim());
  const tokenId = typedId.trim() ? BigInt(idValid ? typedId.trim() : 0).toString() : null;

  function reset() {
    setFound(null);
    setError(null);
    setNeedsId(false);
  }

  async function find() {
    if (!reference || !idValid || busy) return;
    const entry: SavedNft = {
      chainId,
      owner: account.address,
      contract: reference.contract,
      tokenId: tokenId ?? reference.tokenId,
    };
    reset();
    setBusy(true);
    try {
      const items = await readSavedNft(entry, account.address);
      if (items.length > 0) setFound({ entry, items });
      else if (entry.tokenId === null && !(await canListOwnTokens(chainId, entry.contract))) {
        setNeedsId(true);
      } else throw new NftError("NFT_NOT_OWNED");
    } catch (reason) {
      setError(reason);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="ext-popup" data-screen-label="Add NFT">
      <div className="bar-top">
        <button className="icbtn" type="button" onClick={onBack} aria-label={t("common.back")}>
          <ChevronLeft size={20} aria-hidden="true" />
        </button>
        <span className="nft-title">{t("nft.add")}</span>
      </div>

      <div className="screen-body">
        <form
          className="nft-page"
          onSubmit={(event) => {
            event.preventDefault();
            void find();
          }}
        >
          <p>{t("nft.addIntro", { chain: getNetworkDisplayName(chainId) })}</p>
          <label>
            {t("nft.addLink")}
            <input
              className="input lg"
              value={link}
              disabled={busy}
              autoComplete="off"
              spellCheck={false}
              onChange={(event) => {
                setLink(event.target.value);
                reset();
              }}
            />
            {link.trim().length >= 4 && !reference ? (
              <span className="send-field-error">{t("send.invalidAddress")}</span>
            ) : null}
          </label>
          <label>
            {t("nft.tokenId")}
            <input
              className="input lg"
              value={typedId}
              disabled={busy}
              inputMode="numeric"
              autoComplete="off"
              placeholder={reference?.tokenId ?? t("common.optional")}
              aria-invalid={!idValid}
              onChange={(event) => {
                setTypedId(event.target.value);
                reset();
              }}
            />
          </label>
          {needsId ? <Alert tone="info">{t("nft.addNeedId")}</Alert> : null}
          {error ? <Alert tone="danger">{getSendErrorMessage(error, t)}</Alert> : null}

          {found ? (
            <>
              <div className="nft-page__found">
                {found.items.slice(0, 6).map((nft) => <FoundNft key={nft.id} nft={nft} />)}
              </div>
              {found.items.some((nft) => nft.suspicious) ? (
                <Alert tone="warning">{t("nft.spamNote")}</Alert>
              ) : null}
              <button
                type="button"
                className="btn primary lg full"
                onClick={() => {
                  nftStore.save(found.entry);
                  onAdded();
                }}
              >
                {t("nft.add")}{found.items.length > 1 ? ` (${found.items.length})` : ""}
              </button>
            </>
          ) : (
            <button
              type="submit"
              className="btn primary lg full"
              disabled={!reference || !idValid || busy}
              aria-busy={busy}
            >
              {t(busy ? "common.checking" : "nft.addFind")}
            </button>
          )}
        </form>
      </div>
    </div>
  );
}
