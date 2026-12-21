# Site checks: design spec (draft)

Status: draft for RFC #525. Decisions are recorded in
`docs/adr/ADR-013-site-checks-plugin.md` once accepted.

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
| `action` | `fix_then_retest`, `next_visit`, `monitoring`, none |
| `reading` | the value and unit, as entered |
| `comment` | free text |
| `photos` | zero or more, each with the time taken and who took it |
| `recorded_by`, `recorded_at` | set by MGM |

Every change to a result is kept (who, when, old and new value), so a
retest does not erase the first finding.

## 6. A run's life

```
draft ──start──▶ in progress ──submit──▶ submitted ──sign──▶ signed
                      ▲                       │
                      └──────return───────────┘
```

- **Start** freezes the checklist version used.
- **Submit** needs every line to have a status other than `open`.
- **Sign** is done by a person marked as a registered engineer for the
  organization; it records their name, registration number and the time,
  and locks the run. A correction after signing is a new run.
- **Certificate**: offered only when a signed run has no line in `fails`
  or `clarify`.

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
  Signing needs the registered-engineer mark on the person's organization
  role.
- Data export includes runs, results and photos; deletion follows the
  microgrid.
- The assistant may read results and comments (counts, statuses) but photos
  are not sent to a model provider (ADR-007).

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
3. Sign-off: the registered-engineer mark, submit and sign, the report PDF.
4. Weak signal: the send queue.
5. Certificate.

## 12. Deferred

Full offline use; customer signature on the report; linking monitoring
lines to evidence; editing a checklist in the app (slice 1 imports one).

## 13. Open questions

1. Is the registered-engineer mark a new role, or an attribute on the
   existing staff role?
2. Does the certificate follow a fixed layout, or does each checklist carry
   its own certificate text?
3. Is a customer signature on the report wanted (DocuSeal is being
   evaluated separately)?
