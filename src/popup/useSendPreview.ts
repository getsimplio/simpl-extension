// src/popup/useSendPreview.ts
//
// Checks a Solana token / TON jetton transfer while the user reviews it and
// returns its real costs. Other assets need no check here: `required` is false.

import { useEffect, useState } from "react";
import type { WalletAssetBalance } from "../core/tokens/token-balance.service";
import type { SendPreview } from "../core/wallet/wallet.types";
import { walletService } from "../core/wallet/wallet.service";

export function useSendPreview(input: {
  active: boolean;
  asset: WalletAssetBalance;
  toAddress: string;
  amount: string;
  comment: string;
}): { required: boolean; preview: SendPreview | null; error: unknown } {
  const { active, asset, toAddress, amount, comment } = input;
  const required = asset.type === "spl" || asset.type === "jetton";
  const [preview, setPreview] = useState<SendPreview | null>(null);
  const [error, setError] = useState<unknown>(null);

  useEffect(() => {
    setPreview(null);
    setError(null);
    if (!active || !required) return;

    let current = true;
    walletService
      .previewSelectedSend({ asset, toAddress, amount, comment })
      .then((result) => {
        if (current) setPreview(result);
      })
      .catch((reason: unknown) => {
        if (current) setError(reason);
      });
    return () => {
      current = false;
    };
  }, [active, required, asset.id, toAddress, amount, comment]);

  return { required, preview, error };
}
