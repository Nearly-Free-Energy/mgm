---
plugin: pesapal
category: Provider
summary: Connects the Payments plugin to Pesapal for sandbox and live checkout, transaction lookup and payment notifications.
outbound: Pesapal, for checkout (the bill's amount, currency and description, and the tenant's name, email and phone)
---

# Pesapal

<PluginFacts />

This page is for an operator who takes online payments through Pesapal. It says what the provider plugin does and what it sends to Pesapal.

## What it does

Pesapal is a provider for the [Payments](/plugins/payments) plugin. Payments decides when a checkout starts and keeps the records. This plugin makes the calls to Pesapal:

- **Checkout.** It submits an order to Pesapal for one bill and returns the address the tenant is sent to. An account is either a sandbox account or a live one.
- **Transaction lookup.** It asks Pesapal for the status of an order, which is how MGM confirms a payment.
- **Notifications.** It reads the payment notifications (IPN) that Pesapal sends to the installation at `/api/payments/ipn`.
- **Account test.** When a payment account is saved with a change, it checks the keys with Pesapal and registers the installation's notification address there.

It has no page of its own. Pesapal accounts are set up on the Payment accounts pages that Payments owns.

## Turning it on and off

Pesapal is on for an organization until someone turns it off. It needs Payments, which needs Billing. No other plugin depends on it. See [Turn plugins on and off](/operate/plugins).

While Pesapal is off, new checkouts are refused (`409 pesapal_disabled`) and the community's payment readiness reads as disabled, so no payment link is offered. Verification and reconciliation of attempts already submitted stay available, as they do while Payments is off.

## What it keeps

Nothing of its own. The Pesapal account's key and encrypted secret, the attempts and the receipts are in the tables Payments owns. Turning Pesapal off stops new Pesapal checkouts and keeps the history.

## Things to know

- **What goes to Pesapal at checkout.** The order carries MGM's reference for the attempt, the amount and currency, a description that names the bill's period ("Utility bill for" and the period's dates), the address the tenant returns to, and the tenant's first and last name, email address and phone number as far as the tenant record holds them.
- **The tenant needs an email address or a phone number.** Pesapal requires one of them, so Payments refuses a checkout for a tenant with neither (`400 payments_missing_contact`) before anything is sent. A bill whose total is zero or less is refused too (`400 payments_zero_amount`).
- **A save with nothing changed contacts nobody.** To check an account whose keys have not changed, or to register the notification address again, tick "Test again" on the Payment accounts page and save. A failed test keeps the active configuration.
- **Several checkouts that never reach Pesapal are a setup signal.** Three or more in 24 hours for one community raise a warning that links to its payment setup: the account's keys, its notification registration or Pesapal itself usually needs checking.
- **The notification address comes from `MGM_APP_URL`.** After the installation's address changes, saving the account tests it and registers the new notification address with Pesapal.

::: warning Test in the sandbox first
Configure and test a Pesapal sandbox account, and perform a sandbox checkout, before switching an account to live. The checklist is in [Payments rollout](/payments-rollout).
:::

## Learn more

- [Payments rollout](/payments-rollout): setting up an account, the sandbox checklist and re-testing.
- [Payments](/plugins/payments): the capability this provider serves.
- [Credential encryption key](/runbooks/dek): how the stored secret is protected.
- Source: [`src/lib/payments/providers/pesapal`](https://github.com/Nearly-Free-Energy/mgm/tree/main/src/lib/payments/providers/pesapal) and [`src/lib/payments/pesapal`](https://github.com/Nearly-Free-Energy/mgm/tree/main/src/lib/payments/pesapal).
