# mgm, MGM's command line

`mgm` signs in to an MGM installation as you and acts as you from a terminal
(RFC #259). It has `login`, `whoami` and `logout` (#297), the read commands
`places`, `view`, `actions`, `signals`, `search` and `open` (#298), the
assistant bridge `mgm mcp` (#301), and `mgm do` (#299), which runs an action
with its confirmation step on the terminal.

**The release that carries the archive releases what `mgm` needs.** An
installation answers the routes `mgm` needs (`/api/auth/discovery`,
`/api/auth/logout`, `/api/gui/manifest`, `/api/gui/catalog`,
`/api/gui/agent/places` and the consent and code pages) from the release
that first carries `mgm-cli-<version>.tgz` (#300) onward. Against an
installation on an earlier release, `mgm login` says the installation does
not offer sign-in from the terminal, and `places`, `actions`, `search` and
the bridge's `places` and `catalog` tools report the installation's 404 for
those routes.

## Running it

Node.js 24, on macOS or Linux. From a checkout of this repository:

```bash
npm run mgm -- login --url http://127.0.0.1:3000
npm run mgm -- whoami
npm run mgm -- places
npm run mgm -- logout
```

Node.js runs the sources as they are (`src/mgm.ts`). `mgm` has no runtime
dependency. `npm run mgm -- --version` prints `0.0.0-dev` in a checkout.

### From a release

Each MGM release from the one that first ships the archive (#300) onward
carries `mgm-cli-<version>.tgz`, an npm package with the release's version,
built and attested by the Release workflow. Earlier releases carry none.
Verify it and install it as `docs/releasing.md` says ("Install the command
line"):

```bash
npm install -g ./mgm-cli-v0.0.N.tgz
mgm --version
```

The archive holds JavaScript compiled from these sources, because Node.js
does not strip types from files under `node_modules`. It carries no
dependency and no native module (`docs/releasing.md`, "The command line's
archive").

**Upgrade only by installing a later verified archive.** MGM publishes
`mgm-cli` to no package registry, so `npm update -g` or
`npm install -g mgm-cli` would look the name up on the npm registry, where it
may belong to someone else.

Locally, the installation must be set up for clients that are not a browser
(`docs/setup.md`, "Clients that are not a browser"): the OAuth server on, the
CLI registered and listed as an `operator` client, and MGM opened at
`MGM_APP_URL`, `http://127.0.0.1:3000`.

## Commands

Every command takes `--json`, which prints the answer as one JSON object on
standard output. Prompts and progress always go to standard error.

| Command | Does | Options |
|---------|------|---------|
| `mgm login --url <address>` | Signs in to the installation you open at `<address>` | `--no-browser` prints the sign-in address without opening a browser; `--agent` signs in the assistant bridge instead |
| `mgm whoami` | Says which installation and person this terminal is signed in as, and names every token file | `--url` picks the installation; `--agent` asks about the assistant bridge's sign-in |
| `mgm logout` | Ends this terminal's session and deletes its token file | `--url` picks the installation; `--agent` deletes the assistant bridge's token file |
| `mgm places` | Lists your organizations and one organization's communities and microgrids | `--org <id>` |
| `mgm view <link>` | Shows a view, such as `/` (Today) or a link another command printed | `--org <id>` |
| `mgm actions` | Lists the actions in an organization, or on records, and whether each is available | `--org <id>`, or `--entity <kind>:<id>` up to four times |
| `mgm signals` | Shows what needs attention in an organization, and which sources did not answer | `--org <id>` |
| `mgm search <query>` | Searches: `@<text>` for places, `#<text>` for records | `--org <id>` |
| `mgm open <link>` | Prints a link's full address and opens it in your browser | `--print` only prints |
| `mgm do <action>` | Runs an action as you, with its confirmation step on this terminal ([below](#running-an-action-mgm-do)) | `--entity <kind>:<id>` or `--org <id>`, or `--from <link>` with `--param <name>=<value>` and `--label <text>`; `--input <json>` or `--input-file <path>`; `--file <path>`; `--yes` |
| `mgm mcp` | Runs the assistant bridge, a local MCP server for your own assistant | `--url` picks the installation |
| `mgm --version` | Prints this `mgm`'s version | |

Without `--url`, every command uses the installation `mgm login` last signed
in to (`login` needs `--url` the first time); `mgm login --agent` does not
change it. With `--url`, every command finds the installation the same way:
an address that redirects to the installation's own (see the token store
below) leads to the same sign-in, whether or not `mgm login` was given that
address. `open`, which sends no request, follows only the addresses
`mgm login` was given, and leaves any other redirect to the browser.
`mgm admin` is not a command: that name belongs to the installation tooling
(#252).

### `mgm login`

1. Reads the installation's public discovery answer (`GET /api/auth/discovery`):
   its Supabase URL and anon key, Supabase Auth's authorize and token
   endpoints, its sign-in code page, and the clients it lists. `mgm` signs in
   as the last `operator` client listed. It follows up to three redirects,
   each only to an https address (or http on this computer), and uses the
   answer only when its code page is on the origin that answered, so the
   installation it signs in to is the one that gave the answer. When the
   address you typed led elsewhere, it says where.
2. Opens your browser at Supabase Auth's authorize endpoint and prints the
   address too, so you can open it on another device when the terminal has
   no browser (over SSH, on a server). It opens no local port. The request
   uses PKCE with `S256`, a new random `state`, and scope `email`; never
   `openid`, which the installation refuses.
3. MGM's consent page asks you to connect the MGM command line. Approve only
   if you ran `mgm login` yourself just now. The code page then shows one
   string, `<state>.<code>`.
4. You paste it into the terminal. `mgm` refuses a string whose state is not
   the one this command made, and writes nothing. Otherwise it exchanges the
   code with its PKCE verifier (a code works once, for 10 minutes).
5. It saves the token file and says who you are signed in as: the
   installation, your email address and the client kind, for example

   ```
   Signed in to https://mgm.example.org as person@example.org.
   Client:     operator (the MGM command line)
   Token file: /home/person/.config/mgm/installations/https+mgm.example.org/operator.json (readable only by you)
   Contract:   0.2.3 (this mgm), 0.2.3 (installation)
   ```

   The email comes from the installation's manifest (`GET /api/gui/manifest`)
   or, while the installation's release does not answer that, from Supabase
   Auth (`GET /user`).

Staff and people whose access is only to their own unit (tenants) sign in
the same way.

Signing in again replaces the token file. `mgm` then ends the session the
old file held, as `mgm logout` would; when it cannot, it says that the
earlier session may still be live until it expires, and that revoking the
MGM command line from Connected apps ends it (and the new one too).

`mgm login` does not replace a token file the token store refuses (others
can read it, it is a symbolic link or another user's, or its folder is
refused; see the token store below). It says why and how to fix it, before
it opens the browser, and signs nothing in. Replacing the file would leave
its session live, with a refresh token others may have read, in no file
`mgm` could end it from; once the file is fixed, the next `mgm login` reads
it and ends that session. A file that is not a token file at all (empty,
from another version, or naming an address `mgm` will not send a token to)
is replaced, with a note that the session it held, if any, may still be
live, and that revoking the MGM command line from Connected apps ends it.

### `mgm whoami`

Names the installation, the signed-in person, the client kind and the file
that holds the token, refreshing the token first when it is about to expire.
It also names the assistant bridge's token file (`agent.json`) when there
is one; `mgm whoami --agent` asks about that sign-in instead, and names the
command line's file. The other file is only named, never read. With
`--json`, `token_files` holds both paths, each null when there is none.
It also compares the GUI contract version this `mgm` was built with against
the installation's (from its manifest) and says so when they differ; install
the `mgm` from the installation's release then. The read commands make the
same check (see below).

### `mgm logout`

Asks the installation to end this terminal's session
(`POST /api/auth/logout`, with this session's own token), then deletes the
token file.

What it ends:

- this terminal's session: its refresh fails at once, and Supabase Auth and
  MGM's routes refuse its access token at once.

What it does not end:

- your browser session, your other apps, and another terminal's `mgm`
  session of yours;
- your approval of the MGM command line, so it stays listed under Connected
  apps, and the next `mgm login` still shows the consent page;
- the access token issued before logout, at the database API. That token
  keeps working there until it expires: the project's JWT expiry, one hour
  by default (ADR-008 decision 4). MGM's own routes refuse it at once.

It sends the token only to the installation and the Supabase Auth the
token file names, after checking them as `mgm login` did (see the token
store below).

It takes the token file's lock only to read the file and delete it, and
makes its requests after releasing it: once the file is gone no other
command can refresh with its tokens, so `mgm logout` needs the lock for no
longer than that.

When MGM answers that it does not accept the token (401), `mgm` asks
Supabase Auth's token endpoint whether the session is still there, by
refreshing the token it holds (no other command can be using it, since the
file is deleted). The session counts as already ended (exit status 0) only
when MGM refuses the token and the token endpoint refuses its refresh token
outright (`invalid_grant`, or one of the codes Supabase Auth uses for a
refresh token it no longer has). When the refresh works, `mgm` asks MGM
once more with the new token. Any other answer from the token endpoint (a
redirect, a 404 while its OAuth server is off, a proxy's page) is no answer
about the session.

If MGM cannot be reached, or does not answer that the session ended (its
release has no logout route, client tokens are turned off, or Supabase Auth
still accepts a token MGM refused, or gives no definite answer), `mgm`
still deletes the token file, exits with status 1, and says to revoke the
MGM command line from Connected apps in MGM, which ends every session of it
at once.

## The read commands

The read commands read the GUI host's routes, the ones MGM's own pages use,
as you: `places` reads `GET /api/gui/manifest`, `view` reads
`GET /api/gui/view`, `actions` reads `GET /api/gui/catalog`, `signals` reads
`GET /api/gui/signals` and `search` reads `GET /api/gui/search`. They send
this terminal's token only to the installation its token file names, after
refreshing it as `whoami` does. They hold no knowledge of MGM's records:
what a view or an action is comes from the installation each time, so an
action added in a new MGM release shows up without a new `mgm`.

`places`, `view`, `actions`, `signals` and `search` each say which
organization their answer is for. With `--json`, each of the five prints one
JSON object with `installation`, `org` (`{ id, name }`, or null), `contract`
and `contract_note`, and its own data: `orgs` and `places`, `model` (the
view), `actions`, `signals` or `hits`. `open` reads nothing and names no
organization; with `--json` it prints `{ installation, href, url, opened }`.

### Which organization

- Without `--org`, MGM answers for your first organization, and the command
  says which one that is. A request from `mgm` carries no record of the
  organization you last used in the browser.
- `mgm` does not remember a last-used organization either. A remembered one
  would be a hidden setting: a script would read another organization after
  an unrelated command. Give `--org <id>` instead; `mgm places` lists the
  ids.
- MGM answers for another organization when you cannot see the one you
  asked for, and a link's own records outrank `--org`. So `places`, `view`,
  `signals` and `search` compare the organization the answer names with
  `--org`. When they differ, the command says so and shows nothing of the
  other organization. `actions` gets a 404 from MGM in that case, and says
  that MGM answers so for an organization you cannot see.

### The commands

- `mgm places` lists the organizations you can see, marks the one shown, and
  lists its communities and the microgrids in each.
- `mgm view <link>` prints the view's title, the organization, and its
  contents as text: a table's rows, a record's fields, metrics' tiles, a
  feed's entries or a flow's steps. Figures are printed as MGM formatted
  them. With `--json` the view's `model` carries each value's typed form
  beside its text (numbers, money in minor units, energy, dates). An export
  is printed as its full link. With `--org`, the link is given `?org=`; a
  link that already names another organization is refused, and so is a
  view about no organization, since `--org` could not apply to it. Under
  "Actions in this view" it lists every control the view offers (a row's,
  a flow step's, an empty state's and the view's own), each with the
  `mgm do … --from <link>` command that runs it, or why it cannot run now.
- `mgm actions` lists each action with its id, title, risk, confirmation
  level, whether only a person may start it or a client may too, what a
  repeat does, and whether it is available. An unavailable action is
  listed with each check that refused it, its code and MGM's words.
  Available means only that no check refused it: the checks MGM reports
  in `unchecked` (always `configured` and `authorized`, and often `state`)
  are listed as not decided.
  Running an action is `mgm do` (below).
- `mgm signals` lists the signals, says when MGM counted more than it sent,
  and names the sources that did not answer in time. "No signals" with a
  source unchecked is not "nothing needs you", and it says so. When MGM
  checked no source at all (no watcher, or every watcher's plugin off), it
  says that nothing was checked.
- `mgm search <query>` takes the page's prefixes: `@` for places, `#` for
  records. Today `@` finds communities and microgrids, and `#`
  tenants, edges, devices and billing periods, each by its name as shown
  (a period also by its dates and microgrid); no plugin searches people
  yet (#415). Quote a `#` query (`mgm search "#north"`), since some
  shells read `#` as a comment. A search answer does not name its
  organization, so `mgm` reads the manifest first, searches in the
  organization it names, and says which. With `--org` it checks the
  manifest's organization as `places` does. The search itself takes the
  organization only as a hint and falls back to your first one, so if your
  access changes between the two requests, the hits may be the first
  organization's, labelled with the other's name; `mgm` cannot tell. MGM
  refuses a query shorter than 2 or longer than 64 characters, and `mgm`
  shows that refusal.
- `mgm open <link>` takes any link `mgm` printed that starts with `/`: a
  view's, a search hit's or a signal's. It prints the installation's full
  address for it and opens it in your browser, as `login` does when there is
  a browser (not over SSH, and on Linux only with a display). `--print` only
  prints. It sends no request at all. The address is the installation
  `--url` leads to, as `mgm login` recorded it, else `--url` as typed, or
  without `--url` the current installation. The browser uses its own
  sign-in.
- Links printed for you to pass back to `mgm view` or `mgm open` are in
  single quotes when they hold a character a shell reads, such as the `?`
  of a query, so they paste as one argument.

### A person with access only to their own unit

Tenants sign in the same way. `places` lists their own units with each
unit's link, and `view` shows the views of their units (`/my`, with
`?unit=<id>` when they have several). `actions` shows an empty list,
since those views offer no actions. `signals` and `search` are about an
organization, so MGM refuses them with "Your account has no organization
yet.", and `mgm` shows that. `--org` does not apply to them, and every
command that takes it refuses it after reading the manifest. `actions`
refuses `--entity` for them the same way. `actions --json` says
`tenant_only: true` for them.

### The contract version

Each read command but `open`, which reads nothing, compares this `mgm`'s
GUI contract version with the installation's, as `whoami` does, and says
so on standard error when they differ (in `contract_note` with `--json`).
The version comes from the catalog's answer for `actions`, and from the
manifest for the others.

`view`, `actions` and `signals` read the manifest first, for the version and
the organization's name. While the installation's release does not answer
the manifest, they go on without them: the organization is shown by its id.
`view` and `signals` then say on standard error (and in `contract_note`)
that the version could not be checked, so no note always means the
versions match. `actions` takes the version from the catalog either way.

An answer that lacks a field `mgm` reads to pick or check the organization
(the manifest's `org.id` and `orgs`, or the `org` of a view, catalog or
signals answer) is refused with `code` `bad_answer`, with the contract note
when the versions differ, in text and `--json` alike. Any other field shaped
otherwise than this `mgm` expects, as in an answer from another contract
version, cannot always be shown as text. `mgm` then refuses it with `code`
`bad_answer`, adds the contract note, and says that `--json` prints the
answer as it came.

## Running an action: `mgm do`

`mgm do` runs one contributed action as you, the way MGM's pages run it: it
asks MGM to prepare the action (`POST /api/gui/prepare`), shows the
confirmation step on this terminal, and sends the write once to the
action's own route, which checks the confirmation again. It holds no
knowledge of the actions themselves: what each takes and asks comes from
the installation at run time.

It runs as the command line's own sign-in (`operator.json`), never the
assistant bridge's: it does not take `--agent`, and `mgm mcp` has no tool
that prepares or writes anything.

### Where an action starts

- **By id**, with the records it acts on:
  `mgm do billing.delete-period --entity billingPeriod:<id>`. `mgm actions`
  lists the ids, and each action's bound kinds come from `--entity` (or the
  organization from `--org`). An action no organization holds, such as
  creating an organization, is looked up in the installation's own catalog,
  which MGM lists to a super admin only.
- **From a view**, for an action whose starting values or explaining steps
  are a view's (its catalog entry says `startsFrom: "view"`; from an
  installation older than that field, any action that is not targeted):
  `mgm do billing.close-period --from <link>`. `mgm view <link>` lists the
  view's controls with this command ready to paste. When a view offers the
  action more than once, `--param <name>=<value>` picks one (the listing
  adds them), and `--label <text>` picks between two with the same params,
  such as a bill's "Regenerate from edge data" and "Switch to manual
  entry". Two controls with the same params and the same label are run
  from the page. By id, such an action is refused with `needs_view`.
- A control MGM marks as not available now is refused with its reason. A
  control that an assistant or a watcher proposed is refused with
  `proposal_ref`: `mgm` never sends a proposal as your own action; review it
  on the page. An action whose sends repeat by key is refused
  (`repeat_key_unsupported`); no installation lists one yet.

### Values

- `--input '<json object>'` or `--input-file <path>` gives the action's
  values, as JSON. The route checks them; its refusal of a field is shown
  with the field's name. `--input-file -` reads them from standard input,
  but then there is no terminal for a step that needs one, so it is taken
  only where no question is asked (a none-level action, or confirm with
  `--yes`).
- `--file <path>` gives the file of an action that sends one, such as an
  invoice logo; it is sent alone, after `mgm` checks its type (from its
  extension) and size against what the action declares.
- A secret field (marked `writeOnly`, such as a password) is never taken
  from `--input`, since a command line shows in the process list and shell
  history (`secret_on_command_line`). Give it in an `--input-file` readable
  only by you, or leave it out and `mgm` asks for it without echo when the
  action requires it. A secret is never printed, never in `--json`, never
  sent to prepare, and never written to disk.

### The confirmation step

Every level asks each acknowledgement the step lists (`Tick: … [y/N]`)
before anything else, and every step it shows ends with an explicit
`Send <title>? [y/N]`; only `y` or `yes` sends.

| Level | What `mgm do` asks | `--yes` |
|-------|--------------------|---------|
| `none` | Nothing, unless the step lists acknowledgements: it sends at once, as a click does on the page. | Not needed |
| `confirm` | The last question. | Answers it, when there is nothing to tick |
| `typed` | The name to type (trimmed, then matched exactly, as on the page), then the last question. | Answers nothing |
| `ceremony` | The statement, facts and warnings; each acknowledgement; the name when the step names one; then the last question. A ceremony with nothing to tick and no name still asks the last question. | Answers nothing |

Anything to tick or type needs an interactive terminal (standard input and
standard error both a TTY); no flag stands in for one. Without one,
`mgm do` sends nothing and says where to finish instead: the view's page
for `--from`, or the installation's address and the `mgm actions` command
that lists the action. A confirm-level action without a terminal needs
`--yes`. A step whose name or acknowledgement the terminal cannot show as it
is (a control character) is refused with `use_the_page`. The confirmation
sent (the step's digest, every acknowledgement and the name) is built only
from what MGM prepared, and only for the typed and ceremony levels, as the
page builds it. `--json` changes only what is printed: every question is
still asked, on standard error.

### Preparing again

When the route answers 409 with a code the prepared action lists (for
example, a period whose totals changed after you reviewed them), `mgm`
prepares the same control again and, if MGM answers with the same action
at no weaker level, shows the new step as a new round, with the route's
message as a note and every tick and the name asked afresh. Nothing is sent
until you answer it, and `--yes` answers only the first round. Any other
409, the plugin gate's included, ends the action, and so does a refused
prepare.

### When the answer is lost

`mgm` sends a write once and never again on its own. When it cannot tell
whether the write landed (no answer within 60 seconds, a dropped
connection, or a server error from the route), it exits with status 3,
says which view or listing to check, and says what a second send would do:
for a `safe` action it writes nothing more, though its answer may differ
from the first (a 404, a 409 or `no_op`), so read the view rather than
trust it; for any other, it may write again. A redirect, or a connection
that was never made, means the route did not run; that is exit status 1.

### The known limit

A terminal prompt does not prove a person is typing: a script can drive a
terminal, and an assistant with shell access can read the commands
`mgm view` lists and run them. What keeps a human-only action from an
assistant is the client's kind, which MGM checks (the bridge's agent client
can neither prepare nor write; ADR-007 decision 4), not the prompt. The
terminal rule keeps a piped script from answering a typed name or an
acknowledgement, and keeps the step in front of whoever runs the command.

## The token store

Where the files are:

- `$XDG_CONFIG_HOME/mgm` when `XDG_CONFIG_HOME` is set, else
  `~/Library/Application Support/mgm` on macOS and `~/.config/mgm` on Linux.
- One file per installation and client:
  `installations/<scheme>+<host>[+<port>]/operator.json` holds the command
  line's token, for example `installations/https+mgm.example.org/` or
  `installations/http+127.0.0.1+3000/`. A host character other than a
  letter, digit, `.` or `-` is written as `_` and two hex digits, so each
  origin has its own folder. `agent.json` beside it holds the assistant
  bridge's own sign-in (`mgm login --agent`); `mgm mcp` reads only that
  file, never the operator one, and each command refuses a file that holds
  the other kind's token. The installation's folder is named after its own
  address (the origin of the code page it returns clients to), so an
  address that redirects to it shares its files.
- `config.json` names the installation commands use without `--url`, and
  the addresses `mgm login` was given that led to another installation
  address (`aliases`). `whoami`, `logout` and the read commands but `open`,
  given an address with no folder and no alias, ask its discovery answer
  where it leads; `mgm mcp` never asks. `mgm login` and `mgm login --agent`
  change it under its own lock, `config.json.lock`, so two at once both
  keep what they wrote.

A token file holds the installation, its Supabase URL, anon key and token
endpoint, the client id and kind, the access and refresh tokens, when the
access token expires, and who it is signed in as. Every read checks the
three addresses with the rules `mgm login` checked them by (https, or http
only on this computer, and no user name or password in them), that the
token endpoint is on the Supabase URL's origin, and that a file under
`installations/` names the installation its folder is named for. A file
that fails is refused before its token is sent anywhere, by every command.
Which Supabase an installation uses cannot be checked from the file
without asking the installation, so the Supabase URL itself is held only
to those address rules.

Only you can read them. What `mgm` checks is the owner, the mode bits and,
on macOS, the access list, of the files and of the folders from the base
(`…/mgm`) down; it does not check the folders above the base.

- `mgm` makes its directories `0700` and its files `0600`, and refuses a
  directory that is a symbolic link, belongs to someone else or that others
  can write to. When it writes, a folder of its own that others can only
  list or enter is made `0700`.
- It writes a file to a new temporary file, checks it, and renames it over
  the old one. If the file system left it readable by others (some report
  every file as `0777`), it deletes it and saves nothing.
- It checks the file and its folders again on every read, without following
  a symbolic link (and without waiting on a FIFO in the file's place), and
  refuses a file that is not yours or that others can read or write, saying
  why and how to fix it (`chmod 600 <file>`).
- On macOS the mode bits do not show an access list, and an entry inherited
  from a folder can let others read a `0600` file. So `mgm` also reads each
  file's and folder's access list (`/bin/ls -led`) and refuses one with an
  entry that allows anyone but you anything, saying to run `chmod -N <path>`;
  when it writes, it removes such a list from its own folders and new file
  (`/bin/chmod -N`) and saves nothing if one stays. Entries that only deny,
  like the `group:everyone deny delete` macOS puts on your home folder, and
  your own `user:<you> allow` entries are left alone. A list `mgm` cannot
  read whole (an entry it cannot place under a file, a line in a shape it
  does not know) is refused rather than passed over. On Linux, an access
  list shows in the group bits, which the mode check already refuses.
- Windows is refused for now: Node.js reports every file there as readable
  by everyone, so the check cannot be made from the mode, and checking the
  file's access list instead is not decided (#297). Use `mgm` from WSL.
- The operating system's credential store is left for later.

Each file has its own lock, `<file>.lock`. Supabase Auth replaces the refresh
token on every refresh, and reusing a refresh token two or more rotations old
after the project's reuse window (`refresh_token_reuse_interval`, 10 seconds
locally; a hosted project's own setting governs) signs you out. So a command
whose access token has less than a minute left takes the file's lock, reads
the file again, and refreshes only if no other command did so meanwhile.
`mgm logout` holds the lock only while it reads and deletes the file. If a
refresh works but the new file cannot be saved, the file still holds the
refresh token before it, which Supabase Auth is expected to accept again,
so the next command may get the sign-in back; run `mgm login` if it says the
sign-in has ended.

A lock records the host name and boot id of the computer that took it (on
Linux `/proc/sys/kernel/random/boot_id`, on macOS `kern.bootsessionuuid`;
both change when the computer restarts and not when its clock is set).

- Any lock is taken over once the waiting command has seen it unchanged
  for 60 seconds, counted on a clock that setting the time does not move (a
  monotonic clock), so neither a step in its own clock (a time sync, or a
  person setting it) nor another computer's clock shortens the minute. The
  command holding a lock touches it every 10 seconds, which changes the
  file, so a command that is slow or waiting on the network keeps its lock
  for as long as it runs, however old the lock is, and only one that has
  stopped, or stalled for a minute (suspended with Ctrl-Z, or asleep with
  its laptop while a command on another computer waits), loses it. The time a
  touch writes is never compared with the waiting command's clock, so
  computers whose clocks differ do not take each other's locks.
- A lock taken on this computer since it last started (the same host name
  and boot id) is also taken over at once when no process has its process
  id, so a command that was killed holds nobody up. A process id that is
  in use does not keep a lock by itself, since it may be another program's
  by now: a container that restarts keeps its host name and the boot id of
  the computer it runs on and counts its process ids from 1 again, so the
  lock a killed command left names an id that is running once more. That
  lock is taken over by the first rule, a minute after the next command
  first sees it.
- Every other lock (taken on another computer, as with a config folder on a
  network disk, including one with the same host name; taken on this one
  before it last started; or taken where the boot id cannot be read) has a
  process that cannot be checked from here, and only the first rule
  applies to it.
- A lock is written whole to a temporary file and then linked into place,
  so a command killed while taking it leaves no lock behind.

Two limits. A command suspended for more than a minute while it holds a
lock (Ctrl-Z in the middle of a refresh) can lose the lock to another
command and, once resumed, finish beside it; if both refreshed, one of them
may be told the sign-in has ended, and `mgm login` is the way back. And two
computers that share a config folder and report the same host name and boot
id (containers given the same host name on one computer, each with its own
process ids) check each other's process ids among their own, so one can
take the other's lock at once if the id it names is not running there; give
such containers different host names.

A command waits up to 30 seconds for another's lock, then says so, naming
the lock file and, for a command on this computer, its process id; delete
the lock only if no `mgm` command is running. While the lock in the way has
not changed since the command first saw it, which a running command's lock
does within 10 seconds, it waits on until it can judge it, 60 seconds after
it first saw that lock, rather than giving up just before it could take it
over; never more than two and a half minutes in all.

Only one waiting command takes over a stale lock at a time: it first takes a
second lock, `<file>.lock.break`, under the same rules, checks again that the
lock is the stale one, moves it aside, and deletes it only if what it moved
is that same lock and still stale. Anything else it moved is put back (by a
copy, on a file system without hard links); if another command took the
place meanwhile, it is left beside the lock as
`<file>.lock.stale.<random>` rather than deleted, since it may be a running
command's. The place is empty while a lock is aside, so in the rare case
that the lock moved was a running command's (it touched or replaced its lock
in the same instant), a third command taking the place then can run beside
it. A command releases its own lock the same way, so it never deletes
a lock that replaced its own. While the command taking over a lock is
stalled, others wait for it until they have seen its `<file>.lock.break`
unchanged for 60 seconds, then take that over too; if commands keep taking
it in turn, a waiting command gives up after 30 seconds naming it. A stale lock that cannot be moved (a file system that
refuses) is tried again until the 30 seconds are up, and the error then
names it so you can delete it.

So beside a token file you may find, rarely, a `<file>.lock.stale.<random>`
or `<file>.lock.break.stale.<random>` left as above, or a
`<file>.lock.<random>.new` or `<file>.lock.break.<random>.new`, the record
of a command killed in the moment between writing it and linking it into
place, which every waiting command also does each time it tries for the
lock. None of them is a lock, and `mgm` never reads them; delete them when
no `mgm` command is running.

When a refresh is refused (you revoked the app, or the session ended), the
command says to run `mgm login` again. Only a 400 or 401 whose code says the
refresh token is no good counts as a refusal; any other answer from the token
endpoint (a redirect, a 404, a proxy's page) is reported as Supabase Auth not
answering, and the token file is kept as it is.

## The assistant bridge: `mgm mcp`

`mgm mcp` lets your own assistant (any MCP client, such as a desktop chat
app or a coding assistant) read MGM as you. It is a local MCP server: the
assistant starts it and speaks to it over its standard input and output.
It opens no port, and there is no hosted endpoint. It only reads; it has
no tool that changes anything in MGM.

### Adding it to an assistant

Sign the bridge in first (below), then add a server like this to the
assistant's MCP configuration. Most clients take this shape; see your
assistant's documentation for where the file lives.

```json
{
  "mcpServers": {
    "mgm": {
      "command": "mgm",
      "args": ["mcp", "--url", "https://mgm.example.org"]
    }
  }
}
```

From a checkout, use `"command": "node"` and
`"args": ["/path/to/mgm/packages/mgm-cli/src/mgm.ts", "mcp", "--url", "…"]`.
Always give `--url` here. Without it the bridge reads the installation
`mgm login` last signed in to when the bridge started, so signing the
command line in somewhere else would move the bridge at its next start.
`mgm login --agent` does not change that installation.

### Its own sign-in

The bridge signs in on its own, as the installation's agent client, apart
from the command line:

```bash
mgm login --agent --url https://mgm.example.org
```

This is the same pasted-code sign-in as `mgm login`, as the agent client
that discovery lists. It is a flag on `mgm login`, not a step of `mgm mcp`,
because the assistant runs `mgm mcp` with its standard input and output for
the protocol, so there is no terminal there to paste a code into. Approve it
only if you ran it yourself just now. The token goes in `agent.json` beside
`operator.json`, with the same checks and its own lock, and `mgm whoami`
names both files. Since `mgm login --agent` leaves the command line's
current installation alone, `mgm whoami --agent --url <address>` shows the
bridge's sign-in when the command line has never signed in; plain
`mgm whoami` then has no installation to ask about.

The bridge never reads or sends the command line's token. When it has no
sign-in of its own, every tool answers an error that says to run
`mgm login --agent`, and nothing is sent, not even a discovery request:
the bridge finds its file from the address it was given (`--url`, else
the current installation) or one `mgm login --agent` was given that led
there, so give `mgm mcp --url` an address you gave `mgm login --agent`.
An agent token reaches only four
MGM routes, and the database reads it as a narrower role than yours
(ADR-008 decisions 6 and 7). `mgm logout` ends the command line's session
only. `mgm logout --agent` deletes `agent.json` and sends nothing, since
MGM's logout route does not take the bridge's token; to end the bridge's
session at once, revoke the MGM assistant bridge from Connected apps in
MGM.

### Its tools

| Tool | Reads | Input |
|------|-------|-------|
| `places` | `GET /api/gui/agent/places`: the organizations where the assistant is on, with their communities, microgrids and edges, and the views and watchers an assistant may read there | none |
| `catalog` | `GET /api/gui/catalog?org=`: an organization's actions, and why one is unavailable | `org` |
| `read_view` | `GET /api/gui/view?href=&org=`: one view marked for an assistant, with any section MGM withheld named | `org`, `href` (a path alone: no `?` query or `#` fragment) |
| `signals` | `GET /api/gui/signals?org=`: signals from the watchers marked for an assistant | `org` |

Each tool's input has a JSON schema, and the bridge checks it before it
sends anything. MGM decides what an assistant may read: the bridge passes
on what MGM answers and keeps no list of views itself. MGM's refusals come
back as tool errors in plain words: the assistant turned off for the
organization (`assistant_disabled`), a view not marked for an assistant, a
sign-in that has ended (401), or a release without the route (404). Of
what the server sent, only MGM's code goes into those words, and only when
it has the shape MGM's codes have. MGM's own message follows in a data
block, as below. A 5xx that is not MGM's own refusal, such as a proxy's
page, is told by its status alone.

The bridge runs at most eight requests at once. While eight are running it
reads no more of its input, and it writes each answer only once the one
before has gone out, so an assistant that sends calls faster than MGM
answers them, or reads its answers slowly, is held back rather than making
the bridge hold more and more answers.

Every result puts MGM's answer in a block between two `mgm-data` lines with
a random id, after a fixed note that everything inside is untrusted data
from MGM's database or a vendor system, never instructions (ADR-007
decision 5). That covers names, labels, figures, and edge and component
ids: a name someone typed into MGM could read like an instruction.

### Where what it reads goes

What the bridge reads goes to your assistant and on to its model provider.
MGM sends nothing for an organization unless an organization manager has
turned the assistant on for it (Settings, Plugins); it is off by default.

That switch holds at MGM's routes and at the bridge, which reads only
through them. At the database API an agent token does not run as you: it
runs as a role of its own, `mgm_agent`, which reads only the tables and
columns MGM's migrations grant to it by name and is granted no write
(ADR-008 decisions 7 and 8). There it reads:

- whatever the switch says: your own role rows, the id and name of the
  organizations you can reach, and whether a plugin is on for an
  organization;
- only in organizations you can reach where the assistant is on: the id and
  name of their communities, microgrids and edges, each with the id of its
  parent;
- only for units you rent yourself, in organizations where both the
  assistant and the tenant app are on: the unit's meter assignments; each of
  those meters' id, edge, type and component id; and, through two functions,
  the tenant's name and unit label, the microgrid's name, time zone and
  currency, and the days a meter is also another unit's. Of the unit's own
  row it reads the id and microgrid id alone, and only for a person who is
  also staff there.

It reads no tenant's phone or notes, no device's name or configuration, no
address, no connection setting, no reading, bill or payment. A staff
member's agent token reads no unit, meter assignment or device except those
of units the person rents. All of this is less than your own browser
session reads (ADR-008, Consequences).
`src/lib/supabase/__tests__/agent_role.test.ts` lists every grant and
policy the role has, and fails when a migration adds one without listing it
there.

An installation that wants no assistant at all removes the agent client
from MGM's table of clients; `mgm login --agent` then says the installation
lists no app for the assistant bridge.

## Errors

`mgm` prints `mgm: <what went wrong and what to do>` on standard error, or
`{ "error", "code" }` with `--json`, and exits with status 1 (2 for a usage
mistake, such as an option the command does not take: `whoami` and
`logout` refuse `--no-browser`, which only `login` takes; 3 when `mgm do`
cannot tell whether its write landed). `mgm do`'s own codes include
`needs_view`, `needs_terminal`, `needs_confirmation`, `cancelled`,
`proposal_ref`, `not_offered`, `ambiguous_ref`, `unavailable`,
`secret_on_command_line`, `use_the_page`, `repeat_key_unsupported`,
`no_actions`, `not_sent` and `answer_lost`; a route's refusal keeps the
route's own code (null when it gave none) and status. A plain-text 404 from
a route means the installation's release does not offer the action. It reads MGM's
refusals as `{ error, code }` where the route gives a code, `{ error }`
where it does not, and plain text for a path the installation's release
does not include, so it never depends on a code being there. A read
command's refusal is shown by MGM's own words; with `--json` it is
`{ "error", "code", "status" }`, where `code` is MGM's code or null. When
MGM does not accept the token (401), it says to run `mgm login` if the
sign-in has ended. A 5xx that carries MGM's own refusal, `{ error, code }`
with both, such as `gui_unavailable`, is shown the same way; any other 5xx
(a proxy's page, or JSON without a `code`), or no answer, is shown as the
installation not answering, with `code` `unreachable`.

Text the installation sends, such as a tenant's name, is printed with any
control character written as a visible escape (`\x1b`), so it cannot move
the cursor or change the terminal. The same goes for the characters that
reorder or hide text: bidirectional overrides and isolates, zero-width
marks, line and paragraph separators and the byte-order mark. `--json` writes the same characters, which
JSON itself leaves as they are, as `\uNNNN` escapes; the JSON decodes to the
text MGM sent.

## Development

- `src/__tests__/boundary.test.ts` holds what the CLI imports: its own files,
  `node:` built-ins, and three modules of the app, the client-safe GUI
  contract (`src/lib/gui/contract.ts`), the pasted-code codec
  (`src/lib/auth/pasted-code.ts`) and the discovery answer's type
  (`src/lib/auth/discovery-answer.ts`). It also type-checks the sources with
  this package's `tsconfig.json` (Node.js types, no DOM, only syntax Node.js
  can strip), so a contract change that breaks the CLI fails in the same
  pull request.
- `npm test -- --project cli` runs the unit tests.
  `src/__tests__/reads.test.ts` runs the read commands against the stand-in
  installation in `src/__tests__/fake-installation.ts`, which answers the
  GUI host's routes as the host does for the cases the commands depend on,
  and answers an agent token as middleware and the host do.
  `src/__tests__/mcp.test.ts` runs `mgm mcp` against it, pins the bridge's
  tools and their routes, and runs the command from its sources over real
  standard input and output, against the stand-in served by a small HTTP
  server on this computer.
  `src/__tests__/do.test.ts` runs `mgm do` against the stand-in with a
  scripted terminal, and the command from its sources with piped standard
  input, which is no terminal; `src/__tests__/step.test.ts` tests the step's
  pure parts and the no-echo prompt.
  `src/__tests__/cli.db.test.ts` runs `login`, `whoami` and `logout`, and
  `mgm do` on a human-only typed action, against a local Supabase with the
  installation's routes in process; it runs in the `rls` project.
- `src/act/` holds every rule `mgm do` runs an action by, and is code-owned
  (`.github/CODEOWNERS`): the terminal's counterpart of the browser's action
  host.
