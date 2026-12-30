---
plugin: payments
category: Capability
summary: Online payment of tenant bills through a payment provider, with status checks, receipts and reconciliation.
---

# Payments

<PluginFacts />

This page is for an operator who wants tenants to pay bills online. It says what the Payments plugin does, what it stores and what changes when it is off. The step-by-step procedure is [Payments rollout](/payments-rollout).

## What it does

Payments adds online payment to bills that [Billing](/plugins/billing) has produced. It does not talk to a payment company itself: a provider plugin does that. [Pesapal](/plugins/pesapal) is the one provider bundled today.

With it, an organization manager can:

- Set up and test the organization's payment accounts (Organization, then Payment accounts). A community uses the organization's default account unless its own Payment page selects another.
- Copy each bill's payment link from the period's payment links page, and share it with the bill's tenant.
- See a bill's payment attempts on the Payments tab of the period review, refresh the status of an attempt, and reconcile an attempt that needs it.
- See payments that need attention on Today and in the signals tray: attempts held for reconciliation, recent failures, and checkouts that never reached the provider.

A payment is confirmed by a server-side lookup at the provider, never from the parameters of the page the tenant returns to. A scheduled worker and the provider's notifications keep attempts up to date.

## Turning it on and off

Payments is on for an organization until someone turns it off. It needs Billing to be on. Pesapal depends on it, so Pesapal must be turned off first. See [Turn plugins on and off](/operate/plugins).

Being on is not the same as being ready. No tenant can pay until a payment account is saved and tested, and a payment link is offered only while the community's payment readiness is ready or sandbox.

While Payments is off:

- New checkouts are refused (`409 payments_disabled`).
- The period's Payments tab is still listed and opens with a notice that Payments are disabled.
- Refreshing an attempt's status and both reconciliations stay available, so attempts already submitted can still be verified and settled.
- Payment account setup and the community's account choice stay available. They are configuration, which the rollout does before Payments is turned on.
- The signals still report periods with payments held for reconciliation. They no longer report recent failures or checkouts that never reached the provider.
- Recording a manual payment is Billing's and is not affected.

## What it keeps

Payments owns five tables: the organization's payment accounts (the provider secret is stored encrypted), each community's choice of account, the payment attempts, the receipts, and the notifications received from the provider. Turning the plugin off deletes nothing: it stops new checkouts and keeps the history and the reconciliation of existing attempts.

The encrypted secrets depend on the installation's credential encryption key. See [Credential encryption key](/runbooks/dek).

## Things to know

- **The installation needs settings of its own first.** `MGM_APP_URL` must be the canonical HTTPS address of the application, and `PAYMENTS_WORKER_SECRET` must be set in the server environment and stored in Supabase Vault with the worker's URL. Without the Vault entries the scheduled reconciliation reports a configuration error, and without the application secret the worker's endpoint refuses every call. [Payments rollout](/payments-rollout) has the details.
- **MGM sends no payment email.** A manager copies each bill's link and shares it, or uses the same link in an invoice. Whoever holds a link can start a checkout for that bill, so send it only to the bill's tenant.
- **Share a link once the bill's total is final.** Opening a link shows the bill's amount and period with a Pay button; pressing Pay starts a checkout. If the total changes after a checkout started, open checkouts for the bill are flagged for reconciliation and new checkouts are refused until a manager reconciles.
- **MGM does not execute refunds.** A verified reversal updates the accounts. A reconciliation records the amount collected or refunded outside MGM, with its reference and notes.
- **Bills from synthetic readings cannot be paid online.** A bill for a demonstration meter (on a `SYNTHETIC-EDGE-` edge) is marked synthetic, and only a synthetic payment provider can open a payment for it; Pesapal is refused, and the pay page tells the tenant to pay the operator the usual way. MGM has no synthetic payment provider yet. See [Synthetic billing demonstration](/setup#synthetic-billing-demonstration).
- **A large backlog hides signals.** A payments signal that would have to read more than 500 attempts is listed as not checked and reports nothing. Reconcile from each period's Payments tab until the backlog is under 500.

::: warning Test in the sandbox first
Before enabling live payments, perform a sandbox checkout and confirm every item of the checklist in [Payments rollout](/payments-rollout).
:::

## Learn more

- [Payments rollout](/payments-rollout): configuration, the sandbox checklist and what the signals mean.
- [The Cordis runtime, "Payments"](/cordis-runtime#payments): which parts keep working while the plugin is off, and why.
- [Pesapal](/plugins/pesapal) and [Billing](/plugins/billing).
- Source: [`src/lib/payments`](https://github.com/Nearly-Free-Energy/mgm/tree/main/src/lib/payments).
