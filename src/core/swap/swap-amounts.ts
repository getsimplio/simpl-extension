// src/core/swap/swap-amounts.ts
//
// How swap figures are written and compared before signing and in the history.
// Pure. Amounts are cut, never rounded up, so nobody is promised more than
// there is.

/** Costs of a swap in dollars. Null = not known. */
export type SwapCosts = {
  network: number | null;
  route: number | null;
  provider: number | null;
  simpl: number | null;
};

export const NO_COSTS: SwapCosts = { network: null, route: null, provider: null, simpl: null };

/** Base units → exact decimal string: ("1500000", 6) → "1.5". */
export function unitsToDecimal(value: bigint, decimals: number): string {
  const digits = value.toString().padStart(decimals + 1, "0");
  const whole = digits.slice(0, digits.length - decimals);
  const fraction = digits.slice(digits.length - decimals).replace(/0+$/, "");
  return fraction ? `${whole}.${fraction}` : whole;
}

/** "0.227912345" → "0.2279", "4097.412345" → "4,097.4123", "0.00001234567" → "0.00001234". */
export function shortAmount(value: string): string {
  const match = /^(\d+)(?:\.(\d+))?$/.exec(value);
  if (!match) return value;
  const [, whole, fraction = ""] = match;
  const firstSignificant = fraction.search(/[1-9]/);
  const keep = whole !== "0" || firstSignificant === -1 ? 4 : firstSignificant + 4;
  const cut = fraction.slice(0, keep).replace(/0+$/, "");
  const grouped = whole.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return cut ? `${grouped}.${cut}` : grouped;
}

export const shortUnits = (value: bigint, decimals: number): string =>
  shortAmount(unitsToDecimal(value, decimals));

/** A whole number of base units as the API and the providers write it, or null. */
export function toUnits(value: unknown): bigint | null {
  return typeof value === "string" && /^\d+$/.test(value) ? BigInt(value) : null;
}

export function formatUsd(value: number): string {
  if (value > 0 && value < 0.01) return "< $0.01";
  return `$${value.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

/** Dollar value of an amount, or null when there is no usable price. */
export function usdOf(value: bigint, decimals: number, price: number | null): number | null {
  if (price === null) return null;
  const usd = Number(unitsToDecimal(value, decimals)) * price;
  return Number.isFinite(usd) ? usd : null;
}

/** Everything paid for the swap, or null when a part that always exists is not known. */
export function totalCosts(costs: SwapCosts): number | null {
  if (costs.network === null || costs.simpl === null) return null;
  return costs.network + costs.simpl + (costs.route ?? 0) + (costs.provider ?? 0);
}
