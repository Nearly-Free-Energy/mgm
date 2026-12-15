# ADR-012: The ERPNext plugin

## Status: Accepted

Records the decisions of RFC #494 ("An ERPNext plugin: MGM records an
organization's customers and invoices in its books"). The RFC's nine
decisions (§ 12) were accepted as recommended by dismasfriday, reviewing as
code owner, together with ten amendments (§ 14), on 12 December 2026
([acceptance](https://github.com/Nearly-Free-Energy/mgm/issues/494)). tushabe
took the decisions for the remaining work on 14 December 2026 (a comment on
#494, items 1 to 6). The job's own choices, D1 to D18 below, were made in
the pull request that built it, and are listed so a reviewer can change any
of them.

It builds on RFC #398 (ADR-010): the plugin's job is an application job, a
duty, as Monitoring's and Notifying's are (ADR-011), and this ADR answers
#398's open question 1 for this job only, as option (a).

**What is built.** The plugin's catalog entry, its records (migration
`20261214100000`), its client and connection test (`20261214110000`), its
account mapping (`20261214120000`) and its job, `erpnext-sync`
(`20261215100000`), which records customers and drafts invoices. **Not
built:** the setup and postings pages and the postings page's retry action;
posting (submitting) invoices, which comes with receipts (amendment 1);
receipts; credit notes.

## Context

MGM keeps working with no accounting system: it manages customers, issues
invoices and collects payments on its own. An organization that keeps its
books in ERPNext retypes into them what MGM already holds. The plugin
records it there for them, once, with the same totals, so the two never
disagree.

## Decision

1. **One provider plugin, `erpnext`, off by default, and no new
   capability** (RFC decision 1). It depends on billing, and reads
   community management. It is off for every organization without a row,
   because turning it on sends the organization's customers and sales to
   another system.

2. **MGM pushes; ERPNext never calls MGM** (decision 2). MGM's API gains no
   machine credential. Every call goes through `ErpnextClient`
   (`src/lib/erpnext/client.ts`), whose address has passed the OpenEMS
   backend URL validator (amendment 9), follows no redirect and answers
   closed codes only; nothing ERPNext says in words is stored or shown.

3. **Three contracts, their owners'** (decision 3). Billing's issued
   invoices (`src/lib/billing/issued-invoices.ts`) and community
   management's customer accounts (`src/lib/community-management/
   customer-accounts.ts`), each provided into the job's worker scope by its
   own plugin, by the job's name, and nothing else of theirs. A customer's
   contact details are read only when the organization turns them on
   (amendment 3). Receipts' contract comes with receipts.

4. **The job holds the service role** (decision 4; #398 open question 1,
   option (a), for this job only). Sending decrypts the connection's secret
   (`fn_erpnext_connection_secret`, granted to `service_role` alone). The
   job's worker functions are granted to `service_role` alone and each
   checks a live lease of the job's worker first (`fn_worker_lease_live`),
   so every write belongs to a recorded run. The key stays the boundary.
   The secret's read takes no lease (D10): it writes nothing.

5. **The posting date is the bill's issue date** (decision 5), and the
   invoice number's year follows it (amendment 4).

6. **Line shape** (decision 6): each tier is its own line; the mapping
   chooses `quantity` (the kWh at the tariff's rate) or `amount` (MGM's
   amount, quantity 1). Decided from the first month of drafts; a bill
   whose totals disagree is never submitted, and is blocked with
   `total_mismatch`.

7. **An issued bill is immutable** (decision 7), as a billing rule for
   every organization (`20261212190000`).

8. **Every 15 minutes** (decision 8; 14 December item 4), as a duty,
   `erpnext-sync`, with a time bound of 60 seconds, a route `maxDuration`
   of 100 seconds and a lease of 120 (amendment 8). Each call to the books
   is limited to 8 seconds, a posting's calls together to 20 and the
   mapping check to 20; a posting or a check starts only before the time
   bound, and `route.test.ts` pins the order.

9. **Drafts first** (decision 9). Invoices have two modes, off and draft.
   Nothing is ever submitted: posting comes only together with receipts,
   or with the accountant's written agreement to a manual receipt entry
   (amendment 1, decided 14 December item 6).

10. **Only bills issued on or after the cut-over date are sent; no
    backfill** (14 December item 4). The cut-over is checked when a bill is
    scanned, when its posting is enqueued, claimed and just before its
    invoice is created, so moving it later takes effect at once: an invoice
    whose bill it has moved past is skipped `before_cutover` (D33).

11. **Nothing is recorded twice** (RFC § 5.3). Each document carries a
    unique `mgm_source_id`; the job looks for it before every create,
    adopts a document found or refused as a duplicate, never creates a
    posting that has a recorded name again (it reads it back, and a name
    the books no longer hold blocks the posting, `remote_missing`), and
    records the name the books gave at once.

12. **A connection that has posted keeps its books** (amendment 6).
    `fn_erpnext_save_connection` refuses a new address or company once any
    posting names a document. Because a document can be in the books
    before its name is recorded, the job records the name under the
    connection row's `FOR SHARE` lock and only if the address and company
    are still the ones it sent the document to; and a create whose result
    is unknown is read back only in the books it was sent to (the
    address and company written with `connection_version` just before each
    insert), and is otherwise blocked `connection_changed` (D4).

13. **MGM changes only a customer it created** (amendment 2):
    `customerUpdate` is the only path to an update, and answers nothing
    for a customer that does not carry the tenant's source id.

14. **The mapping is checked against the books before each run** (14
    December item 3). An organization whose check fails or finds anything
    has none of its postings touched in that run. So is `mgm_source_id`,
    which rule 11 rests on (D35).

15. **Failures** (14 December item 4). A passing failure (unreachable,
    timeout, server error) is retried by the first run at least 15 minutes
    after the run that tried it began, the wait doubling to 12 hours, and
    fails after the 8th attempt. A rejection is blocked at once,
    for a person. The postings page shows both (not built).

16. **A restored copy sends nothing** (amendment 7): the restore runbook
    clears every connection's verified mark in the restore transaction,
    and keeps `mgm-erpnext-sync` away until the cutover.

### The job's own choices (the pull request that built it)

| | Choice |
|---|---|
| D1 | The cut-over is compared with the bill's issue date (14 December), not its period's end (RFC § 11); the contract's `periodEndedOnOrAfter` became `issuedOnOrAfter`. |
| D2 | With customers on and invoices off, customers are recorded for the tenants of bills issued since the cut-over. A cut-over date is required whenever customers or invoices are on (`fn_erpnext_save_selection`, `erpnext_cutover_required`), so the sync state never reads healthy while nothing is recorded; the job takes no organization without one (`fn_erpnext_sync_due`, and the claim claims nothing). (Changed on review: as first built, customers on with no cut-over recorded nothing and reported nothing.) |
| D3 | A saved mapping is needed for customers too (`mapping_required`). |
| D4 | The repair guard compares the books a create of unknown result was sent to: `fn_erpnext_begin_create` records the connection's address and company (`create_base_url`, `create_company`) beside its version. A posting whose create went to another address or company than the connection's now is blocked `connection_changed`; one sent to the same books through an older version (any save that passes a secret adds 1, the same secret included, which is what a person does after an outage) moves to the current version and is claimed, and the lookup by the unique `mgm_source_id` adopts the document if it is there. A posting that only retried is never blocked. (Changed on review: as first built, any new version blocked, permanently under D15, and the document could sit in the books with no recorded name, unseen by amendment 6's in-use check.) |
| D5 | A customer is refreshed (as `customerUpdate` says) when one of its tenant's invoices is created; a failed refresh does not stop the invoice. A customer the books no longer hold under its recorded name is blocked `remote_missing` there, since a posted customer is never taken again, and its invoice goes back to `pending` with `customer_missing`; the next claim holds it `customer_blocked`, since its customer is now blocked (D32), and it goes on once the customer is posted again. |
| D6 | When the books cannot be reached or fail on their side, the posting is retried and the organization stops for that run, so an outage spends one posting's attempt, not every claimed posting's, and leaves the run's time to other organizations. When the books refuse the connection or the role, the organization stops for that run and its sync state records the code. The posting keeps its attempt and waits as a retry does, failing after the 8th, since the same answer can come from one document (a record the role may not read); with its attempt refunded it would be claimed first, and stop the organization, on every run. The connection is not unverified automatically. |
| D7 | `erpnext_forbidden`, `erpnext_bad_response`, and `erpnext_not_found` from a list or an insert are the organization's (the organization stops), so one fault of the role or the server does not block every posting. `erpnext_rejected`, and a recorded invoice with a `docstatus` Frappe never answers, block the posting. |
| D8 | An invoice found already submitted, with totals that agree, is `posted`; one cancelled is blocked `remote_cancelled`. |
| D9 | The numbers above: 60 s bound, 100 s `maxDuration`, failure limit 4, backoff 15 minutes doubling to 12 hours (counted from the run's start less a minute, so the run 15 minutes on finds the posting due), 8 attempts, claims of 5, 50 postings per organization and 150 per run. |
| D10 | Decrypting takes no lease check. |
| D11 | No heartbeat. |
| D12 | Each run rescans the bills since the cut-over from where the last stopped, at most 2,000 per organization; a watermark later. |
| D13 | The restore clears the verified marks in the restore transaction. |
| D14 | `docs/runbooks/dek.md` and the restore's decryption check include `erpnext_connection_secrets`. |
| D15 | Nothing unblocks a posting until the retry action ships; ship it before invoices go on in production. |
| D16 | Linking a tenant to an existing customer is out of scope. |
| D17 | An organization with billing or community management off is skipped, as `fn_monitoring_due` skips one with Metering off; `fn_erpnext_begin_create` also answers `stale` while either is off, so turning one off during a run stops that organization's creates at once. |
| D18 | `fn_erpnext_save_connection`'s in-use check does not also refuse while a create's result is unknown; the repair guard blocks instead. |

Decided on review (D19 to D31 are the pages' pull request's):

| | Choice |
|---|---|
| D32 | An invoice whose customer posting is `blocked` or `failed` is held `customer_blocked` by the claim, its attempt untouched, and taken again once the customer is posted (after a person's retry), whatever the mapping does; it never waits as an ordinary `pending` posting. The run counts it (`held`, `invoices_customer_blocked`). |
| D33 | An invoice whose bill is now issued before the cut-over is skipped `before_cutover`: by the claim when nothing of it was ever sent, and otherwise by `fn_erpnext_begin_create`, after the job has looked for the document by its source id and found none (a recorded name is read back as usual). A posting skipped so is taken again if the cut-over moves back to or before the bill's issue date. The run counts it (`skipped`, `invoices_before_cutover`). As first built, such an invoice stayed `pending` and was never due again. |
| D34 | When MGM's own step fails for one posting (billing's or community management's reader refuses, a job function refuses, a bug), that posting is settled for a retry with `mgm_error`, its attempt counted, waiting as a transient failure does and failed after the 8th, and the organization goes on with its other postings; the run settles `succeeded` and counts it (`posting_errors`). Only a run whose lease has gone (`worker_lease_not_live`), or whose settle is refused too, still fails the organization. As first built, any such error failed the organization, and the posting, claimed first on each later run, failed every run for about two hours. |
| D35 | Each run, after the mapping check and within the same 20 seconds, also checks that Customer and Sales Invoice still carry `mgm_source_id` as a unique Data field (`checkSourceIdFields`, the connection test's own rule), since nothing being created twice rests on it and only the connection test checked it. A finding stops the organization with `source_id_invalid`, a failed read with the books' code, and no posting is touched. The connection stays verified: the test records a finding, the job does not. |

## Consequences

- An organization's books can hold MGM's customers and draft invoices with
  no retyping, and a person submits each draft in ERPNext.
- A posting needs a person when it is blocked, and nothing in MGM unblocks
  it until the retry action ships (D15).
- The job reads every bill since the cut-over each run (D12); an
  organization with years of bills after its cut-over is read in pieces.
- Holding the service role, the job's route is a public path whose only
  gate before the lease is the scheduler's secret, as the other worker
  routes are.

## Alternatives considered

- **A neutral bookkeeping capability with ERPNext as its provider.** Adds a
  layer with one implementation; taken only when a second accounting
  system is asked for (RFC decision 1).
- **ERPNext pulling from MGM.** Needs a machine credential on MGM's API and
  hands the schedule to another system (RFC § 4.1).
- **Billing handing work to the plugin at close.** Couples billing to the
  plugin; a scan of billing's contract finds the same work without it (RFC
  § 4.3).

## References

- [RFC #494](https://github.com/Nearly-Free-Energy/mgm/issues/494), its § 14
  amendments and the decisions of 14 December 2026.
- [ADR-010](./ADR-010-unattended-work-and-worker-identity.md), unattended
  work and worker identity.
- [The ERPNext plugin](../plugins/erpnext.md).
