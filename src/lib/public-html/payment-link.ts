/**
 * The pages a tenant sees from a bill's payment link: the
 * `/api/billing-line-items/<id>/pay` link and its short `/p/<slug>` form.
 * The link first shows the bill with a Pay button (renderPayPage), and
 * shows a notice instead when it cannot take them to checkout. The routes
 * choose the status and any extra header, such as Retry-After; this module
 * renders the page in the request's language and adds the frame's headers,
 * Content-Language and Vary.
 */
import type { NextResponse } from "next/server";
import { formatCurrency } from "@/components/format/currency-text";
import { PUBLIC_COPY, pickPublicLanguage, type PublicCopy, type PublicLanguage } from "./copy";
import { publicHtmlResponse, renderPublicPage } from "./page";

/** What the pay page shows: nothing about the tenant, unit or organization. */
export interface PayPageBill {
  amount: number;
  /** ISO 4217. */
  currency: string;
  /** The period as the checkout describes it to the provider. */
  periodLabel: string;
}

export interface PayPage {
  bill: PayPageBill;
  /** The path the Pay button posts to: the link itself. */
  payPath: string;
}

/**
 * The bill and its Pay button. The amount is formatted as the app's
 * currency primitive formats it, in the page's language.
 */
export function renderPayPage(lang: PublicLanguage, page: PayPage): string {
  const copy = PUBLIC_COPY[lang].payPage;
  return renderPublicPage({
    lang,
    title: copy.heading,
    heading: copy.heading,
    paragraphs: [copy.bill.replace("{period}", page.bill.periodLabel)],
    figure: formatCurrency(page.bill.amount, lang, page.bill.currency),
    form: { action: page.payPath, label: copy.pay },
  });
}

/**
 * 200 with the pay page in the language the request's Accept-Language
 * picks. Its form may post to this site and the answer send the browser on
 * to one of `checkoutOrigins` (formPageSecurityHeaders).
 */
export function payPageResponse(
  acceptLanguage: string | null,
  page: PayPage,
  checkoutOrigins: readonly string[],
): NextResponse {
  const lang = pickPublicLanguage(acceptLanguage);
  return publicHtmlResponse(
    200,
    renderPayPage(lang, page),
    { "Content-Language": lang, Vary: "Accept-Language" },
    { formTargets: checkoutOrigins },
  );
}

type Notices = PublicCopy["paymentLink"];

/** A notice that is a heading and one sentence, with nothing to fill in. */
export type PaymentLinkNotice = Exclude<keyof Notices, "tooManyTries">;

export type PaymentLinkPage =
  | { notice: PaymentLinkNotice }
  | {
      notice: "tooManyTries";
      /** Whole seconds, the same number the response sends as Retry-After. */
      retryAfterSeconds: number;
      /** The link the tenant opened, so Try again opens it once more. */
      tryAgainHref: string;
    };

/**
 * A wait as a whole number of seconds, at least 1, so it is a valid
 * Retry-After and never reads "0 seconds". `fallback` stands in when there
 * is no finite wait.
 */
export function wholeSecondsToWait(seconds: number | undefined, fallback: number): number {
  const wait = seconds !== undefined && Number.isFinite(seconds) ? seconds : fallback;
  return Math.max(1, Math.ceil(wait));
}

export function renderPaymentLinkPage(lang: PublicLanguage, page: PaymentLinkPage): string {
  const copy: Notices = PUBLIC_COPY[lang].paymentLink;
  if (page.notice === "tooManyTries") {
    const { heading, body, tryAgain } = copy.tooManyTries;
    const seconds = wholeSecondsToWait(page.retryAfterSeconds, 1);
    const sentence = body[new Intl.PluralRules(lang).select(seconds)] ?? body.other;
    return renderPublicPage({
      lang,
      title: heading,
      heading,
      paragraphs: [sentence.replace("{seconds}", String(seconds))],
      actions: [{ href: page.tryAgainHref, label: tryAgain }],
    });
  }
  const { heading, body } = copy[page.notice];
  return renderPublicPage({ lang, title: heading, heading, paragraphs: [body] });
}

/**
 * `status` with the page in the language the request's Accept-Language
 * picks. `headers` adds to the page's headers (publicHtmlResponse) and
 * cannot replace them.
 */
export function paymentLinkResponse(
  status: number,
  acceptLanguage: string | null,
  page: PaymentLinkPage,
  headers: Readonly<Record<string, string>> = {},
): NextResponse {
  const lang = pickPublicLanguage(acceptLanguage);
  return publicHtmlResponse(status, renderPaymentLinkPage(lang, page), {
    ...headers,
    "Content-Language": lang,
    Vary: "Accept-Language",
  });
}
