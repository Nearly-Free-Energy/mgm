"use client";
import { useCallback, useEffect, useState } from "react";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { StatusChip } from "@/components/ui/status-chip";
import type { MerchantAccountPublic } from "@/lib/payments/repository";

/**
 * Payment accounts: save and test a merchant account, and, for a community,
 * choose the account it uses. Clearing a community's choice asks for the
 * community's name typed, and sends it as
 * `{ confirmation: { acknowledged: [], typed } }`: the override route
 * refuses a DELETE without it (428), as the GUI host's typed step sends it
 * (payments.clear-community-account). The dialog enables Confirm only once
 * the input, trimmed, is the name the route answered, so `typed` is that name.
 * The dialog is drawn destructive, as the GUI host draws this DELETE
 * (actionTone in src/lib/gui/host/shared/merge-actions.ts gives danger to
 * every DELETE); if that changes, revisit. A community with a blank name
 * cannot be confirmed: the route answers 409, which the dialog shows.
 *
 * "Save and test changes" tests with Pesapal only when the send changes
 * something (PaymentsCapability.saveMerchantAccount); a send that changes
 * nothing answers with the message that it was not tested again. "Test
 * again" sends `retest`, which tests the keys and registers the
 * notification URL again anyway (docs/payments-rollout.md).
 */
/**
 * The notice that new online payments need Payments and Pesapal names the
 * plugins that are off (`pluginsOff`, read by the page from
 * mgm_plugin_enabled_for_org), shows nothing when both are on, and keeps its
 * general wording when their state could not be read (null or omitted).
 */
export function onlinePaymentsNotice(pluginsOff: readonly string[] | null | undefined): string | null {
  const tail = "Manual payments and existing receipt reconciliation remain available.";
  if (pluginsOff == null) return `New online payments require Payments and Pesapal to be enabled in Settings → Plugins. ${tail}`;
  if (pluginsOff.length === 0) return null;
  const several = pluginsOff.length > 1;
  return `${pluginsOff.join(" and ")} ${several ? "are" : "is"} off for this organization, so it takes no new online payments. Turn ${several ? "them" : "it"} on in Settings → Plugins. ${tail}`;
}

export function MerchantSettings({ orgId, communityId, pluginsOff }: { orgId: string; communityId?: string; pluginsOff?: readonly string[] | null }) {
  const [accounts, setAccounts] = useState<(MerchantAccountPublic & { is_default: boolean })[]>([]);
  const [selected, setSelected] = useState("");
  const [consumerKey, setKey] = useState("");
  const [consumerSecret, setSecret] = useState("");
  const [sandbox, setSandbox] = useState(true);
  const [message, setMessage] = useState("");
  const [errorMessage, setErrorMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [ready, setReady] = useState(false);
  const [accountId, setAccountId] = useState("");
  const [createOverride, setCreateOverride] = useState(false);
  const [retest, setRetest] = useState(false);
  const [communityName, setCommunityName] = useState("");
  const [hasOverride, setHasOverride] = useState(false);
  const [confirmClear, setConfirmClear] = useState(false);
  const load = useCallback(async () => {
    const urls = [`/api/organizations/${orgId}/payment-accounts`, ...(communityId ? [`/api/communities/${communityId}/payment/override`] : [])];
    const responses = await Promise.all(urls.map(url => fetch(url)));
    const values = await Promise.all(responses.map(async response => { const value = await response.json(); if (!response.ok) throw new Error(value.error); return value; }));
    setAccounts(values[0].accounts);
    if (communityId) {
      setSelected(values[1].override?.merchant_account_id ?? "");
      setHasOverride(values[1].override != null);
      setCommunityName(values[1].communityName ?? "");
    }
    setReady(true);
  }, [orgId, communityId]);
  useEffect(() => { load().catch(error => setErrorMessage(error.message)); }, [load]);
  async function save() {
    setBusy(true); setMessage(""); setErrorMessage("");
    try {
      const response = await fetch(`/api/organizations/${orgId}/payment-accounts`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ consumerKey, consumerSecret, sandbox, createOverride, ...(accountId ? { accountId } : {}), ...(retest ? { retest } : {}) }) });
      const value = await response.json();
      if (!response.ok) throw new Error(value.error);
      setSecret(""); setRetest(false); setMessage(value.message); await load();
    } catch (error) { setMessage(""); setErrorMessage(error instanceof Error ? error.message : "Configuration failed"); }
    finally { setBusy(false); }
  }
  async function setOverride() {
    setMessage(""); setErrorMessage("");
    if (!selected) {
      // Inheriting the default clears the community's choice, which asks for its name typed.
      if (hasOverride) setConfirmClear(true);
      else setMessage("This community already uses the organization default.");
      return;
    }
    setBusy(true);
    try {
      const response = await fetch(`/api/communities/${communityId}/payment/override`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ merchantAccountId: selected }) });
      const value = await response.json(); if (!response.ok) throw new Error(value.error);
      setMessage("Community payment account updated."); await load();
    } catch (error) { setMessage(""); setErrorMessage(error instanceof Error ? error.message : "Override failed"); }
    finally { setBusy(false); }
  }
  // A refusal is thrown, so the confirmation dialog stays open and shows it
  // (ConfirmDialog renders the thrown message with a retry); a body that is
  // not JSON, such as a platform error page, gets fixed copy.
  async function clearOverride() {
    const response = await fetch(`/api/communities/${communityId}/payment/override`, { method: "DELETE", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ confirmation: { acknowledged: [], typed: communityName } }) });
    const value = (await response.json().catch(() => null)) as { error?: unknown } | null;
    if (!response.ok) throw new Error(typeof value?.error === "string" && value.error ? value.error : "Could not change the community's payment account. Try again shortly.");
    setMessage("Community payment account updated."); await load();
  }
  const notice = onlinePaymentsNotice(pluginsOff);
  return <section className="max-w-2xl space-y-4">
    <h1 className="text-2xl font-semibold">Payment accounts</h1>
    {notice && <p>{notice}</p>}
    {errorMessage && <div role="alert" className="rounded-md border border-destructive bg-destructive-muted p-4 text-destructive-fg"><h2 className="font-semibold">Payment configuration failed</h2><p className="mt-1">{errorMessage}</p></div>}
    {message && <p role="status" className="rounded-md border border-success bg-success-muted p-4 text-success-fg">{message}</p>}
    {!ready && <p>Loading accounts…</p>}
    <ul>{accounts.map(account => <li key={account.id}>{account.display_name} · {account.is_default ? "Organization default" : "Optional override"} · {account.sandbox ? "Sandbox" : "Live"} · <StatusChip kind="merchantAccountTest" status={account.disabled ? "disabled" : account.last_test_status ?? "not_tested"} /></li>)}</ul>
    {communityId && <div className="space-y-2"><label>Community account<select aria-label="Community account" value={selected} onChange={event => setSelected(event.target.value)} className="ml-2 rounded border p-2"><option value="">Inherit organization default</option>{accounts.map(account => <option key={account.id} value={account.id}>{account.display_name} ({account.sandbox ? "Sandbox" : "Live"})</option>)}</select></label><button disabled={busy || !ready} onClick={setOverride} className="rounded border p-2">Save community selection</button></div>}
    <form className="space-y-3" onSubmit={event => { event.preventDefault(); void save(); }}>
      <label className="block">Account to configure<select aria-label="Account to configure" className="ml-2 rounded border p-2" value={createOverride ? "new" : accountId} onChange={event => { const id = event.target.value; setCreateOverride(id === "new"); if (id === "new") setRetest(false); setAccountId(id === "new" ? "" : id); const account = accounts.find(a => a.id === id); setKey(account?.consumer_key ?? ""); setSandbox(account?.sandbox ?? true); setSecret(""); }}><option value="">Organization default</option>{accounts.map(a => <option key={a.id} value={a.id}>{a.display_name}</option>)}<option value="new">Create optional override account</option></select></label>
      <label className="block">Consumer key<input required value={consumerKey} onChange={event => setKey(event.target.value)} className="block w-full rounded border p-2" /></label>
      <label className="block">Consumer secret<input type="password" autoComplete="new-password" value={consumerSecret} onChange={event => setSecret(event.target.value)} className="block w-full rounded border p-2" /></label>
      <p>Leave the secret blank to preserve an existing account’s secret. Failed tests preserve its active configuration. A save that changes nothing is not tested again unless you tick Test again.</p>
      <label className="block"><input type="checkbox" checked={sandbox} onChange={event => setSandbox(event.target.checked)} /> Sandbox</label>
      {!createOverride && <label className="block"><input type="checkbox" checked={retest} onChange={event => setRetest(event.target.checked)} /> Test again: check the keys with Pesapal and register the payment notification URL again, even if nothing changed</label>}
      <button disabled={busy || !ready} className="rounded bg-primary px-4 py-2 text-primary-foreground">{busy ? "Testing…" : "Save and test changes"}</button>
    </form>
    {communityId && <ConfirmDialog open={confirmClear} onOpenChange={setConfirmClear} tone="destructive" title="Use the organization's default account?" description="Payments for this community go to the organization's default merchant account from then on. Type the community's name to confirm." confirmLabel="Use default" requireTypedConfirmation={{ label: "Type the community's name to confirm", expected: communityName }} onConfirm={clearOverride} />}
  </section>;
}
