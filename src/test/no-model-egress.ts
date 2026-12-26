/**
 * The way a test is kept from calling the model provider (#133 A3-12): the
 * platform's `fetch` refuses a request to the provider's host, so a test that
 * forgets to inject a fake (the adapter takes `fetch` as a parameter) fails
 * instead of making a network call with a synthetic key. A test that wants to
 * see a request replaces `globalThis.fetch` itself, as
 * `src/lib/assistant-models/__tests__/credential-canary.test.ts` does, and its
 * replacement stands where this one did.
 *
 * Every other request passes through untouched, so the database-backed suites
 * that talk to a local Supabase are not affected. If the provider's host
 * changes (`ANTHROPIC_HOST` in `src/lib/config/model-provider.ts`), change it
 * here; `adapter-egress.test.ts` fails while the two differ.
 */
export const MODEL_PROVIDER_HOST_PATTERN = /(^|\.)anthropic\.com$/i;

const platformFetch = globalThis.fetch;

if (typeof platformFetch === "function") {
  globalThis.fetch = ((input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
    let host = "";
    try {
      host = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url).hostname;
    } catch {
      // A relative or unreadable address goes to the platform, which refuses it its own way.
    }
    if (MODEL_PROVIDER_HOST_PATTERN.test(host)) {
      return Promise.reject(new Error("a test must not call the model provider: inject a fake fetch"));
    }
    return platformFetch(input, init);
  }) as typeof fetch;
}
