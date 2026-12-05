---
plugin: billing
category: Capability
summary: Tariffs, billing periods and tenant bills worked out from metered use, with invoices and manually recorded payments.
---

# Billing

<PluginFacts />

## What it does

Billing turns a microgrid's metered use into bills. It reads use through [Metering](/plugins/metering) and never talks to a metering vendor itself.

With it an organization's staff can:

- Set a microgrid's tariff as a rate schedule with tiers, and save a new version when the rates change.
- Create a billing period for a microgrid, and delete it while it is still a draft with no payment activity.
- Generate the period's bills from the meters, bill one tenant from readings entered by hand, and regenerate a bill.
- Review a period: its bills, the tenants with no bill, and its audit history. Figures can be copied from the review or exported as CSV.
- Close a period. The close shows the server's totals and warnings, asks for an acknowledgement of each warning that applies, and asks for the period's name to be typed.
- Download a bill, and set a community's invoice branding, settings and logo.
- Record a payment made outside MGM by marking a bill paid or unpaid. A super admin can also mark a bill failed or refunded; a refund is final.
- Record what the microgrid pays the grid (grid tariffs and savings settings), so the Operations day can value its solar and battery against it.

Online checkout is a separate plugin, [Payments](/plugins/payments). Billing works without it.

## Turning it on and off

It is on for a new organization until someone turns it off. It needs [Metering](/plugins/metering). [Payments](/plugins/payments) needs it, so turn Payments off first.

While it is off, writes on its routes are refused with `409 billing_disabled`: no tariff, period, bill or manual payment can be created or changed. Its views that read stored records still open, under the gate's notice and with their actions disabled, so past periods stay readable. The savings view, which needs a live read from the metering source, is refused. If MGM cannot read the plugin's state, writes are refused with a `503`. [Turn plugins on and off](/operate/plugins) has the procedure.

## What it keeps

It owns seven tables: rate schedules, billing periods, the bills themselves (`billing_line_items`), the billing audit log, payment events, grid tariffs and each microgrid's savings settings. Turning the plugin off deletes nothing: the catalog says that disabling preserves tariffs, periods, bills, invoices and payment history.

## Things to know

- **A closed period is final.** Closed periods are immutable and cannot be deleted. A tariff is pinned to a period before its first bill, so the period can be reproduced later.
- **A person closes a period, never a schedule.** The close also checks, in the same database transaction, that the totals are still the ones the person reviewed; if they changed, it is refused with `billing_period_totals_changed` and shows the new totals.
- **Bill totals must be whole numbers to close.** A period with a bill whose total is not a whole number cannot close until that bill is regenerated.
- **Only consumption meters are billed.** Generation, storage and grid meters are recorded for monitoring. Bills follow the dated meter links, so a period is billed against the meter that was connected at the time.
- **Warnings do not block a close.** Tenants with no bill and bills with no usage are shown as warnings that must be acknowledged, and the close then goes ahead.

## Learn more

- [Operating model](/operating-model#invariants): the invariant that money is reproducible
- [Entity model](/entity-model): microgrids, tenants and dated meter links
- [The Cordis runtime](/cordis-runtime#the-gate): the gate that refuses writes while a plugin is off
- [Payments rollout](/payments-rollout): adding online payment to bills
- Source: [`src/lib/billing`](https://github.com/Nearly-Free-Energy/mgm/tree/main/src/lib/billing)
