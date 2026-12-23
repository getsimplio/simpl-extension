import { useSyncExternalStore } from "react";

// Same width as the split Home layout in ui/styles/fullscreen.css.
const wideQuery = window.matchMedia("(min-width: 1200px)");

function subscribe(onChange: () => void) {
  wideQuery.addEventListener("change", onChange);
  return () => wideQuery.removeEventListener("change", onChange);
}

/** True in a full-page tab wide enough to show assets and history together. */
export function useWideFullPage(): boolean {
  const wide = useSyncExternalStore(subscribe, () => wideQuery.matches);
  return wide && document.documentElement.dataset.simpleSurface === "fullscreen";
}
