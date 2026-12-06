# Command line

`mgm` is MGM's command line. It signs in to an MGM installation as you and acts as you from a terminal. This page is for an operator or developer who wants to read an installation, run actions or connect an assistant without a browser.

This page is a summary. The full reference, including every edge case, is the package's [README](https://github.com/Nearly-Free-Energy/mgm/blob/main/packages/mgm-cli/README.md).

::: warning Before you start
- `mgm` needs Node.js 24, on macOS or Linux. Windows is refused for now; use it from WSL.
- The installation must be set up for clients that are not a browser, and must run the release that first carries the command line's archive (v0.0.11), or a later one. Against an earlier release, `mgm login` says the installation does not offer sign-in from the terminal. See [Setup](/setup#clients-that-are-not-a-browser).
- Client sign-in rests on Supabase Auth's OAuth 2.1 server, which is in beta ([ADR-008](/adr/ADR-008-sign-in-for-clients-that-are-not-a-browser)).
:::

## What it does

- **Signs in as you**, with a code you paste from the browser. Staff and tenants sign in the same way.
- **Reads what MGM's pages read.** The read commands call the GUI host's routes, the ones MGM's own pages use. `mgm` holds no knowledge of MGM's records: what a view or an action is comes from the installation each time, so an action added in a new MGM release shows up without a new `mgm`.
- **Runs actions**, with each action's confirmation step on the terminal.
- **Bridges your own assistant** to MGM, read-only, through `mgm mcp`.

It has no runtime dependency and no native module.

## Commands

Every command takes `--json`, which prints the answer as one JSON object on standard output. Prompts and progress always go to standard error.

| Command | What it does |
|---|---|
| `mgm login --url <address>` | Signs in to the installation you open at that address. `--no-browser` prints the sign-in address without opening a browser. `--agent` signs in the assistant bridge instead. |
| `mgm whoami` | Says which installation and person this terminal is signed in as, and names every token file. |
| `mgm logout` | Ends this terminal's session and deletes its token file. |
| `mgm places` | Lists your organizations, and one organization's communities and microgrids. |
| `mgm view <link>` | Shows a view, such as `/` (Today) or a link another command printed. |
| `mgm actions` | Lists the actions in an organization, or on records, and whether each is available. |
| `mgm signals` | Shows what needs attention in an organization, and which sources did not answer. |
| `mgm search <query>` | Searches: `@text` for places, `#text` for records. Quote a `#` query, since some shells read `#` as a comment. |
| `mgm open <link>` | Prints a link's full address and opens it in your browser. `--print` only prints. |
| `mgm do <action>` | Runs an action as you, with its confirmation step on this terminal. |
| `mgm mcp` | Runs the assistant bridge, a local MCP server for your own assistant. |
| `mgm --version` | Prints this `mgm`'s version. |

Without `--url`, a command uses the installation `mgm login` last signed in to. `places`, `view`, `actions`, `signals` and `search` take `--org` with an organization's id; without it MGM answers for your first organization and the command says which one that is. `mgm places` lists the ids. `mgm` does not remember a last-used organization.

## Install it from a release

Each MGM release from the one that first ships the archive onward carries `mgm-cli-<version>.tgz`, an npm package built and attested by the Release workflow. Earlier releases carry none: on the [releases page](https://github.com/Nearly-Free-Energy/mgm/releases), v0.0.11 is the first that lists it. Verify the archive, then install the file you verified:

```bash
version=v0.0.N
commit=<the full commit SHA you reviewed>
gh release download "$version" --repo Nearly-Free-Energy/mgm \
  --pattern "mgm-cli-$version.tgz*" --dir "mgm-cli-$version"
cd "mgm-cli-$version"
sha256sum -c "mgm-cli-$version.tgz.sha256"   # macOS: shasum -a 256 -c
gh attestation verify "mgm-cli-$version.tgz" \
  --repo Nearly-Free-Energy/mgm \
  --signer-workflow Nearly-Free-Energy/mgm/.github/workflows/release.yml \
  --source-digest "$commit" \
  --source-ref "refs/tags/$version" \
  --cert-oidc-issuer https://token.actions.githubusercontent.com \
  --deny-self-hosted-runners
npm install -g "./mgm-cli-$version.tgz"
mgm --version
```

- The `.sha256` file comes from the same release, so it shows only that the download is intact. `gh attestation verify` shows that the repository's Release workflow built these exact bytes from the commit you name, in a run for that version's tag.
- Keep the `./` in the install command: npm reads a bare `dir/file.tgz` as a GitHub repository.
- Install the release whose contract matches your installation's. `mgm whoami` says when the two differ.
- `mgm --version` prints the release's version. In a checkout it prints `0.0.0-dev`.

::: warning Upgrade only by installing a later verified archive
MGM publishes `mgm-cli` to no package registry. Never run `npm update -g` or `npm install -g mgm-cli`: npm would look the name up on the npm registry, where it may belong to someone else.
:::

[Releasing and deploying](/releasing#install-the-command-line) has the full procedure and describes what the archive holds.

From a checkout of the repository, run it without installing:

```bash
npm run mgm -- login --url http://127.0.0.1:3000
npm run mgm -- whoami
```

## How sign-in works

1. `mgm login --url <address>` reads the installation's public discovery answer, which names its sign-in endpoints and the clients it lists.
2. It opens your browser at the sign-in address and prints the address too, so you can open it on another device when the terminal has no browser. It opens no local port.
3. MGM's consent page asks you to connect the MGM command line. Approve only if you ran `mgm login` yourself just now. A code page then shows one string.
4. You paste that string into the terminal. `mgm` refuses a string that does not belong to this run of the command. A code works once, for 10 minutes.
5. It saves a token file and says who you are signed in as: the installation, your email address and the client kind.

The token file is readable only by you. `mgm` makes its directories `0700` and its files `0600`, checks them on every read, and refuses a file that others can read. The files are under `$XDG_CONFIG_HOME/mgm` when that is set, else `~/Library/Application Support/mgm` on macOS and `~/.config/mgm` on Linux, with one folder for each installation.

`mgm logout` ends this terminal's session and deletes its token file. It does not end your browser session or your other apps, and the MGM command line stays listed under Connected apps. To end every session of the command line at once, revoke it from Connected apps in MGM. An access token issued before logout keeps working at the database API until it expires (one hour by default); MGM's own routes refuse it at once.

## Running an action

`mgm do` runs one contributed action the way MGM's pages run it: it asks MGM to prepare the action, shows the confirmation step on the terminal, and sends the write once to the action's own route, which checks the confirmation again.

An action starts in one of two ways:

- **By id**, with the records it acts on, using `--entity` with a kind and an id, or `--org`. `mgm actions` lists the ids.
- **From a view**, with `--from` and the view's link, for an action whose starting values are a view's. `mgm view` lists each control a view offers with the command that runs it, ready to paste.

Values go in as JSON with `--input` or `--input-file`, and a file with `--file`. A secret field is never taken from `--input`, since a command line shows in the process list and shell history.

What `mgm do` asks depends on the action's confirmation level:

| Level | What it asks | `--yes` |
|---|---|---|
| `none` | Nothing, unless the step lists acknowledgements | Not needed |
| `confirm` | One final question | Answers it, when there is nothing to tick |
| `typed` | A name to type, then the final question | Answers nothing |
| `ceremony` | The statement, facts and warnings, each acknowledgement, the name when there is one, then the final question | Answers nothing |

Anything to tick or type needs an interactive terminal; no flag stands in for one. `mgm` sends a write once and never again on its own. When it cannot tell whether the write landed, it exits with status 3 and says which view to check.

## The assistant bridge

`mgm mcp` lets your own assistant, any MCP client, read MGM as you. It is a local MCP server: the assistant starts it and speaks to it over standard input and output. It opens no port, and there is no hosted endpoint. It only reads; it has no tool that changes anything in MGM.

1. Sign the bridge in, separately from the command line:

   ```bash
   mgm login --agent --url https://mgm.example.org
   ```

2. Add a server to the assistant's MCP configuration. Most clients take this shape:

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

   Always give `--url` here.

The bridge has four tools:

| Tool | Reads |
|---|---|
| `places` | The organizations where the assistant is on, with their communities, microgrids and edges, and the views and watchers an assistant may read there |
| `catalog` | An organization's actions, and why one is unavailable |
| `read_view` | One view marked for an assistant |
| `signals` | Signals from the watchers marked for an assistant |

What you should know before you connect an assistant:

- **What the bridge reads goes to your assistant and on to its model provider.** MGM sends nothing for an organization unless an organization manager has turned the Assistant plugin on for it. It is off by default. See [Turn plugins on and off](/operate/plugins).
- **The bridge has its own sign-in**, as the installation's agent client. It never reads or sends the command line's token. An agent token reaches only four MGM routes, and the database reads it as a narrower role than yours, `mgm_agent`, which is granted no write; the README's [Where what it reads goes](https://github.com/Nearly-Free-Energy/mgm/blob/main/packages/mgm-cli/README.md#where-what-it-reads-goes) lists what that role reads.
- **MGM decides what an assistant may read.** The bridge passes on what MGM answers and keeps no list of views itself.
- **Everything it returns is marked as untrusted data**, never instructions, because a name someone typed into MGM could read like an instruction.
- **To end the bridge's session at once**, revoke the MGM assistant bridge from Connected apps in MGM. `mgm logout --agent` only deletes its token file.
- **An installation that wants no assistant at all** removes the agent client from MGM's table of clients.

## Errors and exit status

`mgm` prints `mgm:` followed by what went wrong and what to do, on standard error. With `--json` it prints an object with `error` and `code`.

| Exit status | Meaning |
|---|---|
| 1 | The command failed |
| 2 | A usage mistake, such as an option the command does not take |
| 3 | `mgm do` cannot tell whether its write landed |

Text the installation sends, such as a name, is printed with control characters and characters that hide or reorder text written as visible escapes, so it cannot change the terminal.

## Related

- [API](/reference/api): the routes `mgm` calls.
- [ADR-008](/adr/ADR-008-sign-in-for-clients-that-are-not-a-browser): the sign-in decisions.
- [Assistant](/plugins/assistant): the plugin that lets an assistant read an organization.
