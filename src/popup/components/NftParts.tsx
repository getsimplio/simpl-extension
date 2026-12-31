// Pieces shared by the NFT screens.
import type { ReactNode } from "react";
import { ChevronLeft, TriangleAlert } from "lucide-react";
import type { NftMedia, WalletNft } from "../../core/nft/nft.types";
import { useTranslation } from "../../i18n";
import { NftImage } from "./NftImage";
import "./nft.css";

export function shortAddress(address: string): string {
  return `${address.slice(0, 6)}…${address.slice(-4)}`;
}

export function NftHeader({
  title,
  aside,
  disabled = false,
  onBack,
}: {
  title: string;
  aside?: ReactNode;
  disabled?: boolean;
  onBack: () => void;
}) {
  const { t } = useTranslation();
  return (
    <div className="bar-top">
      <button
        className="icbtn"
        type="button"
        onClick={onBack}
        disabled={disabled}
        aria-label={t("common.back")}
      >
        <ChevronLeft size={20} aria-hidden="true" />
      </button>
      <h1 className="nft-title">{title}</h1>
      {aside}
    </div>
  );
}

export function NftNote({ danger = false, children }: { danger?: boolean; children: ReactNode }) {
  return (
    <div className="nft-note" data-danger={danger || undefined} role={danger ? "alert" : "note"}>
      <TriangleAlert size={14} aria-hidden="true" />
      <span>{children}</span>
    </div>
  );
}

export function NftRows({ rows }: { rows: Array<[label: string, value: string] | null> }) {
  return (
    <dl className="nft-rows">
      {rows.map((row, index) =>
        row ? (
          <div key={index}>
            <dt>{row[0]}</dt>
            <dd>{row[1]}</dd>
          </div>
        ) : null,
      )}
    </dl>
  );
}

export function NftIdentity({
  nft,
  media,
  label,
}: {
  nft: WalletNft;
  media: NftMedia | null;
  label?: string;
}) {
  return (
    <div className="nft-identity">
      <NftImage urls={media?.imageUrls ?? []} alt="" />
      <div>
        {label ? <span className="nft-label">{label}</span> : null}
        <strong>{media?.name ?? nft.name}</strong>
        {nft.collection ? <span>{nft.collection}</span> : null}
      </div>
    </div>
  );
}

export function PasteButton({ onPaste }: { onPaste: (text: string) => void }) {
  const { t } = useTranslation();
  return (
    <button
      type="button"
      className="nft-paste"
      onClick={() => {
        // Without permission the user still can paste with the keyboard.
        navigator.clipboard.readText().then((text) => onPaste(text.trim()), () => undefined);
      }}
    >
      {t("common.paste")}
    </button>
  );
}
