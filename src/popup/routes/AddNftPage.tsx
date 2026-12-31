// src/popup/routes/AddNftPage.tsx
//
// Adds an NFT on an EVM network from a link or a contract address. It is saved
// only after the chain confirms that this account holds it.

import { useState } from "react";
import { Check } from "lucide-react";
import type { WalletAccount } from "../../core/accounts/account.types";
import { getNetworkDisplayName } from "../../core/networks/chain-registry";
import { canListOwnTokens, parseNftReference, readSavedNft } from "../../core/nft/evm-nft";
import { nftStore, type SavedNft } from "../../core/nft/nft-store";
import { NftError, type WalletNft } from "../../core/nft/nft.types";
import { useTranslation } from "../../i18n";
import {
  NftHeader,
  NftIdentity,
  NftNote,
  NftRows,
  PasteButton,
  shortAddress,
} from "../components/NftParts";
import { useNftMedia } from "../hooks/useNftMedia";
import { getSendErrorMessage } from "../send-errors";

function FoundNft({ nft }: { nft: WalletNft }) {
  const { media } = useNftMedia(nft, !nft.suspicious);
  return <NftIdentity nft={nft} media={media} />;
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
  const tokenId = idValid && typedId.trim() ? BigInt(typedId.trim()).toString() : null;
  // The id is asked for only when the link doesn't settle it.
  const showId = reference !== null && !found && (!reference.tokenId || error !== null);

  function reset() {
    setFound(null);
    setError(null);
    setNeedsId(false);
  }

  function changeLink(value: string) {
    setLink(value);
    setTypedId(parseNftReference(value)?.tokenId ?? "");
    reset();
  }

  async function find() {
    if (!reference || !idValid || busy) return;
    const entry: SavedNft = {
      chainId,
      owner: account.address,
      contract: reference.contract,
      tokenId,
    };
    reset();
    setBusy(true);
    try {
      const items = await readSavedNft(entry, account.address);
      if (items.length > 0) setFound({ entry, items });
      else if (tokenId === null && !(await canListOwnTokens(chainId, entry.contract))) {
        setNeedsId(true);
      } else throw new NftError("NFT_NOT_OWNED");
    } catch (reason) {
      setError(reason);
    } finally {
      setBusy(false);
    }
  }

  return (
    <form
      className="ext-popup nft-page"
      data-screen-label="Add NFT"
      onSubmit={(event) => {
        event.preventDefault();
        if (found) {
          nftStore.save(found.entry);
          onAdded();
        } else void find();
      }}
    >
      <NftHeader
        title={t("nft.add")}
        onBack={onBack}
        aside={<span className="nft-network">{getNetworkDisplayName(chainId)}</span>}
      />
      <div className="screen-body">
        <div className="nft-block nft-block--plain nft-fields">
          <p>{t("nft.addIntro")}</p>
          <label>
            <span className="nft-label">{t("nft.addLink")}</span>
            <span className="nft-input">
              <input
                className="input lg"
                value={link}
                disabled={busy}
                autoComplete="off"
                spellCheck={false}
                placeholder="https://…"
                onChange={(event) => changeLink(event.target.value)}
              />
              <PasteButton onPaste={changeLink} />
            </span>
            {link.trim().length >= 4 && !reference ? (
              <span className="nft-field-error">{t("nft.addNoAddress")}</span>
            ) : null}
          </label>
          {showId ? (
            <label>
              <span className="nft-label">{t("nft.tokenId")}</span>
              <input
                className="input lg"
                value={typedId}
                disabled={busy}
                inputMode="numeric"
                autoComplete="off"
                placeholder={needsId ? undefined : t("common.optional")}
                aria-invalid={!idValid}
                onChange={(event) => {
                  setTypedId(event.target.value);
                  reset();
                }}
              />
            </label>
          ) : null}
          {needsId ? <NftNote>{t("nft.addNeedId")}</NftNote> : null}
          {error ? <NftNote danger>{getSendErrorMessage(error, t)}</NftNote> : null}
          {found ? (
            <section className="nft-found">
              <h2>
                <Check size={14} aria-hidden="true" />
                {t("nft.addFound")}
              </h2>
              {found.items.slice(0, 3).map((nft) => <FoundNft key={nft.id} nft={nft} />)}
              <NftRows
                rows={[
                  [t("nft.contract"), shortAddress(found.entry.contract)],
                  tokenId ? [t("nft.tokenId"), tokenId] : null,
                  found.items.length > 1 ? [t("nft.quantity"), String(found.items.length)] : null,
                ]}
              />
            </section>
          ) : null}
          {found?.items.some((nft) => nft.suspicious) ? (
            <NftNote>{t("nft.spamNote")}</NftNote>
          ) : null}
        </div>
      </div>
      <div className="nft-footer">
        <button
          type="submit"
          className="btn primary lg"
          disabled={!reference || !idValid || busy}
          aria-busy={busy}
        >
          {t(busy ? "common.checking" : found ? "nft.add" : "nft.addFind")}
        </button>
      </div>
    </form>
  );
}
