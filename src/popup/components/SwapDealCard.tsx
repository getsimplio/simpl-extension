// src/popup/components/SwapDealCard.tsx
//
// One swap in the history: what was promised, what the network really
// delivered, and what it cost. Shown on the transaction page once getsimpl-api
// has measured the swap; until then the page keeps the locally saved figures.

import { useEffect, useState, type ReactNode } from "react";
import type { TransactionHistoryItem } from "../../core/transactions/transaction-history.service";
import { loadSwapDeal, nativeCoinOf } from "../../core/swap/swap-control.service";
import {
  dealDifference,
  isDealOpen,
  isEvmTxHash,
  type SwapDeal,
  type SwapDealStatus,
} from "../../core/swap/swap-deals";
import { isNativeSwapToken } from "../../core/swap/swap-targets";
import { formatUsd, shortUnits, totalCosts, unitsToDecimal } from "../../core/swap/swap-amounts";
import { PROVIDER_LABELS } from "../../core/swap/routed-quote";
import {
  getChainById,
  getChainFamily,
  getNetworkDisplayName,
  SOLANA_MAINNET_CHAIN_ID,
} from "../../core/networks/chain-registry";
import { LIFI_SOLANA_CHAIN_ID } from "../../core/bridge/lifi-constants";
import { formatNumber, t, useTranslation, type TranslationKey } from "../../i18n";
import { AssetChanges, SwapVerdict } from "./SwapOutcome";

const POLL_MS = 10_000;
const ZERO_ADDRESS = `0x${"0".repeat(40)}`;

/** The API uses the provider's id for Solana, the wallet has its own. */
function withWalletChainIds(deal: SwapDeal): SwapDeal {
  const own = <T extends { chainId: number }>(side: T): T =>
    side.chainId === LIFI_SOLANA_CHAIN_ID ? { ...side, chainId: SOLANA_MAINNET_CHAIN_ID } : side;
  return { ...deal, sell: own(deal.sell), buy: own(deal.buy), received: deal.received && own(deal.received) };
}

/** The measured swap behind a history row, followed while it is still running. */
export function useSwapDeal(item: TransactionHistoryItem | null): SwapDeal | null {
  const [deal, setDeal] = useState<SwapDeal | null>(null);
  const isSwap = item?.direction === "swap" || item?.direction === "bridge";
  const hash = item && isSwap && isEvmTxHash(item.hash) ? item.hash : null;
  const owner = item && /^0x[0-9a-fA-F]{40}$/.test(item.fromAddress) ? item.fromAddress : null;

  useEffect(() => {
    setDeal(null);
    if (!hash || !owner) return;
    let cancelled = false;
    let timer: number | undefined;

    async function load(wallet: string, tx: string) {
      const next = await loadSwapDeal(wallet, tx).catch(() => undefined);
      if (cancelled) return;
      if (next) setDeal(withWalletChainIds(next));
      // Not listed yet or not reachable: the network may still be showing it.
      if (!next || isDealOpen(next.status)) {
        timer = window.setTimeout(() => void load(wallet, tx), POLL_MS);
      }
    }

    void load(owner, hash);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [hash, owner]);

  return deal;
}

const STATUS_KEY: Record<SwapDealStatus, TranslationKey> = {
  pending: "activity.status.pending",
  moving: "activity.status.inProgress",
  refunding: "activity.deal.refunding",
  done: "activity.status.completed",
  partial: "activity.deal.partial",
  refunded: "activity.deal.refunded",
  failed: "activity.status.failed",
  unknown: "activity.status.unknown",
};

export function formatDuration(ms: number): string {
  const seconds = Math.max(1, Math.round(ms / 1000));
  const unit = (value: number, name: "second" | "minute" | "hour") =>
    formatNumber(value, { style: "unit", unit: name, unitDisplay: "short" });
  if (seconds < 60) return unit(seconds, "second");
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) {
    return seconds % 60 ? `${unit(minutes, "minute")} ${unit(seconds % 60, "second")}` : unit(minutes, "minute");
  }
  return `${unit(Math.floor(minutes / 60), "hour")} ${unit(minutes % 60, "minute")}`;
}

const isCross = (deal: SwapDeal) => deal.sell.chainId !== deal.buy.chainId;

/** Badge on top of the page. */
export function dealBadge(deal: SwapDeal): { label: string; variant: "submitted" | "confirmed" | "failed" } {
  const label =
    deal.status === "done" && isCross(deal) && deal.finishedAt !== null
      ? t("activity.deal.doneIn", { time: formatDuration(deal.finishedAt - deal.sentAt) })
      : t(STATUS_KEY[deal.status]);
  return {
    label,
    variant: deal.status === "done" ? "confirmed" : deal.status === "failed" ? "failed" : "submitted",
  };
}

/** Plain text for a support message. English on purpose: support reads it. */
export function supportText(deal: SwapDeal): string {
  const { sell, buy, received } = deal;
  return [
    `Swap ${unitsToDecimal(sell.quoted, sell.decimals)} ${sell.symbol} (network ${sell.chainId}) to ${buy.symbol} (network ${buy.chainId})`,
    `Status: ${deal.status}`,
    `Sent: ${new Date(deal.sentAt).toISOString()}`,
    ...(deal.finishedAt ? [`Finished: ${new Date(deal.finishedAt).toISOString()}`] : []),
    `Transaction: ${deal.hash}`,
    ...(received?.hash ? [`Receiving transaction: ${received.hash}`] : []),
    `Expected: ${unitsToDecimal(buy.quoted, buy.decimals)} ${buy.symbol}`,
    `Received: ${received ? `${unitsToDecimal(received.amount, received.decimals)} ${received.symbol}` : "not known"}`,
    `Provider: ${deal.provider}`,
  ].join("\n");
}

function DealNotice({ deal }: { deal: SwapDeal }) {
  const { t } = useTranslation();
  const from = getNetworkDisplayName(deal.sell.chainId);
  const to = getNetworkDisplayName(deal.buy.chainId);
  switch (deal.status) {
    case "refunding":
      return <SwapVerdict tone="warn" title={t("activity.deal.refunding")}>{t("activity.deal.refundingBody", { chain: to })}</SwapVerdict>;
    case "refunded":
      return <SwapVerdict tone="warn" title={t("activity.deal.refunded")}>{t("activity.deal.refundedBody", { chain: to })}</SwapVerdict>;
    case "partial":
      return <SwapVerdict tone="warn" title={t("activity.deal.partial")}>{t("activity.deal.partialBody", { symbol: deal.buy.symbol })}</SwapVerdict>;
    case "unknown":
      return <SwapVerdict tone="warn" title={t("activity.deal.unknown")}>{t("activity.deal.unknownBody")}</SwapVerdict>;
    case "failed":
      return isCross(deal) ? (
        <SwapVerdict tone="bad" title={t("activity.deal.crossFailed")}>{t("activity.deal.crossFailedBody")}</SwapVerdict>
      ) : (
        <SwapVerdict tone="bad" title={t("activity.deal.failed")}>{t("activity.deal.failedBody", { chain: from, symbol: deal.sell.symbol })}</SwapVerdict>
      );
    default:
      return null;
  }
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="txd-row">
      <span className="txd-key">{label}</span>
      <span className="txd-val">{children}</span>
    </div>
  );
}

function TxLink({ chainId, hash }: { chainId: number; hash: string }) {
  const short = `${hash.slice(0, 6)}…${hash.slice(-4)}`;
  const explorer =
    getChainFamily(chainId) === "evm" || chainId === SOLANA_MAINNET_CHAIN_ID
      ? getChainById(chainId)?.blockExplorerUrl
      : undefined;
  return explorer ? (
    <a href={`${explorer.replace(/\/+$/u, "")}/tx/${hash}`} target="_blank" rel="noreferrer">{short} ↗</a>
  ) : (
    <>{short}</>
  );
}

const tokenAddress = (token: string | null): string | null =>
  !token || isNativeSwapToken(token) || token === ZERO_ADDRESS ? null : token;

export function SwapDealCard({ deal }: { deal: SwapDeal }) {
  const { t } = useTranslation();
  const { sell, buy, received, costs } = deal;
  const cross = isCross(deal);
  // Rejected by the first network: the tokens never left the wallet.
  const notSent = deal.status === "failed" && !cross;
  const difference = dealDifference(deal);
  const sold = sell.actual ?? sell.quoted;
  const coin = getChainById(sell.chainId) ? nativeCoinOf(sell.chainId) : null;
  const total = notSent ? null : totalCosts(costs);
  const receivedToken =
    deal.status === "done" ? buy.token : deal.status === "refunded" ? sell.token : null;

  return (
    <>
      <div className="swap-deal">
        <DealNotice deal={deal} />
        <AssetChanges
          label={t("activity.deal.changes")}
          changes={[
            {
              symbol: sell.symbol,
              tokenAddress: tokenAddress(sell.token),
              chainId: sell.chainId,
              chainName: getNetworkDisplayName(sell.chainId),
              amount: `${notSent ? "" : "−"}${shortUnits(sold, sell.decimals)}`,
              note: notSent ? t("activity.deal.notSent") : undefined,
            },
            ...(received
              ? [
                  {
                    symbol: received.symbol,
                    tokenAddress: tokenAddress(receivedToken),
                    chainId: received.chainId,
                    chainName: getNetworkDisplayName(received.chainId),
                    amount: `+${shortUnits(received.amount, received.decimals)}`,
                    incoming: true,
                  },
                ]
              : deal.status === "failed"
                ? []
                : [
                    {
                      symbol: buy.symbol,
                      tokenAddress: tokenAddress(buy.token),
                      chainId: buy.chainId,
                      chainName: getNetworkDisplayName(buy.chainId),
                      amount: `≈ ${shortUnits(buy.quoted, buy.decimals)}`,
                      note: t("activity.deal.expected"),
                    },
                  ]),
          ]}
        />
      </div>

      <div className="txd-grid">
        {received ? (
          <Row label={t("activity.deal.expected")}>
            {shortUnits(buy.quoted, buy.decimals)} {buy.symbol}
          </Row>
        ) : null}
        {difference !== null ? (
          <Row label={t("activity.deal.difference")}>
            <span className={difference > 0n ? "swap-deal__better" : undefined}>
              {difference > 0n ? "+" : difference < 0n ? "−" : ""}
              {shortUnits(difference < 0n ? -difference : difference, buy.decimals)} {buy.symbol}
            </span>
          </Row>
        ) : null}
        {buy.min !== null && !notSent ? (
          <Row label={t("swap.check.atLeast")}>
            {shortUnits(buy.min, buy.decimals)} {buy.symbol}
          </Row>
        ) : null}
        {deal.networkFee !== null && coin ? (
          <Row label={t("activity.networkFee")}>
            {shortUnits(deal.networkFee, coin.decimals)} {coin.symbol}
          </Row>
        ) : costs.network !== null ? (
          <Row label={t("activity.networkFee")}>≈ {formatUsd(costs.network)}</Row>
        ) : null}
        {!notSent && costs.route !== null && costs.route > 0 ? (
          <Row label={t("activity.deal.routeCost")}>{formatUsd(costs.route)}</Row>
        ) : null}
        {!notSent && costs.provider !== null && costs.provider > 0 ? (
          <Row label={t("activity.deal.providerFee", { provider: PROVIDER_LABELS[deal.provider] ?? deal.provider })}>
            {formatUsd(costs.provider)}
          </Row>
        ) : null}
        {!notSent && costs.simpl !== null ? (
          <Row label={t("swap.simplFee")}>{formatUsd(costs.simpl)}</Row>
        ) : null}
        {total !== null ? <Row label={t("swap.check.allFees")}>≈ {formatUsd(total)}</Row> : null}
        <Row label={t("activity.deal.sentTx")}>
          <TxLink chainId={sell.chainId} hash={deal.hash} />
        </Row>
        {received?.hash && received.hash.toLowerCase() !== deal.hash.toLowerCase() ? (
          <Row label={t("activity.deal.receivedTx")}>
            <TxLink chainId={received.chainId} hash={received.hash} />
          </Row>
        ) : null}
      </div>
    </>
  );
}
