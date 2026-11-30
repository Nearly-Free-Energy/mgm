import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { MerchantSettings } from "../merchant-settings";
const fetchMock = vi.fn();
const account = { id: "account-1", display_name: "Pilot sandbox", is_default: true, sandbox: true, last_test_status: "ok", consumer_key: "public-key" };
function response(value: unknown, ok = true) { return { ok, json: async () => value }; }
beforeEach(() => { vi.clearAllMocks(); vi.stubGlobal("fetch", fetchMock); });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });
it("can remove a community override and inherit its organization default, with the community's name typed", async () => {
 fetchMock.mockImplementation(async (_url, options) => response(options ? {} : String(_url).endsWith("override") ? { override: { merchant_account_id: account.id }, communityName: "Kasenge" } : { accounts: [account] }));
 render(<MerchantSettings orgId="org-1" communityId="community-1" />);
 await waitFor(() => expect((screen.getByLabelText("Community account") as HTMLSelectElement).value).toBe(account.id));
 fireEvent.change(screen.getByLabelText("Community account"), { target: { value: "" } });
 fireEvent.click(screen.getByText("Save community selection"));
 const confirm = await screen.findByRole("button", { name: "Use default" });
 expect(confirm).toHaveProperty("disabled", true);
 expect(fetchMock).not.toHaveBeenCalledWith("/api/communities/community-1/payment/override", expect.objectContaining({ method: "DELETE" }));
 fireEvent.change(screen.getByLabelText("Type the community's name to confirm"), { target: { value: "Kasenge" } });
 fireEvent.click(confirm);
 await waitFor(() => expect(fetchMock).toHaveBeenCalledWith("/api/communities/community-1/payment/override", expect.objectContaining({ method: "DELETE" })));
 const [, init] = fetchMock.mock.calls.find(([url, options]) => url === "/api/communities/community-1/payment/override" && options?.method === "DELETE") as [string, RequestInit];
 expect(JSON.parse(init.body as string)).toEqual({ confirmation: { acknowledged: [], typed: "Kasenge" } });
});
it.each([
 ["a refusal (409) with its message", { ok: false, json: async () => ({ error: "Community changed meanwhile. Reload and try again.", reason: "payments_conflict" }) }, "Community changed meanwhile. Reload and try again."],
 ["a failure (500) whose body is not JSON with fixed copy", { ok: false, json: async () => { throw new SyntaxError("Unexpected token <"); } }, "Could not change the community's payment account. Try again shortly."],
])("shows %s in the dialog when clearing the community's account fails, claiming nothing was changed", async (_label, failed, shown) => {
 fetchMock.mockImplementation(async (_url, options) => options?.method === "DELETE" ? failed : response(String(_url).endsWith("override") ? { override: { merchant_account_id: account.id }, communityName: "Kasenge" } : { accounts: [account] }));
 render(<MerchantSettings orgId="org-1" communityId="community-1" />);
 await waitFor(() => expect((screen.getByLabelText("Community account") as HTMLSelectElement).value).toBe(account.id));
 fireEvent.change(screen.getByLabelText("Community account"), { target: { value: "" } });
 fireEvent.click(screen.getByText("Save community selection"));
 fireEvent.change(await screen.findByLabelText("Type the community's name to confirm"), { target: { value: "Kasenge" } });
 fireEvent.click(screen.getByRole("button", { name: "Use default" }));
 const dialog = await screen.findByRole("alertdialog");
 await waitFor(() => expect(dialog.textContent).toContain(shown));
 expect(screen.queryByText("Community payment account updated.")).toBeNull();
});
it("shows a failed credential test without claiming the configuration was saved", async () => {
 fetchMock.mockImplementation(async (_url, options) => response(options ? { error: "Candidate authentication failed" } : { accounts: [account] }, !options));
 render(<MerchantSettings orgId="org-1" />);
 await screen.findByText(/Pilot sandbox/, { selector: "li" });
 fireEvent.change(screen.getByLabelText("Consumer key"), { target: { value: "candidate" } });
 fireEvent.click(screen.getByText("Save and test changes"));
 expect(await screen.findByRole("alert")).toHaveProperty("textContent", "Payment configuration failedCandidate authentication failed");
 expect(screen.queryByRole("status")).toBeNull();
 expect(screen.getByText(/Pilot sandbox/, { selector: "li" })).toBeTruthy();
});
it("sends retest when Test again is ticked, and not otherwise", async () => {
 fetchMock.mockImplementation(async (_url, options) => response(options ? { accountId: account.id, changed: true, message: "Connected. Pesapal authentication succeeded." } : { accounts: [account] }));
 render(<MerchantSettings orgId="org-1" />);
 await screen.findByText(/Pilot sandbox/, { selector: "li" });
 fireEvent.change(screen.getByLabelText("Consumer key"), { target: { value: "public-key" } });
 fireEvent.click(screen.getByText("Save and test changes"));
 await screen.findByRole("status");
 const sent = () => fetchMock.mock.calls.filter(([, options]) => options?.method === "POST").map(([, options]) => JSON.parse((options as RequestInit).body as string));
 expect(sent()[0]).not.toHaveProperty("retest");
 fireEvent.click(screen.getByLabelText(/Test again/));
 fireEvent.click(screen.getByText("Save and test changes"));
 await waitFor(() => expect(sent()).toHaveLength(2));
 expect(sent()[1]).toMatchObject({ consumerKey: "public-key", retest: true });
 await waitFor(() => expect((screen.getByLabelText(/Test again/) as HTMLInputElement).checked).toBe(false));
});
it("says a save with nothing changed was not tested again", async () => {
 const unchanged = "Nothing changed, so the account was not tested again. It keeps its last successful test.";
 fetchMock.mockImplementation(async (_url, options) => response(options ? { accountId: account.id, changed: false, message: unchanged } : { accounts: [account] }));
 render(<MerchantSettings orgId="org-1" />);
 await screen.findByText(/Pilot sandbox/, { selector: "li" });
 fireEvent.change(screen.getByLabelText("Consumer key"), { target: { value: "public-key" } });
 fireEvent.click(screen.getByText("Save and test changes"));
 expect(await screen.findByRole("status")).toHaveProperty("textContent", unchanged);
});
