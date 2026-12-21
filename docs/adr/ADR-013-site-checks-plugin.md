# ADR-013: Site checks plugin

## Status: Proposed

For review in RFC #525. The design is in `docs/site-checks.md`.

## Context

Field checks at a site (a manufacturer's site-preparation list, a
commissioning test, a retest after fixes) are done today on paper or in chat
messages and typed up later. Results arrive late, photos are scattered across
phones, nobody can see which lines are still open, and a retest overwrites
the first finding. The office then rebuilds the same table by hand for the
customer report and the certificate.

## Decision

1. **A plugin, `site-checks`, off by default, needing only Community
   management.** A run belongs to a microgrid; organization isolation comes
   from the existing RLS helpers.
2. **Checklists are data, versioned and frozen once used.** A run records
   the version it used, so a later edit to the list never changes a past
   result. Slice 1 imports a checklist from a file; editing in the app is
   deferred.
3. **Each line saves on its own, as it changes.** The office sees results
   as they arrive. Every change is kept in `check_result_changes`, so a
   retest keeps the first finding.
4. **The engineer sets the status; MGM only suggests it** from a numeric
   reading and the line's limit.
5. **Six statuses:** open, meets, fails, clarify, not applicable,
   monitoring. Submit needs no line open.
6. **Signing is a separate step by a registered engineer**, records their
   registration number, and locks the run. A correction after signing is a
   new run.
7. **Photos go to a private bucket, shrunk on the phone, read through
   short-lived signed links,** and are never sent to a model provider.
8. **Weak signal is handled by a send queue in the browser;** full offline
   use is deferred.
9. **Paper is a print of the same checklist,** blank or partly filled, not
   a separate document.

## Consequences

- Better: results and photos reach the office the same day; open lines are
  visible; retests keep history; the report and certificate come from the
  recorded data.
- Worse: a new bucket and seven tables to export, restore and test; phones
  need a camera permission and enough storage for queued photos.
- Watch: photo storage growth per organization; whether engineers use the
  phone or fall back to paper; the registered-engineer mark (open question 1
  in the spec).

## Implementation notes (slices 1 and 2, #525)

How the first two slices carry out the decisions above, where the design left
a choice open. None of them changes a decision.

- **Pages are plain pages, not GUI views.** The Site checks tab, the run page
  and the print view are served outside the GUI contract (`legacy: true`
  navigation), like the other microgrid tabs, because the run page saves
  each line as it changes, which a view's request-and-answer model does not
  fit. The writes are still described actions (`checks.*`), so the command
  line and the action catalog reach them. Since no view exists, the
  assistant reads nothing of Site checks yet (`ASSISTANT_READING` is
  `refused`); letting it read counts and statuses, as decision 7 allows,
  waits for a view.
- **Access is organization-wide, deliberately.** Decision 1's "isolation
  from the existing RLS helpers" is `user_can_access_org` on every table and
  function. MGM's staff roles (super admin, organization manager) are all
  organization-wide; `user_can_access_microgrid` is the same check through
  the microgrid's organization, and no role uses the `microgrid` scope type.
  A narrower staff role, if one is ever added, must revisit this.
- **Reads never meet the database API's row limit.** A microgrid's run
  counts are counted in the database (`fn_site_checks_run_counts`, an
  invoker function), and every list (runs, checklist versions, a run's
  results, photos and changes) is read through its owner a page at a time,
  until an empty page, so a server with a lower row limit still gives
  every row.
- **A line has at most one save in flight.** A change made while one is
  sent waits and goes next, replacing any change already waiting, so an
  older save can never land after a newer one. A reading that is not a
  number is never sent and keeps the line "not saved" until it is fixed,
  whatever a send in flight answers.
- **Readings and limits are real numbers.** `NUMERIC` also holds NaN and
  the infinities: CHECKs on `check_results.reading_value` and the
  `check_lines` limits refuse them, and `fn_site_checks_record` answers
  `site_checks_invalid_reading` for one.
- **No agent token reaches a photo** (decision 7): the bucket's policies
  are for `authenticated`, which `mgm_agent` is not a member of.
- **Every write goes through a database function** (`fn_site_checks_*`,
  granted to `authenticated` only) that checks the caller is staff of the
  organization and the plugin is on, as the routes' gate does first. No API
  role writes a `check_` table.
- **Submit is in slice 1.** Decision 5's rule (no line open) is enforced by
  `fn_site_checks_submit_run`; signing (decision 6) stays in slice 3.
- **The import takes JSON only.** CSV import is deferred with in-app editing.
- **Photos are uploaded with the person's own session.** The bucket's
  insert policy holds an upload to the organization's own folder while the
  plugin is on; `fn_site_checks_add_photo` records it only at its result's
  path and only once the object is stored. The uploader may remove an
  object no photo row records, so a failed recording leaves no file behind;
  a recorded photo cannot be removed through the API.
- **Weak signal before slice 4:** a change that fails to send stays on its
  card with Retry; nothing is queued across a page reload.
