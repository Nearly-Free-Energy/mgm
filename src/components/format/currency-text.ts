// The currency primitive's string helpers, with no React: <Currency>
// (currency.tsx) renders through them and re-exports them, and server code
// that should not load React, such as the public payment pages
// (src/lib/public-html), imports them from here. currency.tsx has the
// contract.

const cache = new Map<string, Intl.NumberFormat>();
function getNF(locale: string, opts: Intl.NumberFormatOptions): Intl.NumberFormat {
  const key = `${locale}|${JSON.stringify(opts)}`;
  let nf = cache.get(key);
  if (!nf) {
    nf = new Intl.NumberFormat(locale, opts);
    cache.set(key, nf);
  }
  return nf;
}

/** Pure string formatter — no React context. Pass locale/currency from useLocale(). */
export function formatCurrency(
  value: number | null,
  locale: string,
  currency: string,
  opts: {
    bareNumber?: boolean;
    maxFractionDigits?: number;
    minFractionDigits?: number;
  } = {},
): string {
  if (value == null) return "—";
  let nfOpts: Intl.NumberFormatOptions;
  if (opts.bareNumber) {
    nfOpts = { style: "decimal", maximumFractionDigits: 0, minimumFractionDigits: 0 };
  } else {
    nfOpts = { style: "currency", currency };
    if (opts.maxFractionDigits !== undefined) nfOpts.maximumFractionDigits = opts.maxFractionDigits;
    if (opts.minFractionDigits !== undefined) nfOpts.minimumFractionDigits = opts.minFractionDigits;
  }
  return getNF(locale, nfOpts).format(value);
}

/**
 * How many fraction digits a currency's minor unit has (ISO 4217, as Intl
 * reports it): UGX 0, USD 2.
 */
export function currencyFractionDigits(currency: string): number {
  return getNF("en", { style: "currency", currency }).resolvedOptions().maximumFractionDigits ?? 0;
}

/**
 * Pure string formatter for unit rates (e.g. UGX/kWh tariff rate).
 *
 * Unlike `formatCurrency`, rates are NOT subject to a currency's minor-unit
 * convention — a tariff rate of 756.20 needs to display as "756.20" even
 * when the currency (UGX) renders amounts as integers. Defaults
 * (minDigits=2, maxDigits=4) preserve typical tariff precision while
 * trimming runaway decimals in stored values.
 */
export function formatRate(
  value: number | null,
  locale: string,
  opts: { minDigits?: number; maxDigits?: number } = {},
): string {
  if (value == null) return "—";
  const minDigits = opts.minDigits ?? 2;
  const maxDigits = opts.maxDigits ?? 4;
  return getNF(locale, {
    style: "decimal",
    minimumFractionDigits: minDigits,
    maximumFractionDigits: maxDigits,
  }).format(value);
}
