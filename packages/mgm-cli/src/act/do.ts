/**
 * `mgm do` (RFC #259 § 4, #299): runs a contributed action from the
 * terminal as the signed-in person. It holds no domain logic: it reads the
 * catalog or a view at run time, asks `POST /api/gui/prepare`, runs the
 * confirmation step on the terminal, and sends the write to the action's
 * own route, which checks the confirmation again (ADR-006 decision 10).
 *
 *   mgm do <id> [--entity <kind>:<id>]... [--org <id>]
 *   mgm do <id> --from <view link> [--param <name>=<value>]... [--label <text>]
 *     [--input <json> | --input-file <path>] [--file <path>] [--yes]
 *
 * The rules, each mirrored from the browser's action host
 * (src/lib/gui/host/client/action-host.tsx) where it has one:
 *   - The command line's own sign-in only: the token file is read with the
 *     kind "operator", written here literally, never the assistant
 *     bridge's (cli.ts refuses --agent for this command). MGM refuses an
 *     agent client at prepare too, but this does not lean on that.
 *   - By id only an action whose catalog entry may start there (refs.ts);
 *     from a view, one ActionRef of it, never a proposal.
 *   - No provenance is ever sent: an action the person starts is not a
 *     proposal.
 *   - Every acknowledgement is ticked, at any level; the name is typed
 *     when the ceremony names one; and the step ends with an explicit
 *     "Send …? [y/N]". `--yes` answers only that last question, only at the
 *     confirm level with nothing to tick, and only in the first round.
 *     Anything to tick or type needs an interactive terminal (terminal.ts),
 *     and no flag stands in for one.
 *   - The confirmation sent is built from the prepared ceremony alone
 *     (step.ts), and only for the typed and ceremony levels.
 *   - A secret field (writeOnly) comes only from --input-file or a prompt
 *     that does not echo. It is never printed, never in --json, never sent
 *     to prepare, and never written to disk; it stays in memory for a new
 *     round's send.
 *   - The write is sent once (send.ts). A 409 whose code the prepared
 *     action lists in prepareAgainOn prepares it again and asks again, as a
 *     new round; nothing is sent without a fresh answer. A lost answer ends
 *     with exit status 3, naming where to check.
 *
 * Code-owned with the rest of this folder (.github/CODEOWNERS).
 */
import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { basename, extname } from "node:path";
import type { CatalogEntry, Confirmation, Json, PreparedAction, Repeat } from "../../../../src/lib/gui/contract.ts";
import type { Deps } from "../commands.ts";
import { CliError, messageOf } from "../errors.ts";
import { send } from "../http.ts";
import { CLI_CONTRACT, contractNote } from "../identity.ts";
import { type ActionsAnswer, CATALOG, HostRefused, type ReadBase, actions, hostGet, orgLabel, refusalOf, signedInFile, view } from "../reads.ts";
import { shellWord, terminalSafe } from "../reads-text.ts";
import { loginCommand } from "../session.ts";
import type { TokenFile } from "../store.ts";
import { fieldsOf, isRecord, parsePrepared, sameAction, withoutKeys } from "./prepared.ts";
import { chooseRef, missingEntities, paramPairs, refuseKeyed, startsById } from "./refs.ts";
import { type Payload, type Sent, sendWrite } from "./send.ts";
import { type Terminal, terminalFor } from "./terminal.ts";
import { acknowledgementsOf, confirmationOf, needsTerminal, sendsConfirmation, stepLines, typedNameOf, unshowable } from "./step.ts";

const PREPARE = "/api/gui/prepare";
/** The token file `mgm do` reads: the command line's own, never the assistant bridge's. */
const OPERATOR = "operator" as const;
/** The longest --input-file or standard input read. */
const MAX_INPUT_BYTES = 1_000_000;

export type DoOptions = {
  url?: string;
  org?: string;
  entity?: string[];
  from?: string;
  param?: string[];
  /** With --from: the label of the control to run, when its params do not tell it apart. */
  label?: string;
  input?: string;
  inputFile?: string;
  file?: string;
  yes?: boolean;
  /** All of standard input, for --input-file -, or null once it holds more than `maxBytes`. */
  readStdin?: (maxBytes: number) => Promise<string | null>;
};

/** What `mgm do` answers when the route did the action. */
export type DoAnswer = ReadBase & {
  action: string;
  title: string;
  method: PreparedAction["method"];
  path: string;
  result: { message?: string; href?: string; signals?: true };
};

/** Where the action started, which says what to prepare and where to look afterwards. */
type Start = {
  action: string;
  params: Record<string, string>;
  /** The ref's prefill, sent to the first prepare; never the person's values. */
  prefill?: Json;
  /** A command that shows where the action is, for a lost answer. */
  check: string;
  /** The page to finish on when the terminal cannot. */
  page: string;
  base: ReadBase;
};

/** The person's values and where they came from. */
type Given = { values: Record<string, Json>; source: "none" | "argv" | "file" | "stdin" };

function usage(message: string): CliError {
  return new CliError("usage", message, 2);
}

function parseValues(text: string, from: string): Record<string, Json> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    // The parser's own message quotes the text around the fault, which may
    // be a secret (an --input-file is where secrets go), so it is never shown.
    throw usage(`${from} is not valid JSON. Give the values as one JSON object, such as '{"name": "Kisoro"}'.`);
  }
  if (!isRecord(parsed)) throw usage(`${from} must be one JSON object of the action's values.`);
  return parsed;
}

async function givenValues(o: DoOptions): Promise<Given> {
  if (o.input !== undefined && o.inputFile !== undefined) throw usage("Give --input or --input-file, not both.");
  if (o.input !== undefined) return { values: parseValues(o.input, "--input"), source: "argv" };
  if (o.inputFile === undefined) return { values: {}, source: "none" };
  if (o.inputFile === "-") {
    if (!o.readStdin) throw usage("--input-file - needs standard input.");
    const text = await o.readStdin(MAX_INPUT_BYTES);
    if (text === null) throw usage("Standard input holds more than mgm reads as values.");
    return { values: parseValues(text, "Standard input"), source: "stdin" };
  }
  let text: string;
  try {
    const bytes = await readAtMost(o.inputFile, MAX_INPUT_BYTES);
    if (bytes === null) throw usage(`${o.inputFile} holds more than mgm reads as values.`);
    text = Buffer.from(bytes).toString("utf8");
  } catch (error) {
    if (error instanceof CliError) throw error;
    throw usage(`mgm cannot read ${o.inputFile}: ${messageOf(error)}`);
  }
  return { values: parseValues(text, o.inputFile), source: "file" };
}

/** The media types the file's extension names, for the host's own pre-check (the route checks again). */
const MEDIA_TYPES: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".svg": "image/svg+xml",
  ".pdf": "application/pdf",
  ".csv": "text/csv",
  ".json": "application/json",
  ".txt": "text/plain",
};

/**
 * The file at `path`, or null when it holds more than `maxBytes`: its size
 * is checked before it is read, and no more than one byte past the limit is
 * read, in case it grows in between.
 */
async function readAtMost(path: string, maxBytes: number): Promise<Uint8Array<ArrayBuffer> | null> {
  const handle = await open(path, constants.O_RDONLY | constants.O_NONBLOCK);
  try {
    const info = await handle.stat();
    if (!info.isFile()) throw new Error("not a file");
    if (info.size > maxBytes) return null;
    // Sized from the file, one byte over, so a file that grew since is seen.
    const buffer = new Uint8Array(new ArrayBuffer(info.size + 1));
    let length = 0;
    while (length < buffer.byteLength) {
      const { bytesRead } = await handle.read(buffer, length, buffer.byteLength - length, null);
      if (bytesRead === 0) break;
      length += bytesRead;
    }
    if (length > info.size) throw new Error("it changed while being read");
    return buffer.slice(0, length);
  } finally {
    await handle.close();
  }
}

/** The file given with --file: its size, name and media type, checked before prepare; its bytes are read only once the action's own limit is known. */
type Upload = { path: string; size: number; name: string; type: string };

async function readUpload(path: string | undefined): Promise<Upload | null> {
  if (path === undefined) return null;
  let size: number;
  try {
    // Opened, not only looked up, so a file mgm may not read is refused before prepare.
    const handle = await open(path, constants.O_RDONLY | constants.O_NONBLOCK);
    try {
      const info = await handle.stat();
      if (!info.isFile()) throw new Error("not a file");
      size = info.size;
    } finally {
      await handle.close();
    }
  } catch (error) {
    throw usage(`mgm cannot read ${path}: ${messageOf(error)}`);
  }
  return { path, size, name: basename(path), type: MEDIA_TYPES[extname(path).toLowerCase()] ?? "application/octet-stream" };
}

/** The upload's bytes, read once checkPrepared has held its size to the action's limit. */
async function uploadBytes(upload: Upload, maxBytes: number, title: string): Promise<Uint8Array<ArrayBuffer>> {
  let bytes: Uint8Array<ArrayBuffer> | null;
  try {
    bytes = await readAtMost(upload.path, maxBytes);
  } catch (error) {
    throw usage(`mgm cannot read ${upload.path}: ${messageOf(error)}`);
  }
  if (bytes === null) throw usage(`${upload.name} is larger than ${title} takes (${maxBytes} bytes).`);
  return bytes;
}

/** The action's id: "<plugin alias>.<name>", as the catalog lists it. */
function actionId(id: string | undefined): string {
  if (id === undefined || !/^[a-z0-9-]+\.[a-z0-9.-]+$/i.test(id)) {
    throw usage("mgm do needs an action's id, such as billing.delete-period. mgm actions lists them, and mgm view lists a view's.");
  }
  return id;
}

/** POSTs the prepare request with the token file's access token; never `provenance`. */
async function prepare(deps: Deps, file: TokenFile, start: Start, body: Json | undefined): Promise<PreparedAction> {
  const url = new URL(PREPARE, file.installation);
  const request = { action: start.action, params: start.params, ...(body === undefined ? {} : { body }) };
  const res = await send(
    deps.fetch,
    url.toString(),
    {
      method: "POST",
      headers: { authorization: `Bearer ${file.access_token}`, accept: "application/json", "content-type": "application/json" },
      body: JSON.stringify(request),
    },
    { serverErrors: "return" },
  );
  if (res.status !== 200) throw await refusalOf(res, file.installation, PREPARE, OPERATOR);
  let answer: unknown;
  try {
    answer = await res.json();
  } catch {
    answer = null;
  }
  return parsePrepared(answer, start.action, file.installation, start.base.contract_note);
}

/** The catalog entry for `id`, looked up as `mgm actions` looks it up, then in the installation's catalog. */
async function byId(deps: Deps, id: string, o: DoOptions): Promise<Start> {
  const entity = o.entity ?? [];
  const anywhere = entity.length === 0 && o.org === undefined;
  // A staff person who reaches no organization and no unit (a super admin
  // of an installation with no organization yet, among them) is refused
  // the manifest and the organization catalog with 403 gui_no_access
  // (buildManifest and buildActionCatalog in src/lib/gui/host/server/); the
  // installation's catalog below is then still asked, and the refusal is
  // shown only when it refuses too. If the host comes to answer them an
  // empty manifest instead, this catch stops mattering.
  let answer: ActionsAnswer | null = null;
  let noAccess: HostRefused | null = null;
  try {
    answer = await actions(deps, { url: o.url, org: o.org, entity });
  } catch (error) {
    if (!(anywhere && error instanceof HostRefused && error.status === 403 && error.hostCode === "gui_no_access")) throw error;
    noAccess = error;
  }
  let entry: CatalogEntry | undefined = answer?.actions.find((a) => a.id === id);
  let base: ReadBase | null = answer
    ? { installation: answer.installation, org: answer.org, contract: answer.contract, contract_note: answer.contract_note }
    : null;
  // An action no organization holds is listed only in the installation's
  // catalog, to a super admin (anyone else gets a 403, a tenant a 404).
  if (!entry && anywhere) {
    const file = await signedInFile(deps, o.url, OPERATOR);
    try {
      const body = await hostGet(deps, file, CATALOG, [["scope", "installation"]]);
      if (isRecord(body) && body.type === "catalog" && Array.isArray(body.actions)) {
        entry = (body.actions as unknown as CatalogEntry[]).find((a) => a.id === id);
        if (entry) {
          const contract = typeof body.contract === "string" ? body.contract : null;
          base = { installation: file.installation, org: null, contract: { cli: CLI_CONTRACT, installation: contract }, contract_note: contractNote(contract) };
        }
      }
    } catch (error) {
      if (!(error instanceof HostRefused && (error.status === 403 || error.status === 404))) throw error;
    }
  }
  if (!entry || !base) {
    if (noAccess) throw noAccess;
    if (answer?.tenant_only) throw new CliError("no_actions", "No actions. Your account reaches no organization, and the views of your own units offer none.");
    throw new CliError("not_found", `${id} is not an action you can run here. mgm actions lists the ones you can, with --org or --entity for another organization or record.`);
  }
  const where = entity.length > 0 ? entity.map((e) => `--entity ${shellWord(e)}`).join(" ") : o.org !== undefined ? `--org ${shellWord(o.org)}` : "";
  const check = `mgm actions${where ? ` ${where}` : ""}`;
  if (!startsById(entry)) {
    throw new CliError(
      "needs_view",
      `${id} starts from a control in a view, which gives it its starting values. Run mgm view <link> on the page that offers it, then mgm do ${id} --from <link>.`,
    );
  }
  const missing = missingEntities(entry);
  if (missing.length > 0) throw usage(`${id} needs the record${missing.length > 1 ? "s" : ""} it acts on: ${missing.map((k) => `--entity ${shellWord(`${k}:`)}<id>`).join(" ")}.`);
  if (!entry.availability.available) {
    const reasons = entry.availability.reasons.map((r) => `${r.message} (${r.code})`).join(" ");
    throw new CliError("unavailable", `${entry.title} is not available now. ${reasons}`.trim());
  }
  refuseKeyed(id, entry.repeat);
  return { action: id, params: { ...(entry.params ?? {}) }, check, page: `${base.installation}/ (${check} lists the action)`, base };
}

/** The one ref of `id` the view at `href` offers, as --param picks it. */
async function fromView(deps: Deps, id: string, o: DoOptions): Promise<Start> {
  const params = paramPairs(o.param ?? []);
  const answer = await view(deps, { url: o.url, org: o.org, href: o.from });
  const page = `${answer.installation}${answer.href}`;
  const ref = chooseRef(answer.model, id, params, page, o.label);
  const base: ReadBase = { installation: answer.installation, org: answer.org, contract: answer.contract, contract_note: answer.contract_note };
  return { action: id, params: { ...ref.params }, ...(ref.prefill === undefined ? {} : { prefill: ref.prefill }), check: `mgm view ${shellWord(answer.href)}`, page, base };
}

const isYes = (answer: string | null) => answer !== null && /^(y|yes)$/i.test(answer.trim());

function cancelled(why: string): CliError {
  return new CliError("cancelled", `${why} Nothing was sent.`);
}

/** What a send that got no answer may have done, by the action's repeat (ADR-006 decision 11). */
function repeatAdvice(repeat: Repeat | undefined): string {
  if (repeat === "safe") {
    return "Sending it again writes nothing more, but its answer may differ from the first (a 404, a 409 or no_op), so read the view rather than trust a second answer.";
  }
  return "Sending it again may write a second time, so check before you run it again.";
}

/** The route's refusal, in words a person can act on. */
function writeRefusal(installation: string, prepared: PreparedAction, sent: Extract<Sent, { kind: "refused" }>): HostRefused {
  const title = prepared.spec.title;
  let message: string;
  if (sent.plainText && sent.status === 404) {
    message = `${installation} does not offer ${title} in its MGM release (404${sent.message ? `: ${sent.message}` : ""}); ask its operator to upgrade.`;
  } else if (sent.code === null || sent.message === "") {
    message = `${installation} refused ${title} (${sent.status}${sent.message ? `: ${sent.message}` : ""}).`;
  } else {
    message = sent.field ? `${sent.message} (field ${sent.field})` : sent.message;
  }
  if (sent.status === 401) {
    message = `${message.replace(/\.?$/, ".")} ${installation} did not accept this terminal's sign-in. If it has ended, run: ${loginCommand(installation, OPERATOR)}`;
  }
  if (sent.status === 429 && sent.retryAfter) message = `${message.replace(/\.?$/, ".")} Try again after ${sent.retryAfter} seconds.`;
  return new HostRefused(sent.status, sent.code, message, sent.plainText);
}

type Round = {
  round: number;
  note: string | null;
  yes: boolean;
  /** The values came from standard input, so there is no terminal to answer on. */
  stdin: boolean;
  start: Start;
  /** The route's refusal that started this round, which ends the action when it cannot be answered. */
  previous: HostRefused | null;
};

/**
 * Runs one round of the confirmation step and answers the confirmation to
 * send (undefined at the none and confirm levels), or throws when the
 * person did not confirm or could not be asked.
 */
async function confirmRound(deps: Deps, terminal: Terminal | null, prepared: PreparedAction, r: Round): Promise<Confirmation | undefined> {
  const level = prepared.confirm;
  const title = prepared.spec.title;
  const terminalOnly = needsTerminal(prepared);
  // A none-level action with nothing to tick runs at once, as a click does
  // in the browser; a new round is never sent without an answer.
  if (r.round === 1 && level === "none" && !terminalOnly) return undefined;
  const hidden = unshowable(prepared);
  if (hidden) {
    throw new CliError("use_the_page", `${title} asks you to answer ${hidden} exactly, and the terminal cannot show it as it is. Use the page: ${r.start.page}`);
  }
  const yesAnswers = r.yes && r.round === 1 && level === "confirm" && !terminalOnly;
  if (r.stdin && !yesAnswers) {
    throw usage(`--input-file - reads the values from standard input, so there is no terminal to confirm ${title} on. Give the values in a file instead.`);
  }
  if (!terminal) {
    if (r.previous) {
      throw new HostRefused(
        r.previous.status,
        r.previous.hostCode,
        `${r.previous.message.replace(/\.?$/, ".")} MGM prepared ${title} again to be confirmed afresh, which needs an interactive terminal; nothing more was sent.`,
      );
    }
    if (terminalOnly) {
      const what = typedNameOf(prepared) !== undefined ? "type its name" : acknowledgementsOf(prepared).length > 0 ? "tick each acknowledgement" : "confirm it";
      throw new CliError(
        "needs_terminal",
        `${title} asks you to ${what} on an interactive terminal, and no flag stands in for that. Run mgm do in a terminal, or use the page: ${r.start.page}`,
      );
    }
    if (!yesAnswers) {
      throw new CliError("needs_confirmation", `${title} asks to be confirmed. Run mgm do in an interactive terminal to answer, or add --yes.`);
    }
  }
  // Where it is sent, first: the installation and the organization it was
  // started in, as the page shows them in its frame.
  deps.note(terminalSafe(`On ${r.start.base.installation}, ${orgLabel(r.start.base.org)}:`));
  for (const line of stepLines(prepared, r.note)) deps.note(terminalSafe(line));
  if (r.yes && !yesAnswers) {
    deps.note(r.round > 1 ? "--yes answered only the first round: confirm this one yourself." : "--yes does not answer this step: confirm it yourself.");
  }
  const ticked = new Set<string>();
  for (const acknowledgement of acknowledgementsOf(prepared)) {
    if (!isYes(await terminal!.ask(`Tick: ${acknowledgement.label} [y/N] `))) throw cancelled(`Not ticked: ${terminalSafe(acknowledgement.label)}.`);
    ticked.add(acknowledgement.id);
  }
  const name = typedNameOf(prepared);
  let typed = "";
  if (name !== undefined) {
    const answer = await terminal!.ask(`Type ${name} to confirm: `);
    if (answer === null || answer.trim() !== name) throw cancelled("The name typed does not match.");
    typed = answer;
  }
  if (yesAnswers) deps.note(terminalSafe(`Send ${title}? yes (--yes)`));
  else if (!isYes(await terminal!.ask(terminalSafe(`Send ${title}? [y/N] `)))) throw cancelled("Not confirmed.");
  const confirmation = confirmationOf(prepared, { acknowledged: ticked, typed });
  if (!confirmation) throw cancelled("The step was not answered in full.");
  return sendsConfirmation(level) ? confirmation : undefined;
}

/** The checks on a prepared action that hold in every round. */
function checkPrepared(prepared: PreparedAction, given: Given, upload: Upload | null): void {
  refuseKeyed(prepared.spec.id, prepared.repeat);
  const declared = prepared.spec.file;
  if (declared && !upload) throw usage(`${prepared.spec.title} sends a file: give it with --file <path> (${declared.accept.join(", ")}).`);
  if (!declared && upload) throw usage(`${prepared.spec.title} takes no file.`);
  if (declared && upload) {
    if (given.source !== "none") throw usage(`${prepared.spec.title} sends the file alone: give no --input or --input-file.`);
    if (!declared.accept.includes(upload.type)) throw usage(`${upload.name} is not a type ${prepared.spec.title} takes (${declared.accept.join(", ")}).`);
    if (upload.size > declared.maxBytes) throw usage(`${upload.name} is larger than ${prepared.spec.title} takes (${declared.maxBytes} bytes).`);
  }
  const { writeOnly } = fieldsOf(prepared.spec.input);
  const onCommandLine = given.source === "argv" ? writeOnly.filter((key) => Object.hasOwn(given.values, key)) : [];
  if (onCommandLine.length > 0) {
    throw new CliError(
      "secret_on_command_line",
      `${onCommandLine.join(", ")} is secret, and a command line shows in the process list and shell history. Put it in a file given with --input-file, readable only by you, or leave it out to be asked for it without echo. Nothing was sent.`,
      2,
    );
  }
}

/**
 * Runs `mgm do <id>`: finds where the action starts, prepares it, takes the
 * person's values and confirmation, sends it once, and prepares it again as
 * a new round when the route asks. Answers what the route said.
 */
export async function runDo(deps: Deps, id: string | undefined, o: DoOptions): Promise<DoAnswer> {
  const action = actionId(id);
  if (o.from !== undefined && (o.entity ?? []).length > 0) throw usage("Give --from or --entity, not both: a view's control names its records.");
  if (o.from === undefined && (o.param ?? []).length > 0) throw usage("--param picks one of a view's controls: give it with --from.");
  if (o.from === undefined && o.label !== undefined) throw usage("--label picks one of a view's controls: give it with --from.");
  const given = await givenValues(o);
  const upload = await readUpload(o.file);
  // The rule for whether there is a terminal is act/terminal.ts's alone.
  const terminal = deps.stdio ? terminalFor(deps.stdio.stdin, deps.stdio.stderr) : null;

  const start = o.from !== undefined ? await fromView(deps, action, o) : await byId(deps, action, o);
  let file = await signedInFile(deps, o.url, OPERATOR);
  let prepared = await prepare(deps, file, start, start.prefill);
  checkPrepared(prepared, given, upload);

  const { writeOnly, required, titles } = fieldsOf(prepared.spec.input);
  const values: Record<string, Json> = { ...(isRecord(prepared.prefill) ? prepared.prefill : {}), ...given.values };
  delete values.confirmation;
  // A required secret not given is asked for without echo.
  for (const key of writeOnly.filter((k) => required.includes(k) && !Object.hasOwn(values, k))) {
    if (given.source === "stdin") throw usage(`--input-file - leaves no terminal to ask for ${key} on. Give the values in a file instead.`);
    if (!terminal) {
      throw new CliError("needs_terminal", `${prepared.spec.title} needs ${key}, a secret. Give it in a file with --input-file, or run mgm do in an interactive terminal to be asked for it.`);
    }
    const secret = await terminal.askSecret(terminalSafe(`${titles[key] ?? key} (not shown): `));
    if (secret === null) throw cancelled("No value was given.");
    values[key] = secret;
  }

  // Its confirmation depends on the values: prepared again with them, less secrets, before the step.
  if (prepared.prepareWithValues === true) {
    const next = await prepare(deps, file, start, withoutKeys(values, writeOnly));
    if (!sameAction(prepared, next)) throw new CliError("changed", `MGM prepared another action than ${prepared.spec.title} for these values, so nothing was sent. Run mgm do again.`);
    checkPrepared(next, given, upload);
    prepared = next;
  }

  let note: string | null = null;
  let previous: HostRefused | null = null;
  for (let round = 1; ; round += 1) {
    const confirmation = await confirmRound(deps, terminal, prepared, { round, note, yes: o.yes === true, stdin: given.source === "stdin", start, previous });
    let payload: Payload;
    if (upload && prepared.spec.file) {
      const form = new FormData();
      const bytes = await uploadBytes(upload, prepared.spec.file.maxBytes, prepared.spec.title);
      form.append(prepared.spec.file.field, new Blob([bytes], { type: upload.type }), upload.name);
      payload = { form };
    } else {
      const body: Record<string, Json> = { ...values, ...prepared.bound };
      delete body.confirmation;
      if (confirmation) body.confirmation = confirmation as unknown as Json;
      payload = { json: body };
    }
    // A long step may outlast the access token: refreshed just before the write.
    file = await signedInFile(deps, o.url, OPERATOR);
    const sent = await sendWrite(deps.fetch, file, prepared, payload);
    const title = prepared.spec.title;
    if (sent.kind === "done") {
      return {
        ...start.base,
        action,
        title,
        method: prepared.method,
        path: prepared.path,
        result: {
          ...(sent.message === undefined ? {} : { message: sent.message }),
          ...(sent.href === undefined ? {} : { href: sent.href }),
          ...(sent.signals ? { signals: true as const } : {}),
        },
      };
    }
    if (sent.kind === "lost") {
      throw new CliError(
        "answer_lost",
        `${file.installation} did not answer ${title} (${sent.why}), so mgm cannot tell whether it was done. It was sent once, and mgm will not send it again. Check: ${start.check}. ${repeatAdvice(prepared.repeat)}`,
        3,
      );
    }
    if (sent.kind === "not_sent") throw new CliError("not_sent", `${sent.why}. ${title} was not done; nothing was written.`);
    const refusal = writeRefusal(file.installation, prepared, sent);
    // Only the route's own code, read from `code`, prepares it again; the
    // plugin gate's 409 is never declared there, so it ends the action.
    if (!(sent.status === 409 && sent.code !== null && prepared.prepareAgainOn.includes(sent.code))) throw refusal;
    const next = await prepare(deps, file, start, withoutKeys(values, writeOnly));
    if (!sameAction(prepared, next)) throw refusal;
    checkPrepared(next, given, upload);
    prepared = next;
    note = sent.message || "What this action confirms has changed.";
    previous = refusal;
  }
}

/** `mgm do`'s answer as text. */
export function doneText(answer: DoAnswer): string[] {
  const lines = [answer.result.message ?? `Done: ${answer.title}.`];
  if (answer.result.href) lines.push(`See: mgm view ${shellWord(answer.result.href)}`);
  return lines;
}
