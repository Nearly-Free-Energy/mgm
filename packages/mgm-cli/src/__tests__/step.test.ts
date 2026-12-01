/**
 * The confirmation step's pure parts (act/step.ts, act/prepared.ts,
 * act/refs.ts) and the terminal (act/terminal.ts): the confirmation built
 * as the browser's required() builds it, the same-action check of a new
 * round, the prepared answer's checks, where an action may start, and a
 * secret prompt that echoes nothing.
 */
import { PassThrough, Writable } from "node:stream";
import { describe, expect, it } from "vitest";
import type { PreparedAction, ViewModel } from "../../../../src/lib/gui/contract.ts";
import { LEVEL_ORDER, fieldsOf, parsePrepared, sameAction, withoutKeys } from "../act/prepared.ts";
import { refSlots, startsById } from "../act/refs.ts";
import { confirmationOf, needsTerminal, sendsConfirmation, unshowable } from "../act/step.ts";
import { isInteractive, terminalFor, terminalOn } from "../act/terminal.ts";
import { preparedAction } from "./fake-installation.ts";

const prepared = (overrides: Record<string, unknown> = {}) => preparedAction("billing.close-period", "Close period", overrides) as unknown as PreparedAction;
const ceremony = {
  type: "ceremony",
  statement: "s",
  facts: [],
  warnings: [],
  acknowledgements: [
    { id: "a", label: "A" },
    { id: "b", label: "B" },
  ],
  typed: "October 2026",
  digest: "d",
};

describe("confirmationOf, as required() in the browser's action host", () => {
  const action = prepared({ confirm: "ceremony", ceremony });

  it("carries the digest, every acknowledgement and the prepared name, trimmed typing matched exactly", () => {
    expect(confirmationOf(action, { acknowledged: new Set(["b", "a"]), typed: " October 2026 " })).toEqual({ digest: "d", acknowledged: ["a", "b"], typed: "October 2026" });
    expect(confirmationOf(action, { acknowledged: new Set(["a", "b"]), typed: "october 2026" })).toBeNull();
    expect(confirmationOf(action, { acknowledged: new Set(["a"]), typed: "October 2026" })).toBeNull();
    expect(confirmationOf(action, { acknowledged: new Set(["a", "b", "c"]), typed: "October 2026" })).toBeNull();
  });

  it("asks every acknowledgement at confirm too, but no name there", () => {
    const confirm = prepared({ confirm: "confirm", ceremony });
    expect(confirmationOf(confirm, { acknowledged: new Set(), typed: "" })).toBeNull();
    expect(confirmationOf(confirm, { acknowledged: new Set(["a", "b"]), typed: "" })).toEqual({ digest: "d", acknowledged: ["a", "b"] });
    expect(needsTerminal(confirm)).toBe(true);
    expect(needsTerminal(prepared({ confirm: "confirm" }))).toBe(false);
    expect(needsTerminal(prepared({ confirm: "ceremony", ceremony: { ...ceremony, acknowledgements: [], typed: undefined } }))).toBe(true);
  });

  it("is sent only at the typed and ceremony levels", () => {
    expect(LEVEL_ORDER.filter(sendsConfirmation)).toEqual(["typed", "ceremony"]);
  });

  it("refuses a name or label the terminal cannot show as it is", () => {
    expect(unshowable(action)).toBeNull();
    expect(unshowable(prepared({ confirm: "typed", ceremony: { ...ceremony, typed: "Oct\u0007ober" } }))).toBe("the name to type");
    expect(unshowable(prepared({ confirm: "confirm", ceremony: { ...ceremony, acknowledgements: [{ id: "x", label: "\u202eA" }] } }))).toBe("an acknowledgement");
  });
});

describe("sameAction, for a new round", () => {
  const first = prepared({ confirm: "typed", bound: { b: "1", a: "2" } });
  it("takes the same action, route, method and bound fields at no weaker level", () => {
    expect(sameAction(first, prepared({ confirm: "ceremony", bound: { a: "2", b: "1" } }))).toBe(true);
    expect(sameAction(first, prepared({ confirm: "confirm", bound: { a: "2", b: "1" } }))).toBe(false);
    expect(sameAction(first, prepared({ confirm: "typed", bound: { a: "2", b: "1" }, path: "/api/other" }))).toBe(false);
    expect(sameAction(first, prepared({ confirm: "typed", bound: { a: "2", b: "1" }, method: "PUT" }))).toBe(false);
    expect(sameAction(first, prepared({ confirm: "typed", bound: { a: "3", b: "1" } }))).toBe(false);
  });
});

describe("parsePrepared", () => {
  const read = (body: unknown) => () => parsePrepared(body, "billing.close-period", "https://mgm.example.org");
  it("takes an answer as the contract shapes it, and one from before repeat was added", () => {
    expect(read(prepared())).not.toThrow();
    const { repeat, ...older } = prepared() as unknown as Record<string, unknown>;
    void repeat;
    expect(read(older)).not.toThrow();
  });

  it.each([
    ["another action", { spec: { id: "billing.other" } }, "spec.id"],
    ["a level weaker than the action's", { confirm: "none", spec: { confirm: "confirm" } }, "confirm"],
    ["a path off the API", { path: "/api/a/../b" }, "path"],
    ["a path with a query", { path: "/api/a?x=1" }, "path"],
    ["a page path", { path: "/billing" }, "path"],
    ["a GET", { method: "GET" }, "method"],
    ["a bound value that is not text", { bound: { a: 1 } }, "bound"],
    ["an acknowledgement without an id", { ceremony: { ...ceremony, acknowledgements: [{ label: "A" }] } }, "ceremony.acknowledgements"],
    ["too many codes to prepare again on", { prepareAgainOn: Array(9).fill("x") }, "prepareAgainOn"],
    ["an unknown repeat", { repeat: "twice" }, "repeat"],
    ["a file without its limits", { spec: { file: { field: "f", label: "F", accept: [] } } }, "spec.file"],
  ])("refuses %s", (_name, overrides, field) => {
    const body: Record<string, unknown> = { ...(prepared() as unknown as Record<string, unknown>), ...overrides };
    const spec = (overrides as { spec?: object }).spec;
    if (spec) body.spec = { ...(prepared().spec as unknown as Record<string, unknown>), ...spec };
    expect(read(body)).toThrow(new RegExp(`cannot read \\(${field.replace(/[.]/g, "\\.")}`));
  });
});

describe("fieldsOf and withoutKeys", () => {
  it("finds writeOnly keys at the top and in unions, the required keys and the secrets' titles", () => {
    const input = {
      type: "object",
      properties: { host: { type: "string" }, password: { type: "string", writeOnly: true, title: "Password" } },
      required: ["host", "password"],
      anyOf: [{ properties: { token: { writeOnly: true } } }],
    };
    expect(fieldsOf(input)).toEqual({ writeOnly: ["password", "token"], required: ["host", "password"], titles: { password: "Password" } });
    expect(withoutKeys({ host: "h", password: "p" }, ["password"])).toEqual({ host: "h" });
  });
});

describe("where an action starts", () => {
  it("by id: startsFrom any, or for an older installation a targeted action", () => {
    expect(startsById({ startsFrom: "any", targeted: false })).toBe(true);
    expect(startsById({ startsFrom: "view", targeted: false })).toBe(false);
    expect(startsById({ targeted: false })).toBe(false);
    expect(startsById({ targeted: true })).toBe(true);
  });

  it("from a view: every slot the host fills", () => {
    const ref = (action: string) => ({ action, params: {}, label: action, enabled: true });
    const collection = {
      kind: "collection",
      actions: [ref("x.model")],
      body: { columns: [], rows: [{ id: "r", cells: {}, actions: [ref("x.row")] }], empty: { title: "", action: ref("x.empty") } },
    } as unknown as ViewModel;
    const flow = { kind: "flow", actions: [], body: { steps: [{ id: "s", title: "", state: "current", action: ref("x.step") }] } } as unknown as ViewModel;
    const feed = {
      kind: "feed",
      actions: [],
      body: {
        entries: [{ id: "e", at: "", author: { kind: "person", name: "" }, text: [], embed: { type: "action", ref: ref("x.embed") } }],
        compose: { action: ref("x.compose"), textField: "t", placeholder: "" },
        stop: ref("x.stop"),
      },
    } as unknown as ViewModel;
    expect(refSlots(collection).map((r) => r.action)).toEqual(["x.model", "x.row", "x.empty"]);
    expect(refSlots(flow).map((r) => r.action)).toEqual(["x.step"]);
    expect(refSlots(feed).map((r) => r.action)).toEqual(["x.compose", "x.stop", "x.embed"]);
  });
});

describe("the terminal", () => {
  /** A stream that keeps what is written to it. */
  function captured() {
    let text = "";
    const stream = new Writable({
      write(chunk, _encoding, done) {
        text += String(chunk);
        done();
      },
    });
    return { stream, text: () => text };
  }

  it("is one only when standard input and standard error are both a TTY", () => {
    const tty = Object.assign(new PassThrough(), { isTTY: true });
    const pipe = new PassThrough();
    expect(isInteractive(tty, tty)).toBe(true);
    expect(isInteractive(pipe, tty)).toBe(false);
    expect(isInteractive(tty, pipe)).toBe(false);
    expect(terminalFor(pipe, tty)).toBeNull();
  });

  it("asks a secret without echoing what is typed", async () => {
    const input = new PassThrough();
    const output = captured();
    const terminal = terminalOn(input, output.stream);
    const answer = terminal.askSecret("Password (not shown): ");
    input.write("hunter2-Kampala\r");
    expect(await answer).toBe("hunter2-Kampala");
    expect(output.text()).toBe("Password (not shown): \n");
  });

  it("echoes an ordinary answer", async () => {
    const input = new PassThrough();
    const output = captured();
    const answer = terminalOn(input, output.stream).ask("Send? [y/N] ");
    input.write("y\r");
    expect(await answer).toBe("y");
    // readline draws the prompt and echoes the answer after it, with cursor moves between.
    expect(output.text()).toMatch(/Send\? \[y\/N\] [^]*y/);
  });

  it("answers null on Ctrl-C and at the end of input", async () => {
    const interrupted = new PassThrough();
    const first = terminalOn(interrupted, captured().stream).askSecret("Password: ");
    interrupted.write("abc\u0003");
    expect(await first).toBeNull();

    const ended = new PassThrough();
    const second = terminalOn(ended, captured().stream).ask("Send? ");
    ended.end();
    expect(await second).toBeNull();
  });
});
