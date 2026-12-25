// src/popup/hooks/useAutoLock.ts
//
// Locks the wallet after the time chosen in Security Center. The popup, the side
// panel and the full page each keep their own unlocked copy, so each one watches
// its own activity.

import { useEffect, useRef } from "react";
import { autoLockService } from "../../core/security/auto-lock.service";
import { DEFAULT_WALLET_SETTINGS } from "../../core/storage/storage.types";

// Chrome slows timers down in hidden tabs and stops them while the computer
// sleeps, so the clock is also checked when the page is seen or touched again.
const CHECK_INTERVAL_MS = 5_000;
const ACTIVITY_EVENTS = ["pointerdown", "pointermove", "keydown", "wheel"] as const;

// Screens that are signing or sending right now.
let holds = 0;

/** Keep the wallet unlocked while `busy`: a send in progress must not lose its screen. */
export function useAutoLockHold(busy: boolean): void {
  useEffect(() => {
    if (!busy) return;
    holds += 1;
    return () => {
      holds -= 1;
      // The countdown starts when the operation ends.
      autoLockService.markActivity();
    };
  }, [busy]);
}

function toMinutes(value: unknown): number {
  return typeof value === "number" && Number.isInteger(value) && value > 0
    ? value
    : DEFAULT_WALLET_SETTINGS.autoLockMinutes;
}

export function useAutoLock(input: {
  unlocked: boolean;
  autoLockMinutes: number | undefined;
  onLock: () => void;
}): void {
  const { unlocked, autoLockMinutes } = input;
  const minutesRef = useRef(toMinutes(autoLockMinutes));
  const onLockRef = useRef(input.onLock);

  useEffect(() => {
    onLockRef.current = input.onLock;
  });

  useEffect(() => {
    minutesRef.current = toMinutes(autoLockMinutes);
  }, [autoLockMinutes]);

  // Security Center, here or in another window, writes the setting to storage.
  useEffect(() => {
    const onChanged = globalThis.chrome?.storage?.onChanged;
    if (!onChanged) return;
    const listener = (changes: Record<string, chrome.storage.StorageChange>, area: string) => {
      const next = changes["walletState"]?.newValue as
        | { settings?: { autoLockMinutes?: unknown } }
        | undefined;
      if (area === "local" && next?.settings) {
        minutesRef.current = toMinutes(next.settings.autoLockMinutes);
      }
    };
    onChanged.addListener(listener);
    return () => onChanged.removeListener(listener);
  }, []);

  useEffect(() => {
    if (!unlocked) return;
    autoLockService.unlock();

    const lockIfIdle = (): boolean => {
      if (holds > 0) return false;
      if (!autoLockService.shouldAutoLock({ autoLockMinutes: minutesRef.current })) return false;
      autoLockService.lock();
      onLockRef.current();
      return true;
    };
    // Coming back after the time is up locks; it must not count as activity.
    const onActivity = () => {
      if (!lockIfIdle()) autoLockService.markActivity();
    };

    const timer = window.setInterval(lockIfIdle, CHECK_INTERVAL_MS);
    for (const event of ACTIVITY_EVENTS) {
      window.addEventListener(event, onActivity, { capture: true, passive: true });
    }
    window.addEventListener("focus", lockIfIdle);
    document.addEventListener("visibilitychange", lockIfIdle);

    return () => {
      window.clearInterval(timer);
      for (const event of ACTIVITY_EVENTS) {
        window.removeEventListener(event, onActivity, { capture: true });
      }
      window.removeEventListener("focus", lockIfIdle);
      document.removeEventListener("visibilitychange", lockIfIdle);
      autoLockService.reset();
    };
  }, [unlocked]);
}
