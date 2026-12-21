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
