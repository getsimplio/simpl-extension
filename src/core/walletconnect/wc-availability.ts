// WalletConnect needs a Reown project id at build time. A build without one
// leaves the whole feature out: vite.config.ts drops its pages, the "offscreen"
// permission and the WalletConnect hosts, and the UI hides the entry point.
//
// Written as a direct `import.meta.env` read so Vite can replace it.
export const WALLETCONNECT_AVAILABLE = Boolean(
  import.meta.env?.VITE_WALLETCONNECT_PROJECT_ID,
);
