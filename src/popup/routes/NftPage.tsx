// src/popup/routes/NftPage.tsx
//
// One NFT: what it is, and sending it. Nothing is signed before the review step,
// which shows the full recipient address and the checked network fee.

import { useEffect, useState } from "react";
import { isAddress } from "ethers";
import { Check, ExternalLink, EyeOff } from "lucide-react";
import { isValidSolanaAddress } from "../../chains/solana/solana.address";
import { isValidTonAddress } from "../../chains/ton/ton.address";
import type { WalletAccount } from "../../core/accounts/account.types";
import {
  getChainById,
  getNetworkDisplayName,
  isSolanaChainId,
  isTonChainId,
} from "../../core/networks/chain-registry";
import { markNftSent } from "../../core/nft/nft.service";
import { nftStore } from "../../core/nft/nft-store";
import type { NftSendPreview, WalletNft } from "../../core/nft/nft.types";
import { transactionHistoryService } from "../../core/transactions/transaction-history.service";
import { walletService } from "../../core/wallet/wallet.service";
import { useTranslation } from "../../i18n";
import { NftImage } from "../components/NftImage";
import { NftHeader, NftIdentity, NftNote, NftRows, PasteButton, shortAddress } from "../components/NftParts";
import { useAutoLockHold } from "../hooks/useAutoLock";
import { useBackupBlocked } from "../hooks/useBackupBlocked";
import { useNftMedia } from "../hooks/useNftMedia";
import { getSendErrorMessage, isUnconfirmedSend } from "../send-errors";

type Step = "details" | "form" | "review" | "sent";

function isRecipient(chainId: number, address: string): boolean {
  if (isSolanaChainId(chainId)) return isValidSolanaAddress(address);
  if (isTonChainId(chainId)) return isValidTonAddress(address);
  return isAddress(address);
}

function explorerUrl(nft: WalletNft): string | null {
  const base = getChainById(nft.chainId)?.blockExplorerUrl.replace(/\/$/u, "");
  if (!base) return null;
  if (isSolanaChainId(nft.chainId)) return `${base}/token/${nft.contract}`;
  if (isTonChainId(nft.chainId)) return `${base}/${nft.contract}`;
  return `${base}/nft/${nft.contract}/${nft.tokenId}`;
}

export function NftPage({
  nft,
  account,
  onBack,
}: {
  nft: WalletNft;
  account: WalletAccount;
  onBack: () => void;
}) {
  const { t } = useTranslation();
  const [step, setStep] = useState<Step>("details");
  const [recipient, setRecipient] = useState("");
  const [quantity, setQuantity] = useState("1");
  const [preview, setPreview] = useState<NftSendPreview | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [sending, setSending] = useState(false);
  const [txUrl, setTxUrl] = useState<string | null>(null);
  const [showPicture, setShowPicture] = useState(!nft.suspicious);
  const [hidden, setHidden] = useState(() => nftStore.hidden().has(nft.id));
  const { media } = useNftMedia(nft, showPicture);
  const backupBlocked = useBackupBlocked(account);
  useAutoLockHold(sending);

  const name = media?.name ?? nft.name;
  const to = recipient.trim();
  const amount = /^\d{1,78}$/u.test(quantity) ? BigInt(quantity) : 0n;
  const recipientValid = isRecipient(nft.chainId, to);
  const amountValid = amount > 0n && amount <= BigInt(nft.quantity);
  const network = getNetworkDisplayName(nft.chainId);
  const link = explorerUrl(nft);
  const addressLabel = t(nft.tokenId ? "nft.contract" : "common.address");
  const quantityRow = (value: string): [string, string] | null =>
    nft.quantity === "1" ? null : [t("nft.quantity"), value];

  useEffect(() => {
    if (step !== "review") return;
    let current = true;
    setPreview(null);
    setError(null);
    walletService
      .previewNftSend({ nft, toAddress: to, quantity: amount })
      .then((result) => {
        if (current) setPreview(result);
      })
      .catch((reason: unknown) => {
        if (current) setError(reason);
      });
    return () => {
      current = false;
    };
    // The recipient and amount can't change during the review.
  }, [step, nft]);

  function back() {
    if (sending) return;
    if (step === "review") setStep("form");
    else if (step === "form") setStep("details");
    else onBack();
  }

  async function send() {
    if (!preview || sending) return;
    setSending(true);
    setError(null);
    let submitted: string | null = null;
    const record = (hash: string, url: string | null) => {
      submitted = hash;
      transactionHistoryService.addTransaction({
        hash,
        chainId: nft.chainId,
        chainName: network,
        direction: "send",
        status: "submitted",
        assetType: "nft",
        assetSymbol: name,
        assetName: name,
        contractAddress: nft.contract,
        amount: amount.toString(),
        fromAddress: nft.owner,
        toAddress: to,
        explorerUrl: url,
        createdAt: new Date().toISOString(),
      });
    };
    try {
      const result = await walletService.sendNft({
        nft,
        toAddress: to,
        quantity: amount,
        // Recorded before the broadcast, so closing the window can't hide it.
        onSubmitted: (hash) => record(hash, null),
      });
      record(result.hash, result.explorerUrl);
      if (amount === BigInt(nft.quantity)) markNftSent(nft.id);
      setTxUrl(result.explorerUrl);
      setStep("sent");
    } catch (reason) {
      if (submitted && !isUnconfirmedSend(reason)) {
        transactionHistoryService.updateStatus({
          chainId: nft.chainId,
          hash: submitted,
          status: "failed",
        });
      }
      // The check has to run again before another try.
      setPreview(null);
      setError(reason);
    } finally {
      setSending(false);
    }
  }

  function toggleHidden() {
    nftStore.setHidden(nft.id, !hidden);
    // Hiding is done with the item; showing it again keeps it open.
    if (hidden) setHidden(false);
    else onBack();
  }

  const canSend = account.type !== "watch" && !backupBlocked;
  const hideButton = (
    <button
      type="button"
      className={`btn lg ${nft.suspicious && !hidden ? "primary" : "secondary"}`}
      onClick={toggleHidden}
    >
      <EyeOff size={16} aria-hidden="true" />
      {t(hidden ? "nft.unhide" : "nft.hide")}
    </button>
  );
  const networkTag = <span className="nft-network">{network}</span>;

  if (step === "details") {
    return (
      <div className="ext-popup nft-page" data-screen-label="NFT">
        <NftHeader
          title={t("nft.tab")}
          onBack={back}
          aside={
            link ? (
              <a
                className="icbtn"
                href={link}
                target="_blank"
                rel="noreferrer"
                aria-label={t("common.viewOnExplorer")}
                title={t("common.viewOnExplorer")}
              >
                <ExternalLink size={16} aria-hidden="true" />
              </a>
            ) : null
          }
        />
        <div className="screen-body">
          {nft.suspicious ? (
            <div className="nft-block"><NftNote>{t("nft.spamNote")}</NftNote></div>
          ) : null}
          {showPicture ? (
            <div className="nft-hero">
              <NftImage urls={media?.imageUrls ?? []} alt={name} />
            </div>
          ) : (
            <div className="nft-block nft-block--plain">
              <div className="nft-hidden-picture">
                <span>{t("nft.pictureOff")}</span>
                <button type="button" className="btn secondary" onClick={() => setShowPicture(true)}>
                  {t("nft.showPicture")}
                </button>
              </div>
            </div>
          )}
          <div className="nft-block nft-block--name">
            <h2>{name}</h2>
            {nft.collection ? <p>{nft.collection}</p> : null}
          </div>
          {account.type !== "watch" && backupBlocked ? (
            <div className="nft-block">
              <NftNote>{t("send.backupRequiredBody")}</NftNote>
            </div>
          ) : null}
          <NftRows
            rows={[
              quantityRow(nft.quantity),
              [t("common.network"), network],
              [addressLabel, shortAddress(nft.contract)],
              nft.tokenId ? [t("nft.tokenId"), nft.tokenId] : null,
            ]}
          />
          {media?.description ? (
            <section className="nft-block">
              <h3 className="nft-label">{t("nft.description")}</h3>
              <p>{media.description}</p>
            </section>
          ) : null}
          {media && media.attributes.length > 0 ? (
            <section className="nft-section">
              <h3 className="nft-label">{t("nft.properties")}</h3>
              <NftRows rows={media.attributes.map(({ name: label, value }) => [label, value])} />
            </section>
          ) : null}
        </div>
        <div className="nft-footer">
          {hideButton}
          {canSend ? (
            <button
              type="button"
              className={`btn lg ${nft.suspicious ? "secondary" : "primary"}`}
              onClick={() => setStep("form")}
            >
              {t("home.send")}
            </button>
          ) : null}
        </div>
      </div>
    );
  }

  if (step === "form") {
    return (
      <form
        className="ext-popup nft-page"
        data-screen-label="Send NFT"
        onSubmit={(event) => {
          event.preventDefault();
          if (recipientValid && amountValid) setStep("review");
        }}
      >
        <NftHeader title={t("nft.sendTitle")} onBack={back} aside={networkTag} />
        <div className="screen-body">
          <NftIdentity nft={nft} media={media} />
          <div className="nft-block nft-block--plain nft-fields">
            <label>
              <span className="nft-label">{t("send.recipientAddress")}</span>
              <span className="nft-input">
                <input
                  className="input lg"
                  value={recipient}
                  autoComplete="off"
                  spellCheck={false}
                  aria-invalid={to.length > 0 && !recipientValid}
                  onChange={(event) => setRecipient(event.target.value)}
                />
                <PasteButton onPaste={setRecipient} />
              </span>
              {to.length > 0 && !recipientValid ? (
                <span className="nft-field-error">{t("send.invalidRecipient")}</span>
              ) : null}
            </label>
            {nft.quantity !== "1" ? (
              <label>
                <span className="nft-label">{t("nft.quantity")}</span>
                <input
                  className="input lg"
                  value={quantity}
                  inputMode="numeric"
                  aria-invalid={!amountValid}
                  onChange={(event) => setQuantity(event.target.value.trim())}
                />
                {!amountValid ? (
                  <span className="nft-field-error">{t("nft.err.quantity")}</span>
                ) : null}
              </label>
            ) : null}
          </div>
          <NftRows
            rows={[
              quantityRow(nft.quantity),
              [t("common.from"), shortAddress(nft.owner)],
              [t("common.network"), network],
            ]}
          />
        </div>
        <div className="nft-footer">
          <button type="submit" className="btn primary lg" disabled={!recipientValid || !amountValid}>
            {t("send.reviewTransfer")}
          </button>
        </div>
      </form>
    );
  }

  if (step === "review") {
    const fee = preview
      ? `${preview.networkFeeIsMaximum ? "≤" : "≈"} ${preview.networkFee} ${preview.nativeSymbol}`
      : error
        ? "—"
        : t("common.loading");
    return (
      <div className="ext-popup nft-page" data-screen-label="Review NFT" data-flow="review">
        <NftHeader title={t("send.reviewTransfer")} onBack={back} disabled={sending} />
        <div className="screen-body">
          <NftIdentity nft={nft} media={media} label={t("nft.youSend")} />
          <section className="nft-block">
            <h3 className="nft-label">{t("send.recipientAddress")}</h3>
            <p className="nft-address">
              <strong>{to.slice(0, 6)}</strong>
              {to.slice(6, -4)}
              <strong>{to.slice(-4)}</strong>
            </p>
          </section>
          <NftRows
            rows={[
              quantityRow(amount.toString()),
              [t("common.from"), shortAddress(nft.owner)],
              [t("common.network"), network],
              [t("send.networkFee"), fee],
              preview?.accountDeposit
                ? [t("send.accountDeposit"), `${preview.accountDeposit} ${preview.nativeSymbol}`]
                : null,
            ]}
          />
          <div className="nft-block">
            {error ? (
              <NftNote danger>{getSendErrorMessage(error, t)}</NftNote>
            ) : (
              <NftNote>{t("nft.reviewNote")}</NftNote>
            )}
          </div>
        </div>
        <div className="nft-footer">
          <button
            type="button"
            className="btn secondary lg"
            disabled={sending}
            onClick={() => setStep("form")}
          >
            {t("nft.edit")}
          </button>
          <button
            type="button"
            className="btn primary lg"
            disabled={!preview || sending}
            aria-busy={sending}
            onClick={() => void send()}
          >
            {t(sending ? "send.sending" : "nft.sendTitle")}
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="ext-popup nft-page" data-screen-label="NFT sent">
      <NftHeader title={t("nft.sendTitle")} onBack={onBack} />
      <div className="screen-body">
        <div className="nft-block nft-block--sent" role="status">
          <h2>
            <Check size={18} aria-hidden="true" />
            {t("send.transactionSent")}
          </h2>
          <p>{t(isTonChainId(nft.chainId) ? "nft.sentBodyTon" : "nft.sentBody")}</p>
        </div>
        <NftIdentity nft={nft} media={media} />
        <NftRows
          rows={[
            quantityRow(amount.toString()),
            [t("common.to"), shortAddress(to)],
            [t("common.network"), network],
          ]}
        />
      </div>
      <div className="nft-footer">
        {txUrl ? (
          <a className="btn secondary lg" href={txUrl} target="_blank" rel="noreferrer">
            {t("common.viewOnExplorer")}
          </a>
        ) : null}
        <button type="button" className="btn primary lg" onClick={onBack}>
          {t("common.done")}
        </button>
      </div>
    </div>
  );
}
