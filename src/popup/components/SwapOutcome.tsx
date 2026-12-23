// src/popup/components/SwapOutcome.tsx
//
// What a swap changes in the wallet, and whether it would go through. Used by
// both review screens (one network and between networks) and by the swap card in
// the history.

import type { ReactNode } from "react";
import type { SwapCheck } from "../../core/swap/swap-check";
import { useTranslation } from "../../i18n";
import { TokenWithChainBadge } from "./TokenWithChainBadge";
import "./SwapOutcome.css";

export type AssetChangeProps = {
  symbol: string;
  /** Null for a network's own coin. */
  tokenAddress: string | null;
  chainId: number;
  chainName: string;
  tokenLogoUrl?: string | null;
  chainLogoUrl?: string | null;
  /** With its sign. */
  amount: string;
  incoming?: boolean;
  note?: string;
};

export function AssetChanges({ label, changes }: { label: string; changes: AssetChangeProps[] }) {
  return (
    <section className="swap-outcome">
      <h2 className="swap-outcome__label">{label}</h2>
      <ul className="swap-outcome__list">
        {changes.map((change) => (
          <li className="swap-outcome__row" key={`${change.chainId}:${change.symbol}:${change.amount}`}>
            <TokenWithChainBadge
              symbol={change.symbol}
              tokenAddress={change.tokenAddress}
              tokenLogoUrl={change.tokenLogoUrl}
              chainId={change.chainId}
              chainName={change.chainName}
              chainLogoUrl={change.chainLogoUrl}
              size={28}
            />
            <span className="swap-outcome__asset">
              <strong>{change.symbol}</strong>
              <span>{change.chainName}</span>
            </span>
            <span className="swap-outcome__figures">
              <strong className={change.incoming ? "swap-outcome__in" : undefined}>{change.amount}</strong>
              {change.note ? <span>{change.note}</span> : null}
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}

const MARK = {
  ok: <path d="M5 12.5l4.5 4.5L19 7.5" />,
  warn: <path d="M12 4L2.8 19.5h18.4L12 4zM12 10v4.5M12 17v.2" />,
  bad: <path d="M12 4L2.8 19.5h18.4L12 4zM12 10v4.5M12 17v.2" />,
};

export function SwapVerdict({
  tone,
  title,
  children,
}: {
  /** "wait" = no answer yet. */
  tone: "ok" | "warn" | "bad" | "wait";
  title: string;
  children?: ReactNode;
}) {
  return (
    <div className={`swap-verdict swap-verdict--${tone}`} role={tone === "bad" ? "alert" : "status"}>
      {tone === "wait" ? (
        <span className="swap-verdict__spinner" aria-hidden="true" />
      ) : (
        <svg
          className="swap-verdict__mark"
          viewBox="0 0 24 24"
          width="18"
          height="18"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          {MARK[tone]}
        </svg>
      )}
      <div className="swap-verdict__text">
        <strong>{title}</strong>
        {children ? <span>{children}</span> : null}
      </div>
    </div>
  );
}

export type SwapCheckVerdictProps = {
  check: SwapCheck | null;
  sellSymbol: string;
  buySymbol: string;
  /** The network's own coin, which pays the fee. */
  coinSymbol: string;
  chainName: string;
  /** Set when the tokens arrive on another network. */
  toChainName?: string;
  /** Formatted, without the symbol. */
  minimum: string | null;
  /** From keptByToken(). */
  keptPercent: number;
  acknowledged: boolean;
  onAcknowledge: (agreed: boolean) => void;
};

/** The answer of the check in words, with the agreement a costly token needs. */
export function SwapCheckVerdict(props: SwapCheckVerdictProps) {
  const { t } = useTranslation();
  const { check, sellSymbol, buySymbol, coinSymbol, chainName, toChainName, minimum, keptPercent } = props;

  if (check === null) {
    return (
      <SwapVerdict tone="wait" title={t("swap.check.running")}>
        {t("swap.check.runningBody", { chain: chainName })}
      </SwapVerdict>
    );
  }
  if (check.status === "unknown") {
    return (
      <SwapVerdict tone="warn" title={t("swap.check.unknown")}>
        {t("swap.check.unknownBody")}
      </SwapVerdict>
    );
  }
  if (check.status === "fails") {
    const why = {
      price_moved: minimum
        ? t("swap.check.priceMoved", { amount: minimum, symbol: buySymbol })
        : t("swap.check.priceMovedNoMin"),
      insufficient_balance:
        sellSymbol === coinSymbol
          ? t("swap.check.lowBalance", { symbol: sellSymbol, chain: chainName })
          : t("swap.check.lowBalanceOrCoin", { symbol: sellSymbol, coin: coinSymbol, chain: chainName }),
      approval_reset: t("swap.check.approvalReset", { symbol: sellSymbol }),
      approval_failed: t("swap.check.approvalFailed", { symbol: sellSymbol }),
      reverted: t("swap.check.reverted"),
    }[check.reason];
    return (
      <SwapVerdict tone="bad" title={t("swap.check.fails")}>
        {why} {t("swap.check.nothingSent")}
      </SwapVerdict>
    );
  }
  if (keptPercent > 0) {
    return (
      <>
        <SwapVerdict tone="warn" title={t("swap.check.kept", { percent: String(keptPercent) })}>
          {t("swap.check.keptBody", { symbol: buySymbol })}
        </SwapVerdict>
        <label className="swap-verdict-ack">
          <input
            type="checkbox"
            checked={props.acknowledged}
            onChange={(event) => props.onAcknowledge(event.target.checked)}
          />
          {t("swap.check.keptAgree")}
        </label>
      </>
    );
  }
  return toChainName ? (
    <SwapVerdict tone="ok" title={t("swap.check.leaves", { chain: chainName })}>
      {t("swap.check.leavesBody", { chain: toChainName })}
    </SwapVerdict>
  ) : (
    <SwapVerdict tone="ok" title={t("swap.check.passes")}>
      {t("swap.check.passesBody")}
    </SwapVerdict>
  );
}
