import { describe, expect, it } from "vitest";
import { CHECKOUT_ORIGINS, isCheckoutUrl } from "../checkout-origins";
import { PESAPAL_BASE_URL_PROD, PESAPAL_BASE_URL_SANDBOX } from "../providers/pesapal/provider";

describe("the checkout origins the payment link may send a tenant on to", () => {
  it("are the origins of Pesapal's live and sandbox API, which serve its checkout", () => {
    expect([...CHECKOUT_ORIGINS].sort()).toEqual(
      [new URL(PESAPAL_BASE_URL_PROD).origin, new URL(PESAPAL_BASE_URL_SANDBOX).origin].sort(),
    );
    expect(Object.isFrozen(CHECKOUT_ORIGINS)).toBe(true);
  });

  it.each([
    "https://pay.pesapal.com/iframe/PesapalIframe3/Index?OrderTrackingId=abc",
    "https://cybqa.pesapal.com/pesapaliframe/PesapalIframe3/Index?OrderTrackingId=abc",
    "https://pay.pesapal.com:443/iframe",
  ])("accepts %s", (url) => {
    expect(isCheckoutUrl(url)).toBe(true);
  });

  it.each([
    "http://pay.pesapal.com/iframe",
    "https://pay.pesapal.com.evil.example/iframe",
    "https://evil.example/https://pay.pesapal.com",
    "https://pay.pesapal.com:8443/iframe",
    "https://user@evil.example/",
    "javascript:alert(1)",
    "/api/billing-line-items/x/pay",
    "",
    "not a url",
  ])("refuses %j", (url) => {
    expect(isCheckoutUrl(url)).toBe(false);
  });
});
