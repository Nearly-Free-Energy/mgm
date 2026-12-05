// Currency — locale + currency-aware monetary formatter.
//
// Contract:
//   - Reads locale + currency from LocaleContext by default; both can be
//     overridden via props.
//   - Intl.NumberFormat is memoized per (locale, currency, opts) pair —
//     constructor allocation is expensive at table scale (3,960 cells).
//   - `maxFractionDigits` is OPTIONAL — Intl picks sensible defaults
//     (UGX = 0, USD = 2). Override only when the data calls for it.
//   - `bareNumber` — when true, renders just the decimal number with no
//     currency symbol (style: "decimal", 0 fraction digits). Switches the
//     formatter options; does NOT post-process the string. Use for URA
//     paste workflows where the cell value is digits only.
//   - className is composable via cn() so callers can override sizing/tone.
//
// String helpers (in currency-text.ts, re-exported here):
//   - `formatCurrency(value, locale, currency, opts?)` — pure function,
//     no React context. Reuses the same getNF() cache. Returns "—" for null.
//   - `formatRate(value, locale, opts?)` — pure function for unit-rate display
//     (tariff rates in UGX/kWh, etc.). DIFFERENT semantics from formatCurrency:
//     rates are unit-rate calculation factors decoupled from the currency's
//     minor-unit convention. Defaults: minDigits=2, maxDigits=4. No currency
//     parameter — the column header carries the unit. Returns "—" for null.
//   - `currencyFractionDigits(currency)` — the currency's minor-unit digits.

import * as React from "react";
import { cn } from "@/lib/utils";
import { formatCurrency } from "./currency-text";
import { useLocale } from "./locale-context";

// The string helpers live in currency-text.ts, which loads no React.
export { currencyFractionDigits, formatCurrency, formatRate } from "./currency-text";

export interface CurrencyProps extends React.HTMLAttributes<HTMLSpanElement> {
  value: number;
  /** Override the locale from LocaleContext. */
  locale?: string;
  /** Override the currency code from LocaleContext (e.g. "USD", "UGX"). */
  currency?: string;
  /** If unset, Intl picks the standard fraction count for the currency. */
  maxFractionDigits?: number;
  minFractionDigits?: number;
  /** When true, render just the decimal number — no currency symbol.
   *  Switches style to "decimal" with 0 fraction digits. Do NOT string-strip. */
  bareNumber?: boolean;
}

export function Currency({
  value,
  locale,
  currency,
  maxFractionDigits,
  minFractionDigits,
  bareNumber = false,
  className,
  ...props
}: CurrencyProps) {
  const ctx = useLocale();
  const lc = locale ?? ctx.locale;
  const cc = currency ?? ctx.currency;

  return (
    <span className={cn("tabular-nums", className)} {...props}>
      {formatCurrency(value, lc, cc, { bareNumber, maxFractionDigits, minFractionDigits })}
    </span>
  );
}
