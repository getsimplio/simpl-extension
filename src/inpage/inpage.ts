// src/inpage/inpage.ts
// Runs in the page's MAIN world (declared via manifest content_scripts world: "MAIN").
// ZERO runtime imports — must compile to a flat classic script with no import/export.
// Wrapped in IIFE to avoid polluting the page's global scope.

(function () {
  "use strict";

  // Guard: don't inject twice (e.g. in multi-frame pages).
  if ((window as unknown as Record<string, unknown>)["__simplInjected"]) return;
  (window as unknown as Record<string, unknown>)["__simplInjected"] = true;

  const SIMPL_REQ = "SIMPL_PROVIDER_REQUEST";
  const SIMPL_RES = "SIMPL_PROVIDER_RESPONSE";
  const SIMPL_EVT = "SIMPL_PROVIDER_EVENT";

  type RpcError = { code: number; message: string };
  type EthHandler = (...args: unknown[]) => void;
  type RequestArgs = { method: string; params?: readonly unknown[] | unknown[] };

  interface SimplProvider {
    isMetaMask: boolean;
    isSimpl: boolean;
    request(args: RequestArgs): Promise<unknown>;
    on(event: string, handler: EthHandler): SimplProvider;
    removeListener(event: string, handler: EthHandler): SimplProvider;
    off(event: string, handler: EthHandler): SimplProvider;
    sendAsync(
      payload: { id?: number; method: string; params?: unknown[] },
      cb: (err: Error | null, res: unknown) => void,
    ): void;
  }

  const pending = new Map<
    string,
    { resolve: (v: unknown) => void; reject: (e: Error) => void }
  >();

  const listeners = new Map<string, Set<EthHandler>>();

  let idCounter = 0;
  function nextId(): string {
    idCounter += 1;
    return `simpl-${Date.now().toString(36)}-${idCounter.toString(36)}`;
  }

  window.addEventListener("message", (ev: MessageEvent) => {
    if (ev.source !== window) return;
    const d = ev.data as Record<string, unknown> | null;
    if (!d || typeof d !== "object") return;

    if (d["type"] === SIMPL_RES) {
      const id = d["id"] as string;
      const entry = pending.get(id);
      if (!entry) return;
      pending.delete(id);

      if (d["error"]) {
        const e = d["error"] as Partial<RpcError>;
        const err = new Error(e.message ?? "Request failed");
        (err as unknown as Record<string, unknown>)["code"] = e.code ?? -32603;
        entry.reject(err);
      } else {
        entry.resolve(d["result"]);
      }
      return;
    }

    if (d["type"] === SIMPL_EVT) {
      const eventName = d["event"] as string;
      const eventData = d["data"];

      // TRON-namespace events drive the TronLink-compatible provider. The
      // background only signals that the connection/account changed; we
      // re-hydrate window.tronWeb, which emits to the dApp's TRON listeners.
      if (d["namespace"] === "tron") {
        if (eventName === "disconnect") {
          setTronAccount(null, null);
        } else {
          hydrateTron();
        }
        return;
      }

      if (d["namespace"] === "ton") {
        if (eventName === "disconnect") emitTonDisconnect();
        return;
      }

      listeners.get(eventName)?.forEach((h) => {
        try {
          h(eventData);
        } catch {
          // Swallow handler errors to keep other handlers running.
        }
      });
    }
  });

  // "solana_*" and "ton_*" methods are tagged so the background sends them to
  // their own handlers; everything else on this provider is EVM.
  function sendRpcRequest(method: string, params: unknown[]): Promise<unknown> {
    const prefix = String(method).split("_")[0];
    const namespace = prefix === "solana" || prefix === "ton" ? prefix : undefined;
    return new Promise((resolve, reject) => {
      const id = nextId();
      pending.set(id, { resolve, reject });
      window.postMessage({ type: SIMPL_REQ, id, method, params, namespace }, "*");
    });
  }

  const provider: SimplProvider = {
    isMetaMask: false,
    isSimpl: true,

    request(args: RequestArgs): Promise<unknown> {
      const { method, params = [] } = args;
      return sendRpcRequest(method, Array.from(params));
    },

    on(event: string, handler: EthHandler): SimplProvider {
      if (!listeners.has(event)) listeners.set(event, new Set());
      listeners.get(event)!.add(handler);
      return provider;
    },

    removeListener(event: string, handler: EthHandler): SimplProvider {
      listeners.get(event)?.delete(handler);
      return provider;
    },

    off(event: string, handler: EthHandler): SimplProvider {
      return provider.removeListener(event, handler);
    },

    sendAsync(
      payload: { id?: number; method: string; params?: unknown[] },
      cb: (err: Error | null, res: unknown) => void,
    ): void {
      provider
        .request({ method: payload.method, params: payload.params })
        .then((result: unknown) => {
          cb(null, { jsonrpc: "2.0", id: payload.id, result });
        })
        .catch((err: unknown) => {
          cb(err instanceof Error ? err : new Error(String(err)), null);
        });
    },
  };

  // Always expose SIMPL on a dedicated namespace.
  // Set window.ethereum only if no other wallet has claimed it.
  const win = window as unknown as Record<string, unknown>;
  win["simplEthereum"] = provider;
  // Dedicated, unambiguous namespace that first-party surfaces (e.g. the SIMPL
  // dashboard) detect without competing with other wallets on window.ethereum.
  win["simpl"] = provider;

  if (!win["ethereum"]) {
    win["ethereum"] = provider;
  }

  // ─────────────────── TRON provider (TronLink-compatible) ────────────────────
  // Exposes window.tron, window.tronLink and window.tronWeb so TRON dApps
  // (e.g. tronscan.org) detect SIMPL as a TRON wallet. All requests are tagged
  // namespace "tron" so they route to the TRON handler in the background and
  // never collide with the EVM provider. Accounts are ALWAYS TRON base58 (T…) —
  // never EVM 0x addresses. No key material ever lives in this script.
  const TRON_CHAIN_ID = "0x2b6653dc";
  const TRON_HOST = "https://api.trongrid.io";

  const tronListeners = new Map<string, Set<EthHandler>>();

  function emitTron(event: string, data: unknown): void {
    tronListeners.get(event)?.forEach((h) => {
      try {
        h(data);
      } catch {
        // Keep other handlers running.
      }
    });
  }

  function sendTronRpc(method: string, params: unknown[]): Promise<unknown> {
    return new Promise((resolve, reject) => {
      const id = nextId();
      pending.set(id, { resolve, reject });
      window.postMessage(
        { type: SIMPL_REQ, id, method, params, namespace: "tron" },
        "*",
      );
    });
  }

  // Minimal window.tronWeb shim — just enough for dApp detection + signing.
  // trx.sign forwards to the wallet signing layer and returns the SIGNED tx;
  // it never broadcasts (the dApp decides) and never touches a private key.
  const tronWeb = {
    ready: false,
    fullNode: { host: TRON_HOST },
    solidityNode: { host: TRON_HOST },
    eventServer: { host: TRON_HOST },
    defaultAddress: {
      base58: false as string | false,
      hex: false as string | false,
      name: false as string | false,
      type: 0,
    },
    trx: {
      sign(transaction: unknown): Promise<unknown> {
        return sendTronRpc("tron_signTransaction", [transaction]);
      },
    },
  };

  const tron = {
    isSimpl: true,
    isTronLink: true,
    ready: false,
    chainId: TRON_CHAIN_ID,
    selectedAddress: null as string | null,
    tronWeb,

    request(args: RequestArgs): Promise<unknown> {
      const { method, params = [] } = args;
      const result = sendTronRpc(method, Array.from(params));
      // Refresh window.tronWeb after any account-returning call.
      if (/requestAccounts|tron_accounts/i.test(method)) {
        result.then(() => hydrateTron()).catch(() => {});
      }
      return result;
    },

    on(event: string, handler: EthHandler) {
      if (!tronListeners.has(event)) tronListeners.set(event, new Set());
      tronListeners.get(event)!.add(handler);
      return tron;
    },

    removeListener(event: string, handler: EthHandler) {
      tronListeners.get(event)?.delete(handler);
      return tron;
    },

    off(event: string, handler: EthHandler) {
      return tron.removeListener(event, handler);
    },
  };

  // Apply (or clear) the connected TRON account and emit lifecycle events to the
  // dApp's listeners on transition.
  function setTronAccount(base58: string | null, hex: string | null): void {
    const wasConnected = tron.selectedAddress !== null;
    const prevAddress = tron.selectedAddress;

    if (base58) {
      tron.ready = true;
      tron.selectedAddress = base58;
      tronWeb.ready = true;
      tronWeb.defaultAddress.base58 = base58;
      tronWeb.defaultAddress.hex = hex || false;
    } else {
      tron.ready = false;
      tron.selectedAddress = null;
      tronWeb.ready = false;
      tronWeb.defaultAddress.base58 = false;
      tronWeb.defaultAddress.hex = false;
    }

    if (!wasConnected && tron.selectedAddress) {
      emitTron("connect", { chainId: TRON_CHAIN_ID });
    }
    if (prevAddress !== tron.selectedAddress) {
      emitTron("accountsChanged", tron.selectedAddress ? [tron.selectedAddress] : []);
    }
    if (wasConnected && !tron.selectedAddress) {
      emitTron("disconnect", {});
    }
  }

  // Pull the current TRON account from the background (silent — no popup). When
  // connected, populates window.tronWeb so the dApp can detect the wallet.
  function hydrateTron(): void {
    sendTronRpc("tron_getAccount", [])
      .then((res) => {
        const r = res as { base58?: string; hex?: string } | null;
        if (r && typeof r.base58 === "string") {
          setTronAccount(r.base58, typeof r.hex === "string" ? r.hex : null);
        }
        tronDebugLog("hydrated");
      })
      .catch(() => {
        // Not connected or wallet locked — leave window.tronWeb un-hydrated.
      });
  }

  // Dev-only diagnostics. Opt in by running `localStorage.SIMPL_TRON_DEBUG = "1"`
  // on the page, then reload. NEVER logs private keys, mnemonic, signed tx, or
  // decrypted wallet — only provider presence + the PUBLIC address and chain id.
  function tronDebugEnabled(): boolean {
    try {
      return window.localStorage.getItem("SIMPL_TRON_DEBUG") === "1";
    } catch {
      return false;
    }
  }

  function tronDebugLog(stage: string): void {
    if (!tronDebugEnabled()) return;
    try {
      console.log("[SIMPL TRON]", stage, {
        tron: typeof win["tron"] !== "undefined",
        tronWeb: typeof win["tronWeb"] !== "undefined",
        tronLink: typeof win["tronLink"] !== "undefined",
        selectedAddress: tron.selectedAddress,
        chainId: tron.chainId,
      });
    } catch {
      // Diagnostics must never throw.
    }
  }

  win["tron"] = tron;
  if (!win["tronLink"]) win["tronLink"] = tron;
  if (!win["tronWeb"]) win["tronWeb"] = tronWeb;

  tronDebugLog("injected");

  // Hydrate on load so an already-connected dApp detects SIMPL immediately.
  hydrateTron();

  // ─────────────────── Solana Wallet Standard ─────────────────────────────────
  // Solana sites find wallets through the Wallet Standard registration events,
  // not through window.simpl. This wallet connects and signs; the site itself
  // broadcasts. Every signature opens its own approval window.
  type SolanaAccount = {
    address: string;
    publicKey: Uint8Array;
    chains: readonly string[];
    features: readonly string[];
  };
  const SOLANA_CHAINS = ["solana:mainnet"] as const;
  const SOLANA_FEATURES = ["solana:signTransaction"] as const;

  let solanaAccounts: readonly SolanaAccount[] = [];
  const solanaListeners = new Set<(change: { accounts: readonly SolanaAccount[] }) => void>();

  function base58ToBytes(text: string): Uint8Array {
    const alphabet = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
    const bytes: number[] = [];
    for (const char of text) {
      let carry = alphabet.indexOf(char);
      if (carry < 0) throw new Error("Invalid Solana address.");
      for (let i = 0; i < bytes.length; i += 1) {
        carry += bytes[i] * 58;
        bytes[i] = carry & 0xff;
        carry >>= 8;
      }
      while (carry > 0) {
        bytes.push(carry & 0xff);
        carry >>= 8;
      }
    }
    for (const char of text) {
      if (char !== "1") break;
      bytes.push(0);
    }
    return Uint8Array.from(bytes.reverse());
  }

  function setSolanaAccounts(addresses: unknown): readonly SolanaAccount[] {
    const next = Array.isArray(addresses)
      ? addresses.filter((a): a is string => typeof a === "string")
      : [];
    const unchanged =
      next.length === solanaAccounts.length &&
      next.every((address, i) => solanaAccounts[i].address === address);
    if (unchanged) return solanaAccounts;

    solanaAccounts = Object.freeze(
      next.map((address) =>
        Object.freeze({
          address,
          publicKey: base58ToBytes(address),
          chains: SOLANA_CHAINS,
          features: SOLANA_FEATURES,
        }),
      ),
    );
    solanaListeners.forEach((listener) => {
      try {
        listener({ accounts: solanaAccounts });
      } catch {
        // Keep other listeners running.
      }
    });
    return solanaAccounts;
  }

  async function signSolanaTransactions(
    ...inputs: { transaction: Uint8Array; account: { address: string }; chain?: string }[]
  ): Promise<{ signedTransaction: Uint8Array }[]> {
    // Refuse the whole batch before the first window opens.
    for (const input of inputs) {
      if (!solanaAccounts.some((a) => a.address === input.account.address)) {
        throw new Error("This Solana account is not connected.");
      }
      if (input.chain && input.chain !== "solana:mainnet") {
        throw new Error("SIMPL signs Solana mainnet transactions only.");
      }
    }
    const outputs: { signedTransaction: Uint8Array }[] = [];
    // One at a time: each transaction gets its own approval window.
    for (const input of inputs) {
      let binary = "";
      input.transaction.forEach((byte) => {
        binary += String.fromCharCode(byte);
      });
      const signed = String(await sendRpcRequest("solana_signTransaction", [btoa(binary)]));
      outputs.push({
        signedTransaction: Uint8Array.from(atob(signed), (char) => char.charCodeAt(0)),
      });
    }
    return outputs;
  }

  // EIP-6963: announce for multi-wallet dApps.
  const eip6963Info = {
    uuid: "b1a4c8d2-3f5e-4a7b-9c0d-1e2f3a4b5c6d",
    name: "SIMPL Wallet",
    icon: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAADAAAAAwCAYAAABXAvmHAAAFuklEQVR4AdRZb2xTVRT/vdf962uFCSowGQJGQOcUFHFoJNNEBfkgfhigHySCGB1BN8VpFBKjwEyELTIx+kGdkUgkBJQY0SiZHwxjIjqD00hQtqDTaYA517e2W9/1nJY2fe297Ws3x/rS03fvefec+/u9e3+99246FJfb7V7gdntqDcPzLlm7x+MVo2ncJ1kzYagxDGOeAiZkBIoNw9Os6642XdcaNE17kOx6VYL/y899kq0iDI2AdswwvDsBFCPhshHweDyLCXwHBya0u6BVwkMfVDM2xhgPJkaAHtwFaAepZQnG6BXBph0krIujEKMEioVAM3LkIqxvEVSDLKIBYvQGsZvCjlwwwlpCmmhgrDwCE4hRFVdyy8RawjtRNwxjETFiIlTPnQ9jJuy36VSozB3YdqRCaBW6EKiwu3OnRmtEBY/AnNyBnIR0Ls/98UnuYTpqy4I4WeXDZ3ebWDt70FE2lyaw5cYAulb048CdA1h2xZCTuPFMwElDx21evCGAl+YHMdkQuHWyhcaKADYTsHQJmhf58cS1g5hYBNxREsKuSj9Wz0pPfkQJlF8cwpPlyZ0+dFWyL57QPVOHcN/0ULwrXB51Ao03B8IdJ36dCWiJrli9QBfYpog7myIummDERuD+mYOomGRF89ru+7vybPX4ylM0YtO8It4VK+/vVMdFG40IAW+eQP18+dv/Nwjs6CiI9me7X25Y2FBODWzeSOVUn4b3To4SgU3zgrjEHek48fuF7wqgmkINNHUKXYkRkfr6I4UYEuqpF2mFyGYuWsnmPmuchUfnyEX6w1kdb/6UL01bOWUIS6clC5cbf3LahS//SP/2ue2wp9DOW/xwKbJUHy4ENA2JVx795jfRz2uin+sB4lRLb5/LTkzRtZNQYPmMQSxUCHf3L3n49ox8ftTS7/2McXLhNhzPx++mc1jOW8JOyu0S2EoLlt0bqbFwnz1Kbz9StX1PKrLwtEK4v/VreOW4XPC2JHGVrAlsnBtZbeNyxYpbvlcLdzsJ15DLAhu+LkTQ0mJ5nBSyIjDda6H6arlwf+7V8PqPcoQs3GWSFZeBtnS78PFpZ8Ll9lHLikDTwgDy5dMb6w4XwULyW0wl3EES7vpW+ZSLAlXdMybAu8TbabMlS7j31zwc+VvObB2NmEq4O2jEOvszhhKGkFEUC3fbgkA4MPHLHASeOSoXIAv3edJMYgzX/zQ1vEya4XI2lhGBuuvUwq0nED1+ebr6m4JQCbeOSA+EkqecUzLyHiXRLNyaMnrNkme8b2miaSB5hIpLQ1g+U344ae3Rsa9TLnhZLpnPMYFUwlXtW3QI8Eot6zhkISx42bNMfI4ILC0dgkq4H3W5lPuWx0i4s4uFFM9rNGIn+hx1L42POtNm4APHdoVwed9SR4tPNFn8fWKhwMYUwmXNxLfPtpyWwBo6l05VHDj410O1b+HtwkUFcljPfVOA/iFN/jBDb1oCKxQCZOG+2qEW4Eo6ocmwsHD3nFLHyWJS+dISCMmnMGrbUu9bLMlqbFGuGopLBSjTZ2kJbG0vAHccn/jDThe+6E69b9lMcfExXG6iEes4J1+p+Xk2lpbAIToZPdBShJ4BDUHasxyiTdcjX9Efb9L09vaJfDxO+5s+OvLyKv0BnQ82HVOIIk2uVI/TEuBg3iVeuceDCbu8uPdzN0yHKyeTKNntxWXve7GGSMumFecfjtEfd0XbcBJcyFghRJsOaO3I2UtrJwJWDhOw2nkK5SwBmkLt+sDAQBsVRlYHGI1LtDB2mkIQlhVaSV2eI8uVT6/PpzFmwQTg9/s7icTDuYJeCGsV0P8X4w0T4AINxz5ALBFCdHN9LFoEm1himuaBKL4YAXb4fL5PTdN3Df3jby/Xx5IR+HcIWxljjMdlI3D+wT+m2V9FU6qUrIpGpYEItVIC+Wn+fNBI3rgv7pP7ZgxkpabpW0199JLZPv8BAAD//6rS65oAAAAGSURBVAMA7eD7bIjZNy4AAAAASUVORK5CYII=",
    rdns: "com.simplwallet",
  };

  const solanaWallet = Object.freeze({
    version: "1.0.0",
    name: "SIMPL",
    icon: eip6963Info.icon,
    chains: SOLANA_CHAINS,
    get accounts() {
      return solanaAccounts;
    },
    features: Object.freeze({
      "standard:connect": {
        version: "1.0.0",
        connect: async (input?: { silent?: boolean }) => ({
          accounts: setSolanaAccounts(
            await sendRpcRequest(input?.silent ? "solana_accounts" : "solana_requestAccounts", []),
          ),
        }),
      },
      "standard:disconnect": {
        version: "1.0.0",
        disconnect: async () => {
          setSolanaAccounts([]);
        },
      },
      "standard:events": {
        version: "1.0.0",
        on: (event: string, listener: (change: { accounts: readonly SolanaAccount[] }) => void) => {
          if (event !== "change") return () => {};
          solanaListeners.add(listener);
          return () => {
            solanaListeners.delete(listener);
          };
        },
      },
      "solana:signTransaction": {
        version: "1.0.0",
        supportedTransactionVersions: ["legacy", 0],
        signTransaction: signSolanaTransactions,
      },
    }),
  });

  const registerSolanaWallet = (api: { register: (wallet: unknown) => void }) => {
    api.register(solanaWallet);
  };
  window.addEventListener("wallet-standard:app-ready", (event) => {
    registerSolanaWallet((event as CustomEvent).detail);
  });
  window.dispatchEvent(
    new CustomEvent("wallet-standard:register-wallet", { detail: registerSolanaWallet }),
  );

  // ─────────────────── TON Connect ────────────────────────────────────────────
  // TON sites find extension wallets by scanning window for an object with a
  // `tonconnect` bridge that describes itself in walletInfo. Requests that fail
  // are answered with an error object, not a rejected promise.
  // Spec: github.com/ton-blockchain/ton-connect/blob/main/spec/bridge.md
  const TON_PROTOCOL_VERSION = 2;
  const TON_FEATURES = Object.freeze([
    // Older sites look for the plain name.
    "SendTransaction",
    Object.freeze({ name: "SendTransaction", maxMessages: 4 }),
  ]);

  type TonError = { code: number; message: string };
  type TonWalletEvent = { event: string; id: number; payload: unknown };
  const tonConnectListeners = new Set<(event: TonWalletEvent) => void>();
  let tonEventId = Date.now();
  const tonEvent = (event: string, payload: unknown): TonWalletEvent => {
    tonEventId += 1;
    return { event, id: tonEventId, payload };
  };

  function emitTonDisconnect(): void {
    const event = tonEvent("disconnect", {});
    tonConnectListeners.forEach((listener) => {
      try {
        listener(event);
      } catch {
        // Keep other listeners running.
      }
    });
  }

  function toTonError(error: unknown): TonError {
    const { code, message } = error as Partial<TonError>;
    const known = [0, 1, 2, 3, 100, 300, 400];
    return {
      // 4001 is how the background reports a rejected window in every namespace.
      code: code === 4001 ? 300 : known.indexOf(code as number) >= 0 ? (code as number) : 0,
      message: message ?? "Unknown error.",
    };
  }

  const tonPlatform = /Mac/i.test(navigator.userAgent)
    ? "mac"
    : /Windows/i.test(navigator.userAgent)
      ? "windows"
      : /Linux/i.test(navigator.userAgent)
        ? "linux"
        : "browser";
  const tonDeviceInfo = Object.freeze({
    platform: tonPlatform,
    appName: "simpl",
    // Kept equal to the manifest by scripts/check-dapp-permissions.ts.
    appVersion: "0.1.1",
    maxProtocolVersion: TON_PROTOCOL_VERSION,
    features: TON_FEATURES,
  });

  async function tonConnectEvent(method: string, params: unknown[]): Promise<TonWalletEvent> {
    try {
      const items = await sendRpcRequest(method, params);
      return tonEvent("connect", { items, device: tonDeviceInfo });
    } catch (error) {
      return tonEvent("connect_error", toTonError(error));
    }
  }

  (provider as unknown as Record<string, unknown>)["tonconnect"] = Object.freeze({
    deviceInfo: tonDeviceInfo,
    walletInfo: Object.freeze({
      name: "SIMPL",
      app_name: "simpl",
      image: eip6963Info.icon,
      about_url: "https://getsimpl.io",
      platforms: Object.freeze(["chrome"]),
      features: TON_FEATURES,
    }),
    protocolVersion: TON_PROTOCOL_VERSION,
    isWalletBrowser: false,
    // For the SIMPL dashboard: the approval window names an NFT being bought.
    showsNftPurchases: true,

    async connect(protocolVersion: number, request: unknown): Promise<TonWalletEvent> {
      if (protocolVersion > TON_PROTOCOL_VERSION) {
        return tonEvent("connect_error", {
          code: 1,
          message: "This TON Connect version is not supported.",
        });
      }
      return tonConnectEvent("ton_connect", [request]);
    },

    restoreConnection(): Promise<TonWalletEvent> {
      return tonConnectEvent("ton_restoreConnection", []);
    },

    async disconnect(): Promise<void> {
      await sendRpcRequest("ton_disconnect", []);
    },

    async send(request: { method: string; params: unknown[]; id: string }): Promise<unknown> {
      const id = String(request.id);
      try {
        const result = await sendRpcRequest(
          `ton_${String(request.method)}`,
          Array.from(request.params ?? []),
        );
        return { result, id };
      } catch (error) {
        return { error: toTonError(error), id };
      }
    },

    listen(listener: (event: TonWalletEvent) => void): () => void {
      tonConnectListeners.add(listener);
      return () => {
        tonConnectListeners.delete(listener);
      };
    },
  });

  function announce(): void {
    window.dispatchEvent(
      new CustomEvent("eip6963:announceProvider", {
        detail: Object.freeze({ info: eip6963Info, provider }),
      }),
    );
  }

  window.addEventListener("eip6963:requestProvider", announce);
  announce();
})();
