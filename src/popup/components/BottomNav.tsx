// Sticky bottom navigation: four icon-only destinations. Labels live in
// aria-label/title because the bar is icon-only by design.
import { Activity, ArrowLeftRight, LayoutGrid, Wallet } from "lucide-react";
import { useTranslation } from "../../i18n";

export type BottomNavTab = "wallet" | "swap" | "activity" | "apps";

type BottomNavProps = {
  active: BottomNavTab | null;
  swapDisabled: boolean;
  onSelect: (tab: BottomNavTab) => void;
};

export function BottomNav({ active, swapDisabled, onSelect }: BottomNavProps) {
  const { t } = useTranslation();
  const items = [
    { tab: "wallet", Icon: Wallet, label: t("nav.wallet") },
    { tab: "swap", Icon: ArrowLeftRight, label: t("home.swap") },
    { tab: "activity", Icon: Activity, label: t("activity.title") },
    { tab: "apps", Icon: LayoutGrid, label: t("connectedSites.title") },
  ] as const;

  return (
    <nav className="simpl-nav" aria-label={t("nav.main")}>
      {items.map(({ tab, Icon, label }) => (
        <button
          key={tab}
          type="button"
          className="simpl-nav__item"
          aria-label={label}
          title={label}
          aria-current={active === tab ? "page" : undefined}
          disabled={tab === "swap" && swapDisabled}
          onClick={() => onSelect(tab)}
        >
          <Icon size={22} strokeWidth={1.8} aria-hidden="true" />
        </button>
      ))}
    </nav>
  );
}
