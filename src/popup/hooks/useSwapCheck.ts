// src/popup/hooks/useSwapCheck.ts

import { useEffect, useState } from "react";
import { checkSwap } from "../../core/swap/swap-control.service";
import type { SwapCheck, SwapToCheck } from "../../core/swap/swap-check";

/**
 * Runs the swap on screen without sending it. `check` is null while the answer
 * is on its way. Pass null when there is nothing to run: the last answer stays.
 */
export function useSwapCheck(swap: SwapToCheck | null): {
  check: SwapCheck | null;
  checkAgain: () => void;
} {
  const [check, setCheck] = useState<SwapCheck | null>(null);
  const [attempt, setAttempt] = useState(0);
  // The swap itself decides when to run again, not the object identity.
  const key = swap ? JSON.stringify(swap) : null;

  useEffect(() => {
    if (key === null) return;
    let cancelled = false;
    setCheck(null);
    void checkSwap(JSON.parse(key) as SwapToCheck).then((answer) => {
      if (!cancelled) setCheck(answer);
    });
    return () => {
      cancelled = true;
    };
  }, [key, attempt]);

  return { check, checkAgain: () => setAttempt((n) => n + 1) };
}
