// src/popup/routes/NftPage.tsx
//
// One NFT: what it is, and sending it. Nothing is signed before the review step,
// which shows the full recipient address and the checked network fee.

import { useEffect, useState } from "react";
import { isAddress } from "ethers";
import { ChevronLeft } from "lucide-react";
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
import { Alert } from "../../ui/primitives";
import { NftImage } from "../components/NftImage";
import { useAutoLockHold } from "../hooks/useAutoLock";
import { useBackupBlocked } from "../hooks/useBackupBlocked";
import { useNftMedia } from "../hooks/useNftMedia";
import { getSendErrorMessage, isUnconfirmedSend } from "../send-errors";
import "../components/nft.css";

type Step = "details" | "form" | "review" | "sent";

function shortAddress(address: string): string {
  return `${address.slice(0, 6)}…${address.slice(-4)}`;
}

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

function Meta({ label, value }: { label: string; value: string }) {
  return (
    <div className="send-meta-row">
      <span className="send-meta-label">{label}</span>
      <strong className="send-meta-value" title={value}>{value}</strong>
    </div>
  );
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
  const pictures = showPicture ? media?.imageUrls ?? [] : [];
  const to = recipient.trim();
  const amount = /^\d{1,78}$/u.test(quantity) ? BigInt(quantity) : 0n;
  const recipientValid = isRecipient(nft.chainId, to);
  const amountValid = amount > 0n && amount <= BigInt(nft.quantity);
  const network = getNetworkDisplayName(nft.chainId);
  const link = explorerUrl(nft);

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

  const summary = (
    <div className="nft-page__summary">
      <NftImage urls={pictures} alt="" />
      <div>
        <h1>{name}</h1>
        {nft.collection ? <p>{nft.collection}</p> : null}
      </div>
    </div>
  );

  return (
    <div className="ext-popup" data-screen-label="NFT" data-flow={step === "review" ? "review" : undefined}>
      <div className="bar-top">
        <button
          className="icbtn"
          type="button"
          onClick={back}
          disabled={sending}
          aria-label={t("common.back")}
        >
          <ChevronLeft size={20} aria-hidden="true" />
        </button>
        <span className="nft-title">{t(step === "details" ? "nft.tab" : "nft.sendTitle")}</span>
      </div>

      <div className="screen-body">
        {step === "details" ? (
          <div className="nft-page">
            {nft.suspicious ? <Alert tone="warning">{t("nft.spamNote")}</Alert> : null}
            <div className="nft-page__image">
              <NftImage urls={pictures} alt={name} />
            </div>
            {!showPicture ? (
              <button type="button" className="btn secondary full" onClick={() => setShowPicture(true)}>
                {t("nft.showPicture")}
              </button>
            ) : null}
            <h1>{name}</h1>

            {account.type === "watch" ? null : backupBlocked ? (
              <Alert tone="warning" title={t("send.backupRequiredTitle")}>
                {t("send.backupRequiredBody")}
              </Alert>
            ) : (
              <button type="button" className="btn primary lg full" onClick={() => setStep("form")}>
                {t("home.send")}
              </button>
            )}

            <div>
              {nft.collection ? <Meta label={t("nft.collection")} value={nft.collection} /> : null}
              {nft.quantity !== "1" ? <Meta label={t("nft.quantity")} value={nft.quantity} /> : null}
              {nft.tokenId ? <Meta label={t("nft.tokenId")} value={nft.tokenId} /> : null}
              <Meta label={t("common.network")} value={network} />
              <Meta label={t("common.address")} value={shortAddress(nft.contract)} />
            </div>

            {media?.description ? (
              <section>
                <h2>{t("nft.description")}</h2>
                <p>{media.description}</p>
              </section>
            ) : null}

            {media && media.attributes.length > 0 ? (
              <section>
                <h2>{t("nft.properties")}</h2>
                {media.attributes.map((attribute, index) => (
                  <Meta key={index} label={attribute.name} value={attribute.value} />
                ))}
              </section>
            ) : null}

            <div className="nft-page__actions">
              {link ? (
                <a className="btn secondary full" href={link} target="_blank" rel="noreferrer">
                  {t("common.viewOnExplorer")}
                </a>
              ) : null}
              <button
                type="button"
                className="btn secondary full"
                onClick={() => {
                  nftStore.setHidden(nft.id, !hidden);
                  setHidden(!hidden);
                }}
              >
                {t(hidden ? "nft.unhide" : "nft.hide")}
              </button>
            </div>
          </div>
        ) : null}

        {step === "form" ? (
          <form
            className="nft-page"
            onSubmit={(event) => {
              event.preventDefault();
              if (recipientValid && amountValid) setStep("review");
            }}
          >
            {summary}
            <label>
              {t("send.recipientAddress")}
              <input
                className="input lg"
                value={recipient}
                autoComplete="off"
                spellCheck={false}
                aria-invalid={to.length > 0 && !recipientValid}
                onChange={(event) => setRecipient(event.target.value)}
              />
              {to.length > 0 && !recipientValid ? (
                <span className="send-field-error">{t("send.invalidRecipient")}</span>
              ) : null}
            </label>
            {nft.quantity !== "1" ? (
              <label>
                {t("nft.quantity")}
                <input
                  className="input lg"
                  value={quantity}
                  inputMode="numeric"
                  aria-invalid={!amountValid}
                  onChange={(event) => setQuantity(event.target.value.trim())}
                />
                {!amountValid ? (
                  <span className="send-field-error">{t("nft.err.quantity")}</span>
                ) : null}
              </label>
            ) : null}
            <button
              type="submit"
              className="btn primary lg full"
              disabled={!recipientValid || !amountValid}
            >
              {t("common.continue")}
            </button>
          </form>
        ) : null}

        {step === "review" ? (
          <div className="nft-page">
            {summary}
            <section>
              <h2>{t("common.to")}</h2>
              <p className="nft-page__address">{to}</p>
            </section>
            <div>
              {nft.quantity !== "1" ? (
                <Meta label={t("nft.quantity")} value={amount.toString()} />
              ) : null}
              <Meta label={t("common.from")} value={shortAddress(nft.owner)} />
              <Meta label={t("common.network")} value={network} />
              <Meta
                label={t("send.networkFee")}
                value={
                  preview
                    ? `${preview.networkFeeIsMaximum ? "≤" : "≈"} ${preview.networkFee} ${preview.nativeSymbol}`
                    : error
                      ? "—"
                      : t("common.loading")
                }
              />
              {preview?.accountDeposit ? (
                <Meta
                  label={t("send.accountDeposit")}
                  value={`${preview.accountDeposit} ${preview.nativeSymbol}`}
                />
              ) : null}
            </div>
            {error ? (
              <Alert tone="danger" title={t("send.error")}>{getSendErrorMessage(error, t)}</Alert>
            ) : (
              <Alert tone="warning">{t("send.checkCarefullyBody")}</Alert>
            )}
            <div className="nft-page__actions">
              <button
                type="button"
                className="btn primary lg full"
                disabled={!preview || sending}
                aria-busy={sending}
                onClick={() => void send()}
              >
                {t(sending ? "send.sending" : "nft.sendTitle")}
              </button>
              <button
                type="button"
                className="btn secondary lg full"
                disabled={sending}
                onClick={() => setStep("form")}
              >
                {t("send.editDetails")}
              </button>
            </div>
          </div>
        ) : null}

        {step === "sent" ? (
          <div className="nft-page">
            {summary}
            <div role="status">
              <h1>{t("send.transactionSent")}</h1>
              <p>{t("nft.sentBody")}</p>
            </div>
            <div className="nft-page__actions">
              {txUrl ? (
                <a className="btn secondary lg full" href={txUrl} target="_blank" rel="noreferrer">
                  {t("common.viewOnExplorer")}
                </a>
              ) : null}
              <button type="button" className="btn primary lg full" onClick={onBack}>
                {t("common.done")}
              </button>
            </div>
          </div>
        ) : null}
      </div>
    </div>
  );
}
