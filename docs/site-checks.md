# Site checks: design spec

Status: accepted in RFC #525, with amendments. The decisions are in
`docs/adr/ADR-013-site-checks-plugin.md`.

## 1. The outcome

An engineer at a site works through a checklist on a phone and, for each
line, records what they found: a status, the reading if there is one, a
comment and photos. Each line is saved as it is entered, so the office sees
the results as they arrive, not when someone types up paper notes. When
every line is settled a registered engineer signs the run, and MGM produces
the report and, once everything passes, the test certificate. The same
checklist prints on paper for a site where a phone is not practical.

The first checklist is a press manufacturer's 31-line site-preparation list
for a digital printing press (supply voltage, breakers, earth-leakage
devices, earthing, neutral-earth bond and voltage, stabilizer and UPS,
chiller, insulation resistance, earth loop, phase rotation, isolation,
certificate). The design is not specific to it: commissioning checks for a
microgrid, a battery or an inverter use the same pieces.

## 2. Who uses it

| Person | Does |
|---|---|
| Field engineer | Records each line on site, with readings and photos. Works on a 360 px phone, often with a weak signal. |
| Registered engineer | Reviews the run and signs it. Their registration number appears on the report and the certificate. |
| Office (operator) | Sets up the checklist, starts a run for a site, follows progress, issues the report. |
| Customer | Receives the report and certificate (a PDF). Does not sign in. |

## 3. Words

- **Checklist**: a named, versioned list of lines (a template). A checklist
  version is frozen once a run uses it.
- **Line**: one check: a reference (`1.02`), a section, a title, the
  requirement, what to look for, how it is confirmed, the expected minutes.
- **Run**: one use of a checklist at one microgrid, by named people, on
  named dates. A site can have several runs of the same checklist (first
  visit, retest after fixes).
- **Result**: what the run recorded for one line.

## 4. What a line holds

| Field | Example (line 2.03) |
|---|---|
| `ref`, `section` | `2.03`, "Tests" |
| `title` | Neutral-earth voltage at the press |
| `requirement` | 0 V target, 3 V maximum |
| `look_for` | Meter reading N to E at three points; a high value usually means a missing or wrong neutral-earth bond or a loose neutral joint |
| `confirmed_by` | `site` (measured or seen on site) or `monitoring` (shown by the site's meters over time) |
| `reading` | `{ kind: "number", unit: "V", max: 3 }`; other kinds: `text`, `none` |
| `photo` | `optional` or `required` |
| `minutes` | 45 |

A numeric reading with a limit lets MGM suggest the status (8.3 V against a
3 V maximum suggests Fails), but the engineer sets it.

## 5. What a result holds

| Field | Values |
|---|---|
| `status` | `open`, `meets`, `fails`, `clarify`, `not_applicable`, `monitoring` |
| `action` | `fix_then_retest`, `next_visit`, none |
| `reading` | the value and unit, as entered |
| `comment` | free text |
| `photos` | zero or more, each with the time taken and who took it |
| `recorded_by`, `recorded_at`, `revision` | set by MGM |

Every change to a result is kept (who, when, old and new value), so a
retest does not erase the first finding. Each save names the revision it
was based on; a save over a line someone changed since is refused as a
conflict (409 `site_checks_result_changed`), which the run page shows
instead of retrying. A save of the values the line already holds is
answered whatever revision it names, so sending it again is safe. The
command line sends the revision too when it records a line from the run's
view.

"Monitoring" is a status and a way a line is confirmed, never an action.

## 6. A run's life

```
draft ──start──▶ in progress ──submit──▶ submitted ──sign──▶ signed
                      ▲                       │
                      └──────return───────────┘
```

- **Start** freezes the checklist version used.
- **Submit** needs every line to have a status other than `open`.
- **Sign** is done by a person who holds a valid registration for the
  organization (section 9); it records their name and the time, copies
  their registration number into the run, stores a digest of the results
  and photo records, and locks the run. The report is built from that
  frozen state, so a later change to the registration or a record cannot
  alter it. The person who recorded the run may also sign it; the report
  shows both names. A correction after signing is a new run.
- **Certificate**: offered only when a signed run has no line in `fails`
  or `clarify`. A line in `monitoring` does not block it: the certificate
  lists each such line, by reference and title, as an open condition. The
  certificate is a fixed MGM layout with a text block per checklist
  version (the statement and the standard it refers to), frozen with the
  version; there are no free-form templates.

## 7. Screens

1. **Microgrid → Site checks tab**: the runs for the site, their status and
   counts (meets, fails, clarify, open), and Start a run.
2. **Run page (phone first)**: the lines grouped by section, one card each;
   big status buttons, the reading field with its unit and limit, comment,
   and Add photo (opens the camera). A line saves when it changes. A bar at
   the top shows how many lines are left and whether everything is saved.
3. **Summary and sign**: counts, the failing and unclear lines first, then
   Submit or Sign.
4. **Print**: the checklist as a printable page, blank or with the results
   so far, with a comment column.
5. **Report PDF**: the run's results with photos, for the customer; and the
   certificate when the run allows it.

## 8. Weak signal

A site often has a weak signal. The run page keeps unsent changes and photos
in the browser and sends them when the connection returns; the save bar says
"3 changes waiting to send" until then. Photos are shrunk on the phone
before upload (longest side 1600 px). Full offline use (opening a run with
no signal at all) is deferred.

Whatever sends a photo (the run page, the API or `mgm do`), the server
removes its metadata before storing it: EXIF with its GPS position, XMP,
comments and text chunks; only a JPEG's orientation is kept.

## 9. Data and access

- New tables, all under Row Level Security through the existing helpers:
  `check_lists`, `check_list_versions`, `check_lines`, `check_runs`,
  `check_results`, `check_result_changes`, `check_photos`.
- Photos live in a private storage bucket, one folder per organization, read
  through short-lived signed links. Size limit per photo.
- Staff with access to the microgrid can record. In MGM that is access to
  the microgrid's organization: the only staff roles, super admin and
  organization manager, are organization-wide, `user_can_access_microgrid`
  is `user_can_access_org` on the microgrid's organization, and the
  `microgrid` scope type in the role enum carries no role. So the tables'
  policies and the functions check `user_can_access_org`, deliberately. If a
  role narrower than an organization is ever added, revisit this first.
  Signing needs a registration: a qualification table (person,
  organization, registering body, number, valid until, recorded by),
  written by organization managers through a definer function and checked
  at signing, validity date included. It is not a role: `user_roles` is
  access only. The table comes with slice 3.
- Data export includes runs, results and photos; deletion follows the
  microgrid.
- The runs list and a run are also served as views at the pages' own
  paths (`checks.runs`, `checks.run`), for the command line's `mgm view`
  (#525). They carry statuses, readings, limits, counts and dates, a
  run's title and a line's comment and revision only in their exts
  (`checks.runs@1`, `checks.run@2`), and no photo, photo link, storage path or person. Their
  follow-up marks both for an assistant, reviewed against ADR-007 decisions
  6 and 7: run titles, comments and revisions are withheld, the checklist's text is
  read, an agent client reads them only while the assistant and Site
  checks are both on, and its role is granted only the columns they read
  (20261221120000).
- The assistant reads nothing of Site checks in this RFC. Any reading is a
  later pull request reviewed against ADR-007; photos are never sent to a
  model provider.
- Photos uploaded but never recorded are cleaned up, and photo storage is
  watched per organization.

## 10. The plugin

| Catalog field | Value |
|---|---|
| `name` / `alias` | `site-checks` / `checks` |
| `displayName` | Site checks |
| `dependencies` | Community management |
| `defaultEnabled` | `false` |
| `pages` | `/microgrids/[id]/checks`, `/microgrids/[id]/checks/[runId]`, `/microgrids/[id]/checks/[runId]/print` |
| `routes` | `/api/checks` |

Lines confirmed by `monitoring` can later link to Monitoring's evidence for
the site; that link is deferred, so Site checks needs only Community
management.

## 11. Slices

1. Checklists and runs: tables, RLS tests, importing a checklist from a
   file (CSV or JSON), the run page with status, reading and comment, the
   print view.
2. Photos: bucket, upload with shrink, signed links, export.
3. Sign-off: the registration table, signing with its digest and the
   copied registration number, the report PDF from the frozen state.
4. Weak signal: the send queue.
5. Certificate.

## 12. Deferred

Full offline use; linking monitoring lines to evidence; editing a
checklist in the app (slice 1 imports one). A customer signature is
outside this RFC: if it is wanted, the signed PDF goes through DocuSeal
outside MGM and MGM records its digest.

## 13. Answered questions

1. **The registered-engineer mark** is a qualification table, neither a
   new role nor a field on `user_roles` (section 9).
2. **The certificate** is a fixed MGM layout with a text block per
   checklist version (section 6).
3. **A customer signature** is deferred, outside this RFC (section 12).

## 14. The temporary stand-alone app

A small app outside MGM, on the monitoring server, recorded the first
visit before the plugin existed; its web-server route was added by hand.
It is retired once slice 2 is live in production and its data is imported
into MGM, and by 31 January 2027 at the latest. Its data is deleted after
the import, and the hand-added route is recorded in that server's
operations notes so it is removed with the app.
