// Main navigation: four destinations. In the popup it is a sticky icon-only bar,
// so labels live in aria-label/title. In a wide full-page tab fullscreen.css turns
// it into a sidebar with visible labels, and Settings joins as a fifth item. In the
// iPhone app sites can't connect, so Settings takes the place of Connected sites.
import { Activity, ArrowLeftRight, LayoutGrid, SlidersHorizontal, Wallet } from "lucide-react";
import { isNativeApp } from "../../core/platform/native-app";
import { useTranslation } from "../../i18n";

export type BottomNavTab = "wallet" | "swap" | "activity" | "apps";

type BottomNavProps = {
  active: BottomNavTab | null;
  swapDisabled: boolean;
  onSelect: (tab: BottomNavTab) => void;
  settingsActive?: boolean;
  onSettings?: () => void;
};

export function BottomNav({
  active,
  swapDisabled,
  onSelect,
  settingsActive = false,
  onSettings,
}: BottomNavProps) {
  const { t } = useTranslation();
  const allItems = [
    { tab: "wallet", Icon: Wallet, label: t("nav.wallet") },
    { tab: "swap", Icon: ArrowLeftRight, label: t("home.swap") },
    { tab: "activity", Icon: Activity, label: t("activity.title") },
    { tab: "apps", Icon: LayoutGrid, label: t("connectedSites.title") },
  ] as const;
  const items = isNativeApp() ? allItems.filter(({ tab }) => tab !== "apps") : allItems;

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
          <span className="simpl-nav__label" aria-hidden="true">{label}</span>
        </button>
      ))}
      {onSettings ? (
        <button
          type="button"
          className="simpl-nav__item simpl-nav__item--settings"
          aria-label={t("home.settings")}
          title={t("home.settings")}
          aria-current={settingsActive ? "page" : undefined}
          onClick={onSettings}
        >
          <SlidersHorizontal size={22} strokeWidth={1.8} aria-hidden="true" />
          <span className="simpl-nav__label" aria-hidden="true">{t("home.settings")}</span>
        </button>
      ) : null}
    </nav>
  );
}
