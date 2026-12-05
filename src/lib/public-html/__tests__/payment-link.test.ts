import { describe, expect, it } from "vitest";
import { PUBLIC_COPY } from "../copy";
import { escapeHtml, formPageSecurityHeaders, PUBLIC_PAGE_SECURITY_HEADERS } from "../page";
import {
  payPageResponse,
  paymentLinkResponse,
  renderPayPage,
  renderPaymentLinkPage,
  wholeSecondsToWait,
  type PaymentLinkNotice,
} from "../payment-link";

const NOTICES = Object.keys(PUBLIC_COPY.en.paymentLink).filter(
  (key): key is PaymentLinkNotice => key !== "tooManyTries",
);
const PAY_PATH = "/api/billing-line-items/33333333-3333-4333-8333-333333333333/pay";

describe("the pages a payment link shows instead of checkout", () => {
  it.each(NOTICES)("shows the %s notice as the title, heading and one sentence, with no link", (notice) => {
    const { heading, body } = PUBLIC_COPY.en.paymentLink[notice];
    const html = renderPaymentLinkPage("en", { notice });
    expect(html).toContain(`<title>${escapeHtml(heading)}</title>`);
    expect(html).toContain(`<main>\n<h1>${escapeHtml(heading)}</h1>\n<p>${escapeHtml(body)}</p>\n</main>`);
    expect(html).not.toContain("<a ");
    expect(Buffer.byteLength(html, "utf8")).toBeLessThanOrEqual(4096);
  });

  it("tells a tenant with online payment off to pay the operator the usual way", () => {
    const html = renderPaymentLinkPage("en", { notice: "onlinePaymentOff" });
    expect(html).toContain("<h1>Online payment isn&#39;t available</h1>");
    expect(html).toContain("Pay your operator the usual way, or contact them.");
  });

  it.each([
    [1, "Wait 1 second, then try again."],
    [2, "Wait 2 seconds, then try again."],
    [42, "Wait 42 seconds, then try again."],
    [60, "Wait 60 seconds, then try again."],
  ])("says to wait %i seconds and links Try again to the same link", (seconds, sentence) => {
    const html = renderPaymentLinkPage("en", {
      notice: "tooManyTries",
      retryAfterSeconds: seconds,
      tryAgainHref: PAY_PATH,
    });
    expect(html).toContain("<title>Too many tries</title>");
    expect(html).toContain("<h1>Too many tries</h1>");
    expect(html).toContain(`<p>Too many payment links were opened from your network. ${sentence}</p>`);
    expect(html).toContain(`<a class="btn" href="${PAY_PATH}">Try again</a>`);
    expect(html).not.toContain("{seconds}");
    expect(Buffer.byteLength(html, "utf8")).toBeLessThanOrEqual(4096);
  });

  it.each([
    [0, "Wait 1 second, then try again."],
    [0.2, "Wait 1 second, then try again."],
    [2.3, "Wait 3 seconds, then try again."],
    [-5, "Wait 1 second, then try again."],
  ])("words a wait of %s as whole seconds, at least 1", (seconds, sentence) => {
    const html = renderPaymentLinkPage("en", {
      notice: "tooManyTries",
      retryAfterSeconds: seconds,
      tryAgainHref: PAY_PATH,
    });
    expect(html).toContain(sentence);
  });

  it.each(["https://pay.example/checkout", "//evil.example", "/\\evil.example"])(
    "refuses a Try again link that leaves the site: %j",
    (tryAgainHref) => {
      expect(() =>
        renderPaymentLinkPage("en", { notice: "tooManyTries", retryAfterSeconds: 5, tryAgainHref }),
      ).toThrow(/path on this site/);
    },
  );
});

describe("the pay page", () => {
  const BILL = { amount: 4216800, currency: "UGX", periodLabel: "2026-10-01 – 2026-10-31" };
  const ORIGINS = ["https://pay.pesapal.com", "https://cybqa.pesapal.com"];

  it("shows the period, the amount with its currency, and a Pay button that posts to the link", () => {
    const html = renderPayPage("en", { bill: BILL, payPath: PAY_PATH });
    expect(html).toContain("<title>Pay your bill</title>");
    expect(html).toContain(
      "<main>\n<h1>Pay your bill</h1>\n<p>Utility bill for 2026-10-01 – 2026-10-31</p>\n" +
        '<p class="figure">UGX\u00a04,216,800</p>\n' +
        `<div class="actions"><form method="post" action="${PAY_PATH}"><button class="btn" type="submit">Pay</button></form></div>\n</main>`,
    );
    expect(html).not.toMatch(/<script|\son[a-z]+=|https?:\/\/|<link|src=|<a /i);
    expect(Buffer.byteLength(html, "utf8")).toBeLessThanOrEqual(4096);
  });

  it.each([
    [12.5, "USD", "$12.50"],
    [0, "UGX", "UGX\u00a00"],
    [1500.4, "KES", "KES\u00a01,500.40"],
  ])("formats %s %s as the currency primitive does: %s", (amount, currency, text) => {
    expect(renderPayPage("en", { bill: { ...BILL, amount, currency }, payPath: PAY_PATH })).toContain(
      `<p class="figure">${text}</p>`,
    );
  });

  it("escapes the period it is given", () => {
    const html = renderPayPage("en", { bill: { ...BILL, periodLabel: "<b>x</b>" }, payPath: PAY_PATH });
    expect(html).toContain("<p>Utility bill for &lt;b&gt;x&lt;/b&gt;</p>");
  });

  it.each(["https://pay.example/checkout", "//evil.example", "/\\evil.example"])(
    "refuses a Pay button that posts off the site: %j",
    (payPath) => {
      expect(() => renderPayPage("en", { bill: BILL, payPath })).toThrow(/post to a path on this site/);
    },
  );

  it("answers 200 with the page, its language, and the form's security headers", async () => {
    const res = payPageResponse("en-GB,en;q=0.9", { bill: BILL, payPath: PAY_PATH }, ORIGINS);
    expect(res.status).toBe(200);
    expect(await res.text()).toBe(renderPayPage("en", { bill: BILL, payPath: PAY_PATH }));
    expect(res.headers.get("content-type")).toBe("text/html; charset=utf-8");
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(res.headers.get("content-language")).toBe("en");
    expect(res.headers.get("vary")).toBe("Accept-Language");
    for (const [name, value] of Object.entries(formPageSecurityHeaders(ORIGINS))) {
      expect(res.headers.get(name), name).toBe(value);
    }
  });
});

describe("wholeSecondsToWait", () => {
  it.each([
    [42, 60, 42],
    [2.3, 60, 3],
    [0.001, 60, 1],
    [0, 60, 1],
    [-5, 60, 1],
    [undefined, 60, 60],
    [Number.NaN, 60, 60],
    [Number.POSITIVE_INFINITY, 60, 60],
    [undefined, 0, 1],
  ])("turns %s (fallback %s) into %s", (seconds, fallback, expected) => {
    const wait = wholeSecondsToWait(seconds, fallback);
    expect(wait).toBe(expected);
    expect(Number.isInteger(wait)).toBe(true);
  });
});

describe("paymentLinkResponse", () => {
  it("answers the status given with the page, the security headers, its language and Vary", async () => {
    const res = paymentLinkResponse(409, "en-GB,en;q=0.9", { notice: "onlinePaymentOff" });
    expect(res.status).toBe(409);
    expect(await res.text()).toBe(renderPaymentLinkPage("en", { notice: "onlinePaymentOff" }));
    expect(res.headers.get("content-type")).toBe("text/html; charset=utf-8");
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(res.headers.get("content-language")).toBe("en");
    expect(res.headers.get("vary")).toBe("Accept-Language");
    for (const [name, value] of Object.entries(PUBLIC_PAGE_SECURITY_HEADERS)) {
      expect(res.headers.get(name), name).toBe(value);
    }
    expect(res.headers.get("location")).toBeNull();
  });

  it("adds the headers a route passes, such as Retry-After, without letting them replace the page's own", () => {
    const res = paymentLinkResponse(
      429,
      null,
      { notice: "tooManyTries", retryAfterSeconds: 7, tryAgainHref: PAY_PATH },
      { "Retry-After": "7", "Cache-Control": "public, max-age=600", "Content-Type": "text/plain" },
    );
    expect(res.status).toBe(429);
    expect(res.headers.get("retry-after")).toBe("7");
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(res.headers.get("content-type")).toBe("text/html; charset=utf-8");
  });

  it("does not let a route's headers replace the security headers, in any case", () => {
    const res = paymentLinkResponse(
      429,
      null,
      { notice: "tooManyTries", retryAfterSeconds: 7, tryAgainHref: PAY_PATH },
      {
        "Retry-After": "7",
        "content-security-policy": "default-src *",
        "X-CONTENT-TYPE-OPTIONS": "sniff",
        "Referrer-Policy": "unsafe-url",
        "x-robots-tag": "all",
      },
    );
    expect(res.headers.get("retry-after")).toBe("7");
    for (const [name, value] of Object.entries(PUBLIC_PAGE_SECURITY_HEADERS)) {
      expect(res.headers.get(name), name).toBe(value);
    }
    expect(res.headers.get("content-security-policy")).toBe(PUBLIC_PAGE_SECURITY_HEADERS["Content-Security-Policy"]);
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(res.headers.get("referrer-policy")).toBe("no-referrer");
  });

  it.each([null, "", "lg-UG", "sw;q=1,fr;q=0.5", '"><script>alert(1)</script>'])(
    "answers in English, with nothing from the request, for Accept-Language %j",
    async (header) => {
      const res = paymentLinkResponse(404, header, { notice: "billNotFound" });
      expect(res.headers.get("content-language")).toBe("en");
      expect(await res.text()).toBe(renderPaymentLinkPage("en", { notice: "billNotFound" }));
    },
  );
});
