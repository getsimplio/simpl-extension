import assert from "node:assert/strict";
import { test } from "node:test";
import { addressFromQr } from "../../../src/core/platform/native-app";
import { createFetch } from "../src/http";
import { isSecret } from "../src/phone";
import { createStorage } from "../src/storage";

function memoryFile(text: string | null) {
  return {
    text,
    fail: false,
    async read() {
      return this.text;
    },
    async write(next: string) {
      if (this.fail) throw new Error("failed");
      this.text = next;
    },
  };
}

test("storage keeps values over a restart and reports changes", async () => {
  const file = memoryFile(null);
  const storage = await createStorage(file);
  const seen: unknown[] = [];
  storage.onChanged.addListener((changes, area) => seen.push([changes, area]));
  await Promise.all([storage.local.set({ a: 1 }), storage.local.set({ b: { c: 2 } })]);
  await storage.local.remove("a");
  assert.deepEqual(await (await createStorage(file)).local.get(null), { b: { c: 2 } });
  assert.equal(seen.length, 3);
  assert.deepEqual(seen[2], [{ a: { oldValue: 1, newValue: undefined } }, "local"]);
  assert.deepEqual(await storage.local.get(["b", "none"]), { b: { c: 2 } });
  await new Promise<void>((resolve) => void storage.local.get("b", () => resolve()));
});

test("storage refuses to start over unreadable data", async () => {
  await assert.rejects(createStorage(memoryFile("{broken")));
  await assert.rejects(
    createStorage({ read: () => Promise.reject(new Error("failed")), write: async () => undefined }),
  );
});

test("a failed save is reported and not kept in memory", async () => {
  const file = memoryFile('{"vault":"old"}');
  const storage = await createStorage(file);
  file.fail = true;
  await assert.rejects(storage.local.set({ vault: "new" }));
  assert.deepEqual(await storage.local.get("vault"), { vault: "old" });
  file.fail = false;
  await storage.local.set({ vault: "newer" });
  assert.equal(file.text, '{"vault":"newer"}');
});

test("QR codes give the recipient's address", () => {
  const evm = "0x20fC9EA2641EeEb91894dB2A734F08b3b869d791";
  const cases: [string, string][] = [
    [` ${evm}\n`, evm],
    [`ethereum:${evm}@8453?value=1`, evm],
    [`ethereum:pay-${evm}`, evm],
    [`ethereum:0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913@8453/transfer?address=${evm}&uint256=1`, evm],
    ["bitcoin:bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq?amount=0.1", "bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq"],
    ["solana:B965YJsbMwiEdS9wi42kEsW5gteTfVymbJ8nhzxxVnbr?spl-token=x", "B965YJsbMwiEdS9wi42kEsW5gteTfVymbJ8nhzxxVnbr"],
    ["ton://transfer/UQabc_-1?amount=5", "UQabc_-1"],
    ["https://example.com/x", "https://example.com/x"],
  ];
  for (const [code, address] of cases) assert.equal(addressFromQr(code), address);
});

test("only phrases and keys count as secrets", () => {
  const phrase = "test test test test test test test test test test test junk";
  for (const secret of [phrase, "ab".repeat(32), "a".repeat(88)]) assert.equal(isSecret(secret), true);
  for (const open of [
    "0x20fC9EA2641EeEb91894dB2A734F08b3b869d791",
    "TSNiExZXvJFNthfRFdda8sXcCKoZAfr5nm",
    "B965YJsbMwiEdS9wi42kEsW5gteTfVymbJ8nhzxxVnbr",
  ]) assert.equal(isSecret(open), false);
});

test("only simpl API requests go through the native side", async () => {
  const sent: Record<string, unknown>[] = [];
  Object.assign(globalThis, {
    location: { href: "simpl://localhost/index.html" },
    webkit: {
      messageHandlers: {
        simpl: {
          async postMessage(message: Record<string, unknown>) {
            sent.push(message);
            return { status: 404, headers: { "content-type": "application/json" }, body: btoa('{"ok":false}') };
          },
        },
      },
    },
  });
  const direct: string[] = [];
  const fetch = createFetch(async (input) => {
    direct.push(String(input));
    return new Response("direct");
  });
  const response = await fetch("https://api.getsimpl.io/v1/x?y=1", { method: "post", body: "{}", headers: { A: "b" } });
  assert.equal(response.status, 404);
  assert.deepEqual(await response.json(), { ok: false });
  assert.deepEqual(sent, [
    { op: "http", url: "https://api.getsimpl.io/v1/x?y=1", method: "POST", headers: { a: "b" }, body: "{}" },
  ]);
  await fetch("https://api.getsimpl.io.evil.example/");
  assert.deepEqual(direct, ["https://api.getsimpl.io.evil.example/"]);
  await assert.rejects(fetch("https://api.getsimpl.io/", { signal: AbortSignal.abort() }), { name: "AbortError" });
});
