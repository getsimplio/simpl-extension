// chrome.storage.local for the iPhone app, kept in a file by the native side.
import { callNative } from "../../../src/core/platform/native-app";

type Items = Record<string, unknown>;
type Change = { oldValue?: unknown; newValue?: unknown };
type Listener = (changes: Record<string, Change>, area: string) => void;

export type NativeFile = { read(): Promise<string | null>; write(text: string): Promise<void> };

export function nativeFile(name: "wallet" | "page"): NativeFile {
  return {
    read: () => callNative<string | null>("file.read", { name }),
    write: async (text) => {
      await callNative("file.write", { name, text });
    },
  };
}

/**
 * Throws when the stored file can't be read or parsed: the app must then stop, because
 * showing "create a wallet" over an unreadable one would destroy it.
 */
export async function createStorage(file: NativeFile) {
  const text = await file.read();
  let items = text === null ? {} : (JSON.parse(text) as Items);
  const listeners = new Set<Listener>();
  let queue: Promise<void> = Promise.resolve();

  // Writes go one after another, and memory changes only after the file did, so a
  // failed save is reported to the caller and never looks like a saved wallet.
  function commit(change: (current: Items) => Items): Promise<void> {
    const run = queue.then(async () => {
      const previous = items;
      const next = JSON.parse(JSON.stringify(change(previous))) as Items;
      await file.write(JSON.stringify(next));
      items = next;
      const changes: Record<string, Change> = {};
      for (const key of new Set([...Object.keys(previous), ...Object.keys(next)])) {
        if (JSON.stringify(previous[key]) !== JSON.stringify(next[key])) {
          changes[key] = { oldValue: previous[key], newValue: next[key] };
        }
      }
      if (Object.keys(changes).length > 0) {
        for (const listener of listeners) listener(changes, "local");
      }
    });
    queue = run.catch(() => undefined);
    return run;
  }

  function pick(keys?: string | string[] | Items | null): Items {
    if (keys == null) return structuredClone(items);
    const defaults: Items = typeof keys === "object" && !Array.isArray(keys) ? keys : {};
    const names = typeof keys === "string" ? [keys] : Array.isArray(keys) ? keys : Object.keys(keys);
    const result: Items = {};
    for (const name of names) {
      if (name in items) result[name] = structuredClone(items[name]);
      else if (name in defaults) result[name] = defaults[name];
    }
    return result;
  }

  // Chrome's API takes an optional callback, and some screens use it.
  function reply<T>(work: Promise<T>, callback?: (value: T) => void): Promise<T> {
    if (callback) void work.then(callback);
    return work;
  }

  return {
    local: {
      get: (keys?: string | string[] | Items | null, callback?: (value: Items) => void) =>
        reply(queue.then(() => pick(keys)), callback),
      set: (next: Items, callback?: () => void) =>
        reply(commit((current) => ({ ...current, ...next })), callback),
      remove: (keys: string | string[], callback?: () => void) =>
        reply(
          commit((current) => {
            const removed = new Set(typeof keys === "string" ? [keys] : keys);
            return Object.fromEntries(Object.entries(current).filter(([key]) => !removed.has(key)));
          }),
          callback,
        ),
      clear: (callback?: () => void) => reply(commit(() => ({})), callback),
    },
    onChanged: {
      addListener: (listener: Listener) => void listeners.add(listener),
      removeListener: (listener: Listener) => void listeners.delete(listener),
    },
  };
}

/**
 * iOS may clear a web view's localStorage when the phone runs out of space. History,
 * added tokens and preferences live there, so a copy is kept in a file.
 */
export async function keepLocalStorage(file: NativeFile): Promise<void> {
  if (localStorage.length === 0) {
    try {
      const saved = JSON.parse((await file.read()) ?? "{}") as Record<string, string>;
      for (const [key, value] of Object.entries(saved)) localStorage.setItem(key, value);
    } catch {
      // Only convenience data: the wallet itself is in the other file.
    }
  }

  let saved = "";
  const save = () => {
    const text = JSON.stringify({ ...localStorage });
    if (text === saved) return;
    file.write(text).then(
      () => {
        saved = text;
      },
      () => undefined,
    );
  };
  setInterval(save, 5_000);
  document.addEventListener("visibilitychange", save);
}
