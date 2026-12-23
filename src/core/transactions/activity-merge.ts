// src/core/transactions/activity-merge.ts
//
// Joins what the wallet recorded itself with what the network reports.
//
// The wallet's own row wins for the same transaction: it knows the recipient,
// and that a transfer was a swap. The network only settles its status. One
// transaction can carry several transfers, so ids are made unique here.

import type { TransactionHistoryItem } from "./transaction-history.service";

// Whether the wallet's own row already tells what the live row says.
function covers(
  local: TransactionHistoryItem,
  live: TransactionHistoryItem,
): boolean {
  return (
    local.direction === "swap" ||
    local.direction === "bridge" ||
    local.direction === live.direction
  );
}

export function mergeActivity(
  local: TransactionHistoryItem[],
  live: TransactionHistoryItem[],
): TransactionHistoryItem[] {
  const localById = new Map(local.map((item) => [item.id, item]));
  const liveById = new Map(live.map((item) => [item.id, item]));
  const used = new Set(localById.keys());

  const settledLocal = local.map((item) => {
    const status = liveById.get(item.id)?.status;
    // Only a waiting row is settled: a known failure stands. Bridge rows follow
    // the other network too and settle on their own.
    return item.status === "submitted" &&
      item.direction !== "bridge" &&
      status
      ? { ...item, status }
      : item;
  });

  const extra: TransactionHistoryItem[] = [];
  for (const item of live) {
    const own = localById.get(item.id);
    if (own && covers(own, item)) continue;
    let id = item.id;
    for (let n = 2; used.has(id); n += 1) id = `${item.id}:${n}`;
    used.add(id);
    extra.push(id === item.id ? item : { ...item, id });
  }

  return [...settledLocal, ...extra].sort(
    (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime(),
  );
}
