# ADR-012: The ERPNext plugin

## Status: Accepted

Records the decisions of RFC #494 ("An ERPNext plugin: MGM records an
organization's customers and invoices in its books"). The RFC's nine
decisions (§ 12) were accepted as recommended by dismasfriday, reviewing as
code owner, together with ten amendments (§ 14), on 12 December 2026
([acceptance](https://github.com/Nearly-Free-Energy/mgm/issues/494)). tushabe
took the decisions for the remaining work on 14 December 2026 (a comment on
#494, items 1 to 6). The job's own choices, D1 to D18 below, were made in
the pull request that built it, and the pages' choices, D19 to D31, in the
pull request that built them; D32 to D35 were decided on the job's review,
and D36 to D38 are the pages' answers to it and to theirs. Each is listed so a reviewer
can change it.

It builds on RFC #398 (ADR-010): the plugin's job is an application job, a
duty, as Monitoring's and Notifying's are (ADR-011), and this ADR answers
#398's open question 1 for this job only, as option (a).

**What is built.** The plugin's catalog entry, its records (migration
`20261214100000`), its client and connection test (`20261214110000`), its
account mapping (`20261214120000`), its job, `erpnext-sync`
(`20261215100000`), which records customers and drafts invoices, and its
pages (`20261215110000`): the setup page with its mapping tab and postings,
the `erpnext.attention` watcher, and the postings' retry action. **Not
built:** posting (submitting) invoices, which comes with receipts
(amendment 1); receipts; credit notes; reading a recorded document back
(RFC § 6.5).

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
   own plugin, by the job's name, and nothing else of theirs. The pages read
   through the same two and community management's organization
   microgrids, provided into a person's scope (D22). A customer's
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
    for a person. The postings page shows both, and its Retry now sends
    either back to the job (D19).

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
| D15 | Nothing unblocks a posting until the retry action ships; ship it before invoices go on in production. **Resolved** by the pages' pull request: `fn_erpnext_retry_posting` (`20261215110000`) and `erpnext.retry-posting` (D19). |
| D16 | Linking a tenant to an existing customer is out of scope. |
| D17 | An organization with billing or community management off is skipped, as `fn_monitoring_due` skips one with Metering off; `fn_erpnext_begin_create` also answers `stale` while either is off, so turning one off during a run stops that organization's creates at once. |
| D18 | `fn_erpnext_save_connection`'s in-use check does not also refuse while a create's result is unknown; the repair guard blocks instead. |

### The pages' choices (the pull request that built them)

| | Choice |
|---|---|
| D19 | **Retry** (`fn_erpnext_retry_posting`, granted to `authenticated` alone; `erpnext.retry-posting`). It takes every `failed` posting (`mgm_error` included, D34) and every `blocked` one; `held` and `skipped` go on or end by themselves, and the two that would not refuse with their own code (D36). `remote_cancelled` included: the job reads a named posting by its name, so a document still cancelled is only blocked again, and one deleted in the books since is blocked `remote_missing`, which a retry then records again; nothing else would ever read it again. It refuses while the posting's kind is off. It moves the posting to `pending` with its attempts at 0, its code, retry time and claim cleared, and records `retried_at` and `retried_by`; there is no log of retries. `remote_missing`: it forgets the recorded name and the create's books, so the job looks the document up by source id and creates it only when none carries it (a customer merged away in the books loses the id and is created again; the confirmation says so). A create of unknown result: refused (`erpnext_retry_other_books`) while the connection names other books than the ones it was sent to (`create_base_url`, `create_company`, which `fn_erpnext_begin_create` records), since the claim's repair guard would only block it again (D4); in the same books it is moved to `pending` with its `connection_version` left as it is, and the claim moves that to the connection's and adopts the document by its source id. (As first built, before D4 was rewritten, the retry moved `connection_version` itself; the claim now does, so the retry no longer does.) A posting already pending is answered unchanged, so the action is repeat "safe"; its answer says what the job waits for, its next retry time (`backoff`) included. That holds for two sends close together: if a run takes the posting between them and blocks it again, the second send retries it again and restarts its attempts at 0, which is what a person pressing twice would want. It locks the connection, then the posting, as the job's functions do. |
| D20 | **Open in ERPNext** is `GET /api/organizations/[id]/erpnext/postings/[postingId]/document`, a 302 to the document's desk page with no referrer, rather than an outside link in the view (the contract's `OutHref` takes only WhatsApp, calls and SMS). The kit opens a same-site link to `/api/` with a full navigation, since a soft navigation's fetch cannot follow a redirect off the site. |
| D21 | The setup page, the postings, the watcher, the document link and the posting entity's resolver read stored rows through `composeErpnextReader`, which asks no plugin gate, so they stay readable while ERPNext is off. The mapping tab reads the books, so it uses the gated composer and is `cost: "vendor"`, hidden while off. The `erpnext.attention` watcher reports postings that need attention, postings of a kind that is on waiting more than a day, a kind on with an untested connection, and a run stopped by the books or the mapping, and nothing for a run cut off by time or a change. |
| D22 | **The pages read billing and community management only through their owners' contracts**, as RFC § 3.2 sets out for the plugin (decided 15 December 2026): a tenant's name and microgrid through community management's customer accounts, a bill's invoice number, issue date and tenant through billing's issued invoices, and the organization's microgrids and their count through a third contract community management defines for it, its organization microgrids (`src/lib/community-management/organization-microgrids.ts`: id and name only). Both plugins provide these readers into every organization's request, bound to its organization and the person's own client, each filtering to the organization in its one query and checking it again on the result, since a super admin's row-level security shows every organization; `composeErpnextReader` and `composeErpnext` load them with `contractsOnly`, which provides the readers and not the capabilities, ask neither plugin's gate (as the job does not), and hand on only a page's reads (`ErpnextPageContracts`). No ERPNext file names another plugin's table (`import-boundary.test.ts`). |
| D23 | Choosing what to record is confirmed with a step prepared with the form's values: turning invoices on, moving the cut-over earlier (a backfill, which also takes skipped `before_cutover` invoices again) or later (waiting invoices before it are skipped), turning a kind off, and customers alone. A kind on with no cut-over date is refused when saved (D2), so the step says to set one rather than offering a confirmation that will be refused; clearing the date is possible only with both kinds off. |
| D24 | `20261215110000` re-issues no job function. As first built it re-issued `fn_erpnext_begin_create` to record `create_base_url` and `create_company`; the job's review moved both columns and their write into `20261215100000` (D4), so the pages' migration adds only a CHECK that the two are set together, and its two writers that clear them with `connection_version` (the retry of a `remote_missing` posting, and `fn_erpnext_create_refused`, D30). |
| D25 | The pages show times in UTC, labelled so, as Today and the workers view do: an organization's microgrids can be in different zones. |
| D26 | The mapping is saved through a bespoke Gridtop form that picks each name from the books' lists (the `erpnext.mapping@1` ext), and each microgrid's cost centre by the microgrid's name; the kit's form, which would ask for microgrid ids, is used for any other GUI. The energy and tier items are picked from the items sold in kWh in units that take fractions only with *quantity* lines, as the check holds them; an empty list is typed, and says why (D37). |
| D27 | Reading the books' lists for the mapping tab is held to 7 seconds (`OPTIONS_DEADLINE_MS`), within a page request's default 10 on Vercel's Hobby plan; each call keeps its 8 (`docs/releasing.md`). |
| D28 | `startsFrom`: the connection and its test "any"; the mapping and the selection "view", since each replaces a whole record from the page's prefill; the retry "any", since its ids are its path and its confirmation explains it. |
| D29 | The postings are listed per organization, not per billing period as RFC § 6.3 drew it, since customers belong to no period. A per-period section on the period's review comes with reading documents back (§ 6.5). |
| D30 | **An insert the books refuse is not a create of unknown result.** When the books answer an insert with a 4xx that is not a duplicate (`erpnext_rejected`), the job blocks the posting through `fn_erpnext_create_refused`, which also clears `connection_version`, `create_base_url` and `create_company` in the same transaction: the books created nothing, and with them kept, a connection moved to other books (which the in-use check allows) would leave the posting blocked for good. Every other block keeps them, since a refusal by another call says nothing about an earlier insert. |
| D31 | The watcher's "waited more than a day" counts only postings that wait for the job, by `fn_erpnext_posting_due`'s rules (`fn_erpnext_waiting_count`, `SECURITY INVOKER`, granted to `authenticated` alone): an invoice whose bill is before the cut-over is left out only when nothing of it was sent (no recorded name and no `connection_version`), since the next claim skips it `before_cutover` (D33); one already sent still counts, since the job claims it, reads it back or looks it up by source id, and only `fn_erpnext_begin_create` skips it. One held `customer_blocked` is left out, since it waits for a person (D36). A skipped posting is never counted, not even one skipped `before_cutover` whose bill is on or after the cut-over again, which `fn_erpnext_posting_due` makes due: the one difference between the two, decided so, since the next claim takes it. Until the claim or the job skips it, the page's *Waiting* filter lists an invoice before the cut-over, saying the next run skips it, or, when some of it was sent, that the next run looks for it in ERPNext first. Its count, and the setup page's *Waiting* figure, include a pending invoice nothing of which was sent and whose bill is before the cut-over, which `fn_erpnext_waiting_count`'s rule leaves out. The two counts already differ, since the watcher counts only kinds that are on and only postings that have waited more than a day; beyond that, they disagree on such an invoice for up to 15 minutes after the cut-over moves later, until the next claim skips it. |

### Decided on review of the job's pull request (#516)

| | Choice |
|---|---|
| D32 | An invoice whose customer posting is `blocked` or `failed` is held `customer_blocked` by the claim, its attempt untouched, and taken again once the customer is posted (after a person's retry), whatever the mapping does; it never waits as an ordinary `pending` posting. The run counts it (`held`, `invoices_customer_blocked`). |
| D33 | An invoice whose bill is now issued before the cut-over is skipped `before_cutover`: by the claim when nothing of it was ever sent, and otherwise by `fn_erpnext_begin_create`, after the job has looked for the document by its source id and found none (a recorded name is read back as usual). A posting skipped so is taken again if the cut-over moves back to or before the bill's issue date. The run counts it (`skipped`, `invoices_before_cutover`). As first built, such an invoice stayed `pending` and was never due again. |
| D34 | When MGM's own step fails for one posting (billing's or community management's reader refuses, a job function refuses, a bug), that posting is settled for a retry with `mgm_error`, its attempt counted, waiting as a transient failure does and failed after the 8th, and the organization goes on with its other postings; the run settles `succeeded` and counts it (`posting_errors`). Only a run whose lease has gone (`worker_lease_not_live`), or whose settle is refused too, still fails the organization. As first built, any such error failed the organization, and the posting, claimed first on each later run, failed every run for about two hours. |
| D35 | Each run, after the mapping check and within the same 20 seconds, also checks that Customer and Sales Invoice still carry `mgm_source_id` as a unique Data field (`checkSourceIdFields`, the connection test's own rule), since nothing being created twice rests on it and only the connection test checked it. A finding stops the organization with `source_id_invalid`, a failed read with the books' code, and no posting is touched. The connection stays verified: the test records a finding, the job does not. |

### The pages after the job's review

| | Choice |
|---|---|
| D36 | **An invoice held `customer_blocked` needs attention, through its customer.** The postings page's *Needs attention* filter and count, and the watcher's `attention` signal, take it beside blocked and failed postings (`POSTING_FILTERS`, `inPostingFilter`), and *Waiting* and `fn_erpnext_waiting_count` leave it out. It offers no Retry now: its customer does, and the invoice goes on by itself once the customer is posted; the retry function refuses it (`erpnext_retry_customer_first`). An invoice skipped `before_cutover` is refused too (`erpnext_retry_before_cutover`): a retry would only skip it again, and moving the cut-over to or before its bill's issue date takes it again (D33). Its reason on the page says which date. |
| D37 | **An item sold in kWh whose unit must be a whole number is named, not hidden.** `listBookOptions` lists such items in `wholeUnitItems` beside `energyItems`, the mapping ext marks them `whole` (`erpnext.mapping@1`, changed in place since it was never released), and with *quantity* lines the mapping tab's notice and the Gridtop form's hint say that the books' kWh unit is marked "Must be whole number" and how to fix it (untick it, or use *amount* lines), instead of saying the books hold no kWh item. The tab also names a saved energy or tier item a quantity line cannot use. A test's answer with a `whole_unit` finding ends with that reason. |
| D38 | **A posting needing attention of a kind that is off is listed, not signalled.** The retry function refuses a posting whose kind is off (`erpnext_retry_mode_off`: a customer while `customers_mode` is not on, an invoice while `invoices_mode` is off), and its row offers no Retry now, so a critical signal for it could not be cleared while the kind stays off. The watcher's `attention` signal and the setup page's warning count only the kinds that are on (`attentionOn` over `PostingCounts.attentionByKind`, by `postingKindOn`, the retry function's rule), as the watcher's `waiting` signal already counted (D31). The *Needs attention* filter still lists every kind's, and its count and the setup page's *Need attention* figure are every kind's, so the figure matches the list it leads to; the setup page's notice says apart, as information, how many of a kind that is off need attention and that they can be retried once that kind is on again. Such a posting's reason adds, after its code's words, that customers (or invoices) are off and it can be retried once they are on again. Turning the kind back on brings the signal and the warning back. |

## Consequences

- An organization's books can hold MGM's customers and draft invoices with
  no retyping, and a person submits each draft in ERPNext.
- A posting needs a person when it is blocked; the postings page shows why
  and offers Retry now where a retry can succeed (D19).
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
