# Try payments with the Pesapal sandbox

This page is for an operator who wants to see online payment work before any real money moves. It walks through connecting a Pesapal sandbox account, making a test checkout, and the checks to complete before switching to a live account. It is drawn from [Payments rollout](/payments-rollout) and the code under [`src/lib/payments`](https://github.com/Nearly-Free-Energy/mgm/tree/main/src/lib/payments).

::: info You need your own Pesapal sandbox credentials
MGM ships no payment credentials. You need a consumer key and a consumer secret for Pesapal's sandbox, which you get from Pesapal. The repository does not describe how. Never put a key or secret in an issue, a pull request, a chat or a file in a checkout.
:::

::: warning What has and has not been tested
The project's own tests exercise payments with synthetic records and a rehearsal script. They do not make a Pesapal sandbox transaction, and the repository says the rehearsal does not replace one. The dry run of 5 December 2026 did not cover payments ([Dry run of the local paths](/install/dry-run)).
:::

## Sandbox and live

A payment account in MGM is either a sandbox account or a live one. The **Sandbox** tick on the account decides which Pesapal service MGM calls:

| Account | MGM calls | Payments made through it |
|---|---|---|
| Sandbox | Pesapal's sandbox, `https://cybqa.pesapal.com/pesapalv3` | Tests |
| Live | Pesapal's live service, `https://pay.pesapal.com/v3` | Real |

MGM sends the keys you enter to whichever service the tick selects, so enter the keys Pesapal issued for that service and set the tick to match. Both addresses are in [`provider.ts`](https://github.com/Nearly-Free-Energy/mgm/blob/main/src/lib/payments/providers/pesapal/provider.ts).

## Before you start

1. **The payments migrations are applied.** Apply the complete migration chain before deploying the application ([Payments rollout](/payments-rollout)).
2. **`MGM_APP_URL` is the installation's `https` address.** Saving an account registers the notification address `MGM_APP_URL` plus `/api/payments/ipn` with Pesapal, and a payer returns to `MGM_APP_URL` plus `/payment/callback`. Without `MGM_APP_URL` the save fails and names the variable.
3. **The payment worker is set up.** Set a strong random `PAYMENTS_WORKER_SECRET` in the server environment, and store the same value in Supabase Vault as `payments_worker_secret`, with the `https` address of `/api/payments/reconcile-worker` as `payments_worker_url`. The scheduled job `mgm-payments-reconcile` runs every five minutes and reports a configuration error until they are there.
4. **The tenant you will bill has an email address or a phone number.** Pesapal requires one, and MGM refuses a checkout for a tenant with neither. A bill whose total is zero or less is refused too ([Pesapal](/plugins/pesapal)).

This walkthrough assumes a deployed installation that Pesapal can reach. The repository does not describe a sandbox checkout against a copy of MGM running on your own machine.

## 1. Save and test a sandbox account

1. Open the organization, then **Payment accounts**.
2. Under **Account to configure**, leave **Organization default** selected.
3. Enter the sandbox **Consumer key** and **Consumer secret**.
4. Leave **Sandbox** ticked. It is ticked for a new account.
5. Choose **Save and test changes**.

The save does two things with Pesapal before anything is stored: it checks the keys, and it registers the installation's notification address. If either fails, nothing changes: a failed test keeps the active configuration and shows Pesapal's answer.

| What you see | Meaning |
|---|---|
| "Authentication failed. Verify the consumer key and consumer secret on your Pesapal dashboard." | Pesapal refused the keys. Check that they are the keys Pesapal issued for its sandbox and that **Sandbox** is ticked |
| "Could not reach Pesapal. Check your network and try again." | The server could not reach Pesapal |
| "Could not register the payment notification URL. Active configuration was preserved." | The keys worked and the registration failed |
| A message naming `MGM_APP_URL` | The application's address is not set or not valid |

A later save with nothing changed contacts nobody and says so. To check the keys again, or to register the notification address again, tick **Test again** and save.

## 2. Turn the plugins on

Under **Settings**, then **Plugins**, check that **Payments** and **Pesapal** are on for the organization. Both are on for a new organization. Payments needs Billing ([Turn plugins on and off](/operate/plugins)).

## 3. Check the community's readiness

A community uses the organization's default account unless its own Payment page selects another. With a tested sandbox account, the community's payment readiness reads **sandbox**:

> Payment links use a sandbox account, so payments made through them are tests.

Payment links are offered only while readiness is ready or sandbox. The other states say what is missing:

| Readiness | Meaning |
|---|---|
| `ready` | A tested live account |
| `sandbox` | A tested sandbox account |
| `disabled` | Payments or Pesapal is off for the organization |
| `unconfigured` | No payment account |
| `connection_error` | The account is disabled, or failed its last test, or has no notification registration |

## 4. Make a test checkout

1. In a billing period that has a bill for your test tenant, open the period's payment links page (**Payment links** on the period).
2. Copy the bill's link. MGM sends no payment email: the manager shares each link.
3. Open the link. It starts a checkout for the bill, or reuses the one already open, and sends you to Pesapal's sandbox.
4. Complete the payment on Pesapal's sandbox page. The test payment details come from Pesapal; the repository does not describe them.
5. Pesapal brings you back to MGM's return page.

Share or open a bill's link only once its total is final. A change to the total flags every open checkout for the bill for reconciliation ([Payments rollout](/payments-rollout)).

## 5. Confirm the checklist

Before enabling live payments, confirm every item. The list is the one in [Payments rollout](/payments-rollout); read it there in full.

- The return page says the status was checked only after a server-side lookup, never from the redirect's parameters, and the bill, the receipt and the audit event agree.
- The return page names the operator from the community's invoice branding.
- Repeated notifications, repeated clicks and the worker's delivery do not duplicate accounting or create another outstanding checkout.
- A correction to a draft bill's total flags any old payment for reconciliation, and payment history shows the current total, the amount received and the difference.
- Turning the plugin off blocks new checkouts while history and verification stay available. Recording a manual payment stays independent.
- A verified reversal updates accounting. An external reconciliation records the actual amount, its reference and notes. MGM does not execute refunds.
- Notifications recover after the worker is interrupted, and persistent failures stay visible for investigation.

## 6. Switch to live

When every item holds, open **Payment accounts** again, enter the live consumer key and secret, clear **Sandbox**, and choose **Save and test changes**. The save tests the live keys and registers the notification address with Pesapal's live service. Readiness then reads **ready**.

To keep a sandbox account beside the live one, choose **Create optional override account** under **Account to configure**. A community's Payment page then selects which account that community uses.

## A rehearsal without Pesapal

The repository has a rehearsal that needs no Pesapal account. It uses synthetic records, rolls back everything it writes, and runs against a scratch database:

```bash
psql "$DB_URL" -v ON_ERROR_STOP=1 -f supabase/scripts/rehearse-payments.sql
```

It exercises reservation, settlement rollback, duplicate events, reversal, correction, external settlement, organization isolation and the scheduler's presence. It does not replace the sandbox transaction above or the checks of your deployment's configuration.

## Related

- [Payments rollout](/payments-rollout): the full procedure, the signals and re-testing an account.
- [Payments](/plugins/payments) and [Pesapal](/plugins/pesapal): what each plugin does and keeps.
- [Troubleshooting](/operate/troubleshooting#payments): payment symptoms and what to do.
