/**
 * The `mgm` command line: reads the arguments, runs a command, and prints
 * what it found, as text or, with `--json`, as one JSON object on stdout.
 * Prompts and progress go to stderr, so stdout carries only the answer.
 */
import { parseArgs } from "node:util";
import { type Deps, type LoggedOut, type SignedIn, type WhoAmI, login, logout, whoami } from "./commands.ts";
import { CliError, Unreachable, messageOf } from "./errors.ts";
import { CLI_CONTRACT, kindLabel } from "./identity.ts";
import { type DoAnswer, doneText, runDo } from "./act/do.ts";
import { serveMcp, streamWriter } from "./mcp.ts";
import { HostRefused, type ReadBase, actions, open, places, search, signals, view } from "./reads.ts";
import { actionsText, jsonSafe, openedText, placesText, searchText, signalsText, terminalSafe, viewText } from "./reads-text.ts";

export type Output = {
  out: (text: string) => void;
  err: (text: string) => void;
  /** Standard input, which `mgm mcp` reads its messages from. */
  input?: NodeJS.ReadableStream;
  /**
   * Standard output as a stream: `mgm mcp` writes to it through
   * streamWriter, waiting out a full buffer, and its errors (the client
   * gone) end the session.
   */
  outStream?: NodeJS.WritableStream;
};

/** What `mgm --version` prints: this mgm's version (version.ts). */
export type About = { version: () => string };

export const USAGE = `Usage: mgm <command> [options]

Commands:
  login            Sign in to an MGM installation in your browser
  whoami           Say which installation and person this terminal is signed in as
  logout           End this terminal's session and delete its token file
  places           List your organizations and one organization's communities and microgrids
  view <link>      Show a view, such as / or a link another command printed
  actions          List the actions in an organization, or on records, and whether each is available
  signals          Show what needs attention in an organization, and which sources did not answer
  search <query>   Search: @<text> for places and people, "#<text>" for records
  open <link>      Print a link's full address and open it in your browser
  do <action>      Run an action as you, with its confirmation step on this terminal:
                   by id, or --from the view that offers it (mgm view lists them)
  mcp              Run the assistant bridge: a local MCP server on standard input and output,
                   for your own assistant, with its own sign-in (mgm login --agent)

Options:
  --url <address>        The address you open MGM at (login needs it the first time)
  --org <id>             The organization to read (places, view, actions, signals, search);
                         without it, MGM answers for your first organization
  --entity <kind>:<id>   A record to list actions on, or to run one on, up to four of different
                         kinds (actions, do)
  --from <link>          The view whose control starts the action (do)
  --param <name>=<value> Picks one of the view's controls of the action, when it has several (do)
  --label <text>         Picks one by its label, when two have the same --param (do)
  --input <json>         The action's values, as one JSON object; never a secret (do)
  --input-file <path>    The action's values from a file (do)
  --file <path>          The file an action that takes one sends (do)
  --yes                  Answers the last "Send ...?" question of a confirm-level action with
                         nothing to tick; never a typed name or an acknowledgement (do)
  --json                 Print the answer as JSON
  --no-browser           Print the sign-in address without opening a browser (login)
  --agent                Sign in, say who is signed in, or sign out, as the assistant bridge
                         (login, whoami, logout)
  --print                Print the address without opening a browser (open)
  --version              Print this mgm's version
  -h, --help             Show this help

mgm speaks GUI contract ${CLI_CONTRACT}.`;

function signedInText(answer: SignedIn, opening: string): string[] {
  const lines = [
    `${opening} ${answer.installation} as ${answer.email ?? answer.user_id}.`,
    `Client:     ${kindLabel(answer.client_kind)}`,
    `Token file: ${answer.token_file} (readable only by you)`,
    `Contract:   ${answer.contract.cli} (this mgm), ${answer.contract.installation ?? "not reported"} (installation)`,
  ];
  if (answer.contract_note) lines.push("", answer.contract_note);
  return lines;
}

/** whoami's lines: the sign-in, then the other token file, named. */
function whoamiText(answer: WhoAmI): string[] {
  const lines = signedInText(answer, "Signed in to");
  const agent = answer.token_files.agent === answer.token_file;
  if (!agent && answer.token_files.agent) {
    lines.push(`Agent file: ${answer.token_files.agent} (the assistant bridge's own sign-in; mgm whoami --agent)`);
  }
  if (agent && answer.token_files.operator) {
    lines.push(`Operator file: ${answer.token_files.operator} (the command line's sign-in; mgm whoami)`);
  }
  return lines;
}

function loggedOutText(answer: LoggedOut): string[] {
  switch (answer.session) {
    case "not_signed_in":
      return [`Not signed in to ${answer.installation}.`];
    case "ended":
      return [`Signed out of ${answer.installation}. The token file is deleted.`];
    case "already_ended":
      return [`Signed out of ${answer.installation}: the session had already ended. The token file is deleted.`];
    case "not_confirmed":
      return [`The token file for ${answer.installation} is deleted, but the session may still be signed in.`, answer.advice ?? ""];
    case "left_live":
      return [`The assistant bridge's token file for ${answer.installation} is deleted.`, answer.advice ?? ""];
  }
}

/** The options each command takes beyond --url, --json and --help, and how many arguments. */
const COMMANDS: Record<string, { options: string[]; args: [min: number, max: number] }> = {
  login: { options: ["no-browser", "agent"], args: [0, 0] },
  whoami: { options: ["agent"], args: [0, 0] },
  logout: { options: ["agent"], args: [0, 0] },
  places: { options: ["org"], args: [0, 0] },
  view: { options: ["org"], args: [1, 1] },
  actions: { options: ["org", "entity"], args: [0, 0] },
  signals: { options: ["org"], args: [0, 0] },
  search: { options: ["org"], args: [1, Infinity] },
  open: { options: ["print"], args: [1, 1] },
  mcp: { options: [], args: [0, 0] },
  // Never --agent: mgm do runs as the command line's own sign-in (act/do.ts).
  do: { options: ["org", "entity", "from", "param", "label", "input", "input-file", "file", "yes"], args: [1, 1] },
};

/** Refuses an option a command does not take, and a missing or extra argument, as a usage mistake. */
function checkArguments(command: string, extra: string[], values: Record<string, unknown>): void {
  const spec = COMMANDS[command];
  if (!spec) return; // run() answers an unknown command.
  for (const name of ["org", "entity", "no-browser", "print", "agent", "from", "param", "label", "input", "input-file", "file", "yes"]) {
    const value = values[name];
    const given = Array.isArray(value) ? value.length > 0 : value !== undefined && value !== false;
    if (given && !spec.options.includes(name)) throw new CliError("usage", `mgm ${command} does not take --${name}.`, 2);
  }
  // mgm mcp's standard output carries only MCP messages.
  if (command === "mcp" && values.json === true) throw new CliError("usage", "mgm mcp does not take --json: its standard output carries only MCP messages.", 2);
  if (extra.length > spec.args[1]) throw new CliError("usage", `Unexpected argument: ${extra[spec.args[1]]}`, 2);
  const needs = command === "search" ? "a query" : command === "do" ? "an action's id" : "a link";
  if (extra.length < spec.args[0]) throw new CliError("usage", `mgm ${command} needs ${needs}. Run mgm --help.`, 2);
}

/**
 * All of `stream`, as text, or null as soon as it holds more than
 * `maxBytes`, without reading the rest. The bytes are joined before they
 * are decoded, so a character split across chunks survives.
 */
export async function readAll(stream: NodeJS.ReadableStream, maxBytes = Number.POSITIVE_INFINITY): Promise<string | null> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of stream) {
    const bytes = typeof chunk === "string" ? Buffer.from(chunk, "utf8") : Buffer.from(chunk);
    total += bytes.byteLength;
    if (total > maxBytes) return null;
    chunks.push(bytes);
  }
  return Buffer.concat(chunks).toString("utf8");
}

/** Runs `mgm` with `argv` (the arguments after the command name) and answers the exit code. */
export async function run(argv: string[], deps: Deps, output: Output, about: About = { version: () => "unknown" }): Promise<number> {
  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      allowPositionals: true,
      strict: true,
      options: {
        url: { type: "string" },
        org: { type: "string" },
        entity: { type: "string", multiple: true },
        from: { type: "string" },
        param: { type: "string", multiple: true },
        label: { type: "string" },
        input: { type: "string" },
        "input-file": { type: "string" },
        file: { type: "string" },
        yes: { type: "boolean", default: false },
        json: { type: "boolean", default: false },
        "no-browser": { type: "boolean", default: false },
        print: { type: "boolean", default: false },
        agent: { type: "boolean", default: false },
        help: { type: "boolean", short: "h", default: false },
        version: { type: "boolean", default: false },
      },
    });
  } catch (error) {
    output.err(`mgm: ${messageOf(error)}\n\n${USAGE}\n`);
    return 2;
  }
  const { values, positionals } = parsed;
  const [command, ...extra] = positionals;
  if (values.version && !values.help) {
    if (positionals.length > 0) {
      output.err(`mgm: --version takes no command\n\n${USAGE}\n`);
      return 2;
    }
    const version = about.version();
    output.out(values.json ? `${JSON.stringify({ version }, null, 2)}\n` : `${version}\n`);
    return 0;
  }
  if (values.help || command === undefined || command === "help") {
    output.out(`${USAGE}\n`);
    return command === undefined && !values.help ? 2 : 0;
  }
  // mgm mcp refuses --json, and its errors go to standard error whatever
  // was given: its standard output carries only MCP messages.
  const json = values.json === true && command !== "mcp";
  /**
   * Prints the answer as JSON, or as the lines `lines` builds, which runs
   * only in text mode. Both carry names and links the installation sent, so
   * text-mode lines go through terminalSafe and JSON through jsonSafe.
   */
  const print = (answer: object, lines: () => string[]) =>
    output.out(json ? `${jsonSafe(JSON.stringify(answer, null, 2))}\n` : `${lines().map(terminalSafe).join("\n")}\n`);
  /**
   * A read command's answer, with the contract note on stderr when there
   * is one (it is in the JSON already). reads.ts checks the fields it reads
   * itself and refuses an answer without them as bad_answer. The text
   * formatters read further fields as the contract types them, so an answer
   * shaped otherwise (most likely from an installation on another contract
   * version) fails there; that is refused as bad_answer with the contract
   * note, and --json, which formats nothing, still prints it as it came.
   */
  const printRead = (answer: ReadBase, command: string, lines: () => string[]) => {
    let text: string[] = [];
    if (!json) {
      try {
        text = lines();
      } catch (error) {
        const note = answer.contract_note ? ` ${answer.contract_note}` : "";
        throw new CliError(
          "bad_answer",
          `${answer.installation} answered mgm ${command} with something mgm cannot show as text (${messageOf(error)}).${note} mgm ${command} --json prints the answer as it came.`,
        );
      }
    }
    print(answer, () => text);
    if (!json && answer.contract_note) output.err(`mgm: ${terminalSafe(answer.contract_note)}\n`);
  };

  try {
    checkArguments(command, extra, values);
    const options = { url: values.url };
    const org = values.org;
    const kind = values.agent === true ? ("agent" as const) : ("operator" as const);
    switch (command) {
      case "login": {
        const loginDeps = values["no-browser"] ? { ...deps, openBrowser: async () => false } : deps;
        const answer = await login(loginDeps, { ...options, kind });
        print(answer, () => signedInText(answer, "Signed in to"));
        return 0;
      }
      case "whoami": {
        const answer = await whoami(deps, { ...options, kind });
        print(answer, () => whoamiText(answer));
        return 0;
      }
      case "logout": {
        const answer = await logout(deps, { ...options, kind });
        print(answer, () => loggedOutText(answer));
        return answer.session === "not_confirmed" ? 1 : 0;
      }
      case "places": {
        const answer = await places(deps, { ...options, org });
        printRead(answer, "places", () => placesText(answer));
        return 0;
      }
      case "view": {
        const answer = await view(deps, { ...options, org, href: extra[0] });
        printRead(answer, "view", () => viewText(answer));
        return 0;
      }
      case "actions": {
        const answer = await actions(deps, { ...options, org, entity: values.entity });
        printRead(answer, "actions", () => actionsText(answer));
        return 0;
      }
      case "signals": {
        const answer = await signals(deps, { ...options, org });
        printRead(answer, "signals", () => signalsText(answer));
        return 0;
      }
      case "search": {
        const answer = await search(deps, { ...options, org, query: extra.join(" ") });
        printRead(answer, "search", () => searchText(answer));
        return 0;
      }
      case "open": {
        const answer = await open(deps, { ...options, href: extra[0], print: values.print === true });
        print(answer, () => openedText(answer));
        if (!json && !values.print) deps.note(answer.opened ? "Your browser should be showing it now." : "No browser to open here: open the address above on any device where you can sign in to MGM.");
        return 0;
      }
      case "do": {
        const answer: DoAnswer = await runDo(deps, extra[0], {
          ...options,
          org,
          entity: values.entity,
          from: values.from,
          param: values.param,
          label: values.label,
          input: values.input,
          inputFile: values["input-file"],
          file: values.file,
          yes: values.yes === true,
          readStdin: output.input ? (maxBytes) => readAll(output.input!, maxBytes) : undefined,
        });
        print(answer, () => doneText(answer));
        if (!json && answer.contract_note) output.err(`mgm: ${terminalSafe(answer.contract_note)}\n`);
        return 0;
      }
      case "mcp": {
        if (!output.input) throw new CliError("usage", "mgm mcp needs standard input.", 2);
        const write = output.outStream ? streamWriter(output.outStream) : output.out;
        await serveMcp(deps, options, { input: output.input, output: output.outStream, write, log: (line) => output.err(`${terminalSafe(line)}\n`) });
        return 0;
      }
      default:
        throw new CliError("usage", `Unknown command: ${command}. Run mgm --help.`, 2);
    }
  } catch (error) {
    const failure =
      error instanceof HostRefused
        ? { message: error.message, code: error.hostCode, status: error.status, exit: error.exitCode }
        : error instanceof CliError
        ? { message: error.message, code: error.code, exit: error.exitCode }
        : error instanceof Unreachable
          ? { message: `${error.message}. Check the address and your connection, then try again.`, code: "unreachable", exit: 1 }
          : { message: `Something went wrong: ${messageOf(error)}`, code: "unexpected", exit: 1 };
    if (json) {
      const body = { error: failure.message, code: failure.code, ...("status" in failure ? { status: failure.status } : {}) };
      output.out(`${jsonSafe(JSON.stringify(body, null, 2))}\n`);
    } else output.err(`mgm: ${terminalSafe(failure.message)}\n`);
    return failure.exit;
  }
}
