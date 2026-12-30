---
plugin: site-checks
category: Capability
summary: Records field checks at a microgrid, line by line from a phone, with readings, comments and photos, from a checklist the organization imports.
---

# Site checks

<PluginFacts />

This page is for an organization manager or engineer who records checks at a site, and for the operator of the installation. The plugin is being built in slices ([RFC #525](https://github.com/Nearly-Free-Energy/mgm/issues/525), [ADR-013](/adr/ADR-013-site-checks-plugin), [design](/site-checks)). **This release imports a checklist, starts a run of it at a microgrid, records each line from a phone with a status, a reading, a comment and photos, submits the run, and prints it blank or filled. Signing by a registered engineer, the report PDF, the send queue for a weak signal and the test certificate are later slices: none of them is here yet.**

## What it does

A checklist is a list of lines, each with a reference, a section, a title, what to do and what to look for, and, for a line that takes a measurement, the unit and its limits. An organization imports its checklists; a **run** is one use of a checklist at one microgrid, such as a first visit or a retest after fixes.

- **The checklist is frozen once a run uses it.** A run records the version it used, so a later version never changes a past result. To change a checklist, import it again with a new version.
- **Each line saves on its own, as it changes.** The office sees results as they arrive.
- **Every change is kept.** A line recorded again keeps its earlier status, reading and comment, with who changed it and when, so a retest keeps the first finding.
- **The engineer sets the status.** For a line with limits, MGM suggests *Meets* or *Fails* from the reading; the engineer chooses.

The six statuses are *Open* (not done yet), *Meets*, *Fails*, *Clarify* (needs an answer from someone), *Not applicable* and *Monitoring* (to be confirmed from monitoring data). A run is *In progress* until it is submitted, and it can be submitted only when no line is open.

## Turning it on

Site checks is off for a new organization. An organization manager turns it on in Settings → Plugins ([Turn plugins on and off](/operate/plugins)). It needs Community management. While it is off, the **Site checks** tab says so, and its checklists, runs and photos stay readable; nothing can be imported, started, recorded or submitted.

## Importing a checklist

On a microgrid's **Site checks** tab, *Import a checklist* takes a JSON file of this shape:

```json
{
  "name": "Machine site preparation checks",
  "version": "1",
  "lines": [
    {
      "ref": "1.01",
      "section": "Installation",
      "title": "Machine supply voltage",
      "what": "Measure the three-phase supply at the machine's isolator, phase to phase.",
      "look_for": "Each phase-to-phase reading within the machine maker's range.",
      "reading": { "unit": "V", "min": 376, "max": 424 }
    },
    {
      "ref": "1.03",
      "section": "Installation",
      "title": "Earth-leakage device",
      "what": "Check the earth-leakage device protecting the machine circuit.",
      "look_for": "A device of the type and trip current the machine maker asks for, labelled."
    }
  ]
}
```

- `name` (up to 200 characters) and `version` (up to 40) name the checklist; a name and version imported once cannot be imported again.
- `lines` has 1 to 500 lines, in the order the run shows them. Each `ref` is used once, is up to 20 letters, digits, dots, hyphens or underscores, and starts with a letter or digit.
- `reading` is optional. Its `unit` is up to 16 characters; `min` and `max` are optional numbers, and `min` is not above `max`.
- Keys the import does not know are ignored, so a file can keep notes of its own.

The file is at most 512 KiB. A problem is named with the line it is on, counted from 1.

## Recording a run

*Start a run* chooses a checklist version and an optional title. The run page is made for a phone held in one hand:

- A bar at the top says how many lines are left and whether every change is saved.
- Each line is a card with its reference, title, what to do and what to look for, the six status buttons, the reading with its unit and limit, and a comment.
- For a line with limits, the card offers what the reading suggests (*The reading suggests Fails: set it*); tap it, or choose a status yourself.
- A change saves shortly after you stop typing, or at once when you tap a status. A change that did not save says so on its card, with *Retry*.
- If someone changed the same line on another phone since you opened the run, your change is not saved over theirs: the card says the line was changed on another device, without *Retry*. Reload the run to see their change, then make yours again.
- *Add photo* opens the camera or the photo library. The photo is shrunk on the phone to at most 1600 pixels on its longest side and sent as a JPEG. Whatever sends a photo (this page, the API or `mgm do checks.add-photo`), the server removes its location and other metadata before storing it, keeping only a JPEG's orientation. A line takes up to 20 photos.
- *Submit the run* is refused while a line is still *Open*. After it, the run's lines cannot change; record a retest as a new run.

## Printing

*Print blank* gives the checklist as a table to fill in on paper: reference, check and what to look for, reading with its limit, status and comment, with a line for the date, the engineer and a signature. *Print with results* fills in what the run recorded so far. Both print from the browser (*Print* on the page, or the browser's own print).

## Photos and data

- Photos are kept in the private Storage bucket `site-check-photos`, one folder per organization, at most 3 MiB each, JPEG, PNG or WebP. Pages show them through signed links that last five minutes. Photos are never sent to a model provider.
- *Export (JSON)* on a run downloads the run, its checklist lines, each line's result and changes, and signed links to its photos (format `mgm.site-checks.run@1`). The links expire after five minutes: download the photos at once if you need them.
- A run's records go with its microgrid when the microgrid is deleted. The database export holds every table below; the photo files are copied with the other Storage files ([Copy Storage files](/runbooks/backup-and-restore#copy-storage-files)).

| Table | What it holds |
|---|---|
| `check_lists` | An organization's named checklists |
| `check_list_versions` | Each imported version, and when a run first froze it |
| `check_lines` | A version's lines, in order |
| `check_runs` | Each run: its microgrid, version, title, status and who started and submitted it |
| `check_results` | What a run recorded for each line |
| `check_result_changes` | Every change to a result |
| `check_photos` | Each photo's record; the file is in Storage |

Only staff of the organization read these, and only through MGM's database functions are they written. Tenants see none of it.

## What is not here yet

- **Sign-off** by a registered engineer, which locks the run, and the **report PDF** for the customer (slice 3).
- **A send queue** that keeps changes and photos on the phone while there is no signal and sends them later (slice 4). Today a change made with no signal fails to save and its card offers *Retry*.
- **The test certificate** (slice 5).
- Editing a checklist in the app and CSV import. These are deferred ([design](/site-checks), § 12).

## Actions

The plugin's writes are in the catalog of the organization's actions, for the `mgm` command line, as `checks.import-checklist`, `checks.start-run`, `checks.record-result`, `checks.add-photo` and `checks.submit-run`. Each is offered to people only, never to an assistant.

`checks.record-result` takes an optional `revision`: the line's revision the change is based on. With it, a change to a line changed since is refused (409 `site_checks_result_changed`); without it, the change is saved over whatever the line holds. *Record a line* started from a run's view sends it for you:

```sh
mgm do checks.record-result --from /microgrids/<microgrid id>/checks/<run id> --param resultId=<result id> \
  --input '{"status": "meets", "reading": 231, "comment": null}'
```

`mgm do` reads the view again when it starts, so this refuses a change made between that read and the save. To hold the save to what you saw earlier, add the `revision` that `mgm view --json` showed for the line to `--input`; it is sent instead. Started by id (`--entity checks.result:<id>`), the action sends no revision unless you give one.

## Reading runs from the command line

The runs page and a run's page are also served as views, at the same addresses, so the `mgm` command line reads them:

```sh
mgm view /microgrids/<microgrid id>/checks            # the microgrid's runs, with their counts by status
mgm view /microgrids/<microgrid id>/checks/<run id>   # one run, line by line
```

The first, `checks.runs`, lists each run, named by its checklist and version, with its state, when it was started and submitted, and how many of its lines meet, fail, need clarifying, do not apply, are left to monitoring and are still open. It offers *Start a run*.

The second, `checks.run`, lists each line with its reference, section, title, what to check and what to look for, its status, its reading and unit, its limits, how many photos it has and when it was recorded. It offers *Submit the run* and, on each line, *Record a line*, while the run is in progress. The run is named by its checklist and version. A run's title and a line's comment and revision are not in any row: they are in the views' extra data (`checks.runs@1` and `checks.run@2`, with `--json`), by the run's id and the line's reference. Neither view carries the photos, a link to one or who recorded a line; a run's export gives those.

Both stay readable while Site checks is off, as the pages do, with the actions disabled.

## What an assistant reads

An assistant reads the same two views, and nothing else of Site checks. It never records, starts or submits anything: every action is for people only, and an assistant is shown none.

- **It reads** each run's checklist and version, state, dates and counts by status, and each line's reference, section, title, what to check, what to look for, status, reading, limits, how many photos it has and when it was recorded. The checklist's text is what was imported, so it may reach the assistant's model provider.
- **It never reads a run's title or a line's comment**, the text people type about a site. Both are withheld from every assistant's read, which says so, and an assistant connected from outside MGM cannot read either column at all.
- **It is not given a line's revision**, which only a save uses. It is withheld in the same way.
- **It never sees a photo**: no photo, link to one or storage path, only how many a line has (ADR-013, decision 7).
- **It never learns who** started, recorded, changed or submitted anything.

An assistant connected from outside MGM (an agent client, such as one over MCP) reads them only while the organization has both the assistant and Site checks turned on; while either is off it is refused. Its token reads exactly the columns listed above, and none of the history of a line's changes.
