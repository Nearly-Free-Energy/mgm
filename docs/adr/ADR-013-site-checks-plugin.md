# ADR-013: Site checks plugin

## Status: Accepted

Accepted in RFC #525 by the code owner on 21 December 2026, with the
amendments folded into decisions 3, 5, 6 and 7 and the added decisions 10
to 13 below. The design is in `docs/site-checks.md`.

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
   retest keeps the first finding. Each save names the revision it was
   based on (`_expected_revision`), and a save over a line changed since is
   refused as a conflict, so two phones on one run never overwrite each
   other unseen; a save of the values the line already holds is answered
   whatever revision it names, so sending it again is safe.
4. **The engineer sets the status; MGM only suggests it** from a numeric
   reading and the line's limit.
5. **Six statuses:** open, meets, fails, clarify, not applicable,
   monitoring. Submit needs no line open. "Monitoring" is a status and a
   way a line is confirmed (`confirmed_by`), never an action. A line in
   `monitoring` does not block the certificate: the certificate lists it as
   an open condition, by reference and title, so a line still under
   monitoring is never passed unseen.
6. **Signing is a separate step by a registered engineer**, and locks the
   run. A correction after signing is a new run.
   - The registration is a qualification, not a role: a table of person,
     organization, registering body, number, valid until and who recorded
     it, written by organization managers through a definer function.
     Signing checks it, including the validity date. `user_roles` stays
     access only (#316 and #321 showed what a role value that is not an
     access difference costs).
   - At signing, MGM stores a digest of the results and photo records and
     copies the registration number into the run; the report is built from
     that frozen state, as the billing close digest is, so a later change to
     the registration or a record cannot alter a signed report.
   - The person who recorded the run may also sign it; the report shows
     both names.
   - All of this is slice 3. Slices 1 and 2 hold no qualification table, no
     signing columns and no digest; slice 3's migration adds them as written
     here and in the spec (section 6).
7. **Photos go to a private bucket, shrunk on the phone, read through
   short-lived signed links,** and are never sent to a model provider.
   - Metadata is removed on the server before a photo is stored, whatever
     sent it: EXIF with its GPS position, XMP, comments and text chunks,
     keeping only a JPEG's orientation.
   - Photos uploaded but never recorded are cleaned up, and photo storage is
     watched per organization (follow-ups of slice 2; see the plugin page).
8. **Weak signal is handled by a send queue in the browser;** full offline
   use is deferred.
9. **Paper is a print of the same checklist,** blank or partly filled, not
   a separate document.
10. **The certificate is a fixed MGM layout plus a text block per checklist
    version** (the statement and the standard it refers to), frozen with
    the version. No free-form templates. Slice 5.
11. **A customer signature is deferred, outside this RFC.** If it is wanted,
    the signed PDF goes through DocuSeal outside MGM, and MGM records its
    digest.
12. **The assistant reads nothing of Site checks here.** Any `agent: "read"`
    mark is its own pull request reviewed against ADR-007; comments are free
    text that can name people, and photos never reach a model.
13. **The temporary stand-alone app retires.** The app used for the first
    visit before the plugin existed (outside MGM, on the monitoring
    server, with a web-server route added by hand) is retired once slice 2
    is live in production and its data is imported, and by 31 January 2027
    at the latest. Its data is deleted after the import, and its hand-added
    route is recorded in the operations notes of that server so it is
    removed with it.

## Consequences

- Better: results and photos reach the office the same day; open lines are
  visible; retests keep history; the report and certificate come from the
  recorded data.
- Worse: a new bucket and seven tables to export, restore and test; phones
  need a camera permission and enough storage for queued photos.
- Watch: photo storage growth per organization; whether engineers use the
  phone or fall back to paper.

## Implementation notes (slices 1 and 2, #525)

How the first two slices carry out the decisions above, where the design left
a choice open. None of them changes a decision.

- **The revision a save names is optional in the API.** The run page always
  sends it. The `checks.run` view carries each line's revision in its ext
  (`checks.run@2`) and in the starting values of *Record a line* (#531), so
  `mgm do` from that view sends it too. A save that names none, such as one
  started by id, is not checked.

- **Pages are plain pages, not GUI views.** The Site checks tab, the run page
  and the print view are served outside the GUI contract (`legacy: true`
  navigation), like the other microgrid tabs, because the run page saves
  each line as it changes, which a view's request-and-answer model does not
  fit. The writes are still described actions (`checks.*`), so the command
  line and the action catalog reach them. A microgrid's runs and one run
  are now also contributed as views at the pages' own paths (`checks.runs`,
  `checks.run`, #528), so the command line reads them with `mgm view`; the
  pages stay as they are and are still what a browser gets. Both views are
  marked for an assistant (#530, reviewed against ADR-007 decisions 6 and
  7; `ASSISTANT_READING` is `per view`), as decision 7 allows: it reads
  each run's checklist and version, state, dates and counts per status, and
  each line's checklist text, status, reading, limits, photo count and
  recorded time. It never reads a run's title or a line's comment or revision, which
  the views carry only in their exts and the entries withhold, nor a photo,
  photo link, storage path or person, which neither view carries. An agent
  client reads them only while the assistant and Site checks are both on
  for the organization, under column grants that leave the title, comment,
  revision, people and photo paths out (20261221120000). It writes nothing.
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
