// The simpl API answers only to the origins of its web apps, so the app's requests to
// it go through the native side. Everything else (network nodes) uses fetch as is.
import { callNative } from "../../../src/core/platform/native-app";

const API_ORIGIN = "https://api.getsimpl.io";

type NativeResponse = { status: number; headers: Record<string, string>; body: string };

export function createFetch(original: typeof fetch): typeof fetch {
  return async (input, init) => {
    const request = input instanceof Request ? input : null;
    const url = new URL(request ? request.url : String(input), location.href);
    if (url.origin !== API_ORIGIN) return original(input, init);

    const signal = init?.signal ?? request?.signal;
    signal?.throwIfAborted();
    const body = init?.body ?? (request && request.method !== "GET" ? await request.text() : undefined);
    if (body != null && typeof body !== "string") throw new TypeError("Only text can be sent to the simpl API");

    const response = await untilAborted(
      callNative<NativeResponse>("http", {
        url: url.href,
        method: (init?.method ?? request?.method ?? "GET").toUpperCase(),
        headers: Object.fromEntries(new Headers(init?.headers ?? request?.headers)),
        ...(body == null ? {} : { body }),
      }).catch((error: unknown) => {
        // What fetch throws without a connection.
        throw new TypeError("Failed to fetch", { cause: error });
      }),
      signal,
    );
    const empty = [204, 205, 304].includes(response.status);
    const bytes = Uint8Array.from(atob(response.body), (char) => char.charCodeAt(0));
    return new Response(empty ? null : bytes, { status: response.status, headers: response.headers });
  };
}

function untilAborted<T>(work: Promise<T>, signal: AbortSignal | null | undefined): Promise<T> {
  if (!signal) return work;
  return new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason);
    signal.addEventListener("abort", abort, { once: true });
    work.then(resolve, reject).finally(() => signal.removeEventListener("abort", abort));
  });
}
