import { useEffect, useState } from "react";
import { loadNftMedia } from "../../core/nft/nft-media";
import type { NftMedia, WalletNft } from "../../core/nft/nft.types";

/** The creator's description and picture. `enabled` keeps spam from loading. */
export function useNftMedia(
  nft: WalletNft,
  enabled = true,
): { media: NftMedia | null; loading: boolean } {
  const [state, setState] = useState({ media: nft.media, loading: enabled && !nft.media });

  useEffect(() => {
    if (!enabled || nft.media || !nft.metadataUri) {
      setState({ media: nft.media, loading: false });
      return;
    }
    let current = true;
    setState({ media: null, loading: true });
    void loadNftMedia(nft).then((media) => {
      if (current) setState({ media, loading: false });
    });
    return () => {
      current = false;
    };
  }, [nft, enabled]);

  return state;
}
