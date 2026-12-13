/**
 * The read commands' answers as text for a person (reads.ts holds the
 * commands; --json prints their answers as they are). Values are printed
 * by their `text`, which the installation formatted for the person's
 * locale, currency and time zone; the typed values are in --json.
 */
import type { ActionRef, CatalogEntry, Inline, LinkRef, Rich, Signal, Value, ViewModel } from "../../../src/lib/gui/contract.ts";
import { refSelector, refSlots } from "./act/refs.ts";
import { type ActionsAnswer, type Opened, type PlacesAnswer, type SearchAnswer, type SignalsAnswer, type ViewAnswer, orgLabel } from "./reads.ts";

/**
 * Characters that can hide or reorder text a person reads: DEL and C1, the
 * invisible formatters (soft hyphen, combining grapheme joiner, Arabic
 * letter mark, Mongolian vowel separator and free variation selectors,
 * zero-width marks, the line and paragraph separators, the bidirectional
 * overrides and isolates, the word joiner and invisible operators), the
 * Hangul and halfwidth fillers, variation selectors, the byte-order mark,
 * the specials before U+FFF9, and all of plane 14 (the tag characters,
 * U+E0000 to U+E007F, hide text in plain sight). The assistant's
 * `safeJson` (src/lib/assistant/model/context.ts, #412) escapes the same
 * set before data reaches a model; if either changes, change both.
 */
const HIDING =
  /[\u007f-\u009f\u00ad\u034f\u061c\u115f\u1160\u17b4\u17b5\u180b-\u180f\u200b-\u200f\u2028-\u202e\u2060-\u206f\u3164\ufe00-\ufe0f\ufeff\uffa0\ufff0-\ufff8]|[\u{e0000}-\u{effff}]/u;

/**
 * `text` with every control character written as a visible escape: C0
 * (newline and tab included), DEL, C1 and the soft hyphen as `\xNN`, and the
 * other characters of `HIDING` as `\uNNNN` (`\u{NNNNN}` above U+FFFF).
 * Names people type into MGM reach the terminal through the text output,
 * and an escape sequence in one could retitle the terminal, write the
 * clipboard or forge a line. cli.ts passes every line it prints in text
 * mode through this, and --json output through jsonSafe; if cli.ts comes to
 * print text outside print(), printRead() or its error path, route it
 * through one of them too. The result holds no control character, so
 * applying it again changes nothing.
 */
export function terminalSafe(text: string): string {
  return text.replace(new RegExp(`[\\u0000-\\u001f]|${HIDING.source}`, "gu"), (c) => {
    const n = c.codePointAt(0)!;
    if (n <= 0xff) return `\\x${n.toString(16).padStart(2, "0")}`;
    return n <= 0xffff ? `\\u${n.toString(16).padStart(4, "0")}` : `\\u{${n.toString(16)}}`;
  });
}

/**
 * JSON text with the characters terminalSafe escapes and JSON.stringify
 * leaves raw (`HIDING`: DEL, C1 such as U+009B, the bidirectional overrides
 * and isolates, the other invisible characters) written as `\uNNNN`, one
 * escape per UTF-16 unit, so a tag character becomes its surrogate pair. JSON.stringify escapes only C0, `"` and
 * `\`, so a name typed into MGM could otherwise still reach a terminal
 * through `--json`. These characters can only stand inside a JSON string,
 * so the result is valid JSON that decodes to the same value.
 */
export function jsonSafe(json: string): string {
  return json.replace(new RegExp(HIDING.source, "gu"), (c) =>
    Array.from({ length: c.length }, (_, i) => `\\u${c.charCodeAt(i).toString(16).padStart(4, "0")}`).join(""),
  );
}

/**
 * `href` as one shell word, to paste after `mgm view` or `mgm open`: as it
 * is when it holds only characters no shell reads specially, else in single
 * quotes, so a query's `?` (a glob in zsh) or `&` stays part of the link.
 * Every word a printed command takes from an installation's answer (a
 * link, an action id, a --param or --label value) goes through it, since
 * the installation chooses that text and a person or an assistant may run
 * the command as printed.
 */
export function shellWord(href: string): string {
  // `=` may not lead an unquoted word: zsh replaces `=name` with the path of
  // the command `name` (its EQUALS option, on by default).
  return /^[A-Za-z0-9/._:@%+,-][A-Za-z0-9/._:@%+=,-]*$/.test(href) ? href : `'${href.replace(/'/g, "'\\''")}'`;
}

/**
 * `flag` and its value as the command line reads them: one word joined by
 * `=` when the value starts with `-`, which the command's argument parser
 * (node:util parseArgs, strict) refuses as a separate word, else two.
 */
export function flagWords(flag: string, value: string): string {
  return value.startsWith("-") ? `${flag}=${shellWord(value)}` : `${flag} ${shellWord(value)}`;
}

/** A value's display text, with the marks the contract asks for. */
export function valueText(value: Value): string {
  const marks = [value.derived ? "derived" : null, value.synthetic ? "synthetic" : null].filter((m) => m !== null);
  const text = value.t === "empty" && value.text === "" ? "-" : value.text;
  return marks.length > 0 ? `${text} (${marks.join(", ")})` : text;
}

function inlineText(inline: Inline): string {
  if (typeof inline === "string") return inline;
  if ("value" in inline) return valueText(inline.value);
  if ("link" in inline) return `${inline.text} (${inline.link})`;
  return `${inline.unverified} (unverified)`;
}

function richText(rich: Rich): string[] {
  return rich.map((block) => ("p" in block ? block.p.map(inlineText).join("") : `- ${block.li.map(inlineText).join("")}`));
}

/** Rows of cells padded into columns. */
function table(cells: string[][], indent = "  "): string[] {
  const rows = cells.map((row) => row.map(terminalSafe));
  const widths: number[] = [];
  for (const row of rows) row.forEach((cell, i) => (widths[i] = Math.max(widths[i] ?? 0, cell.length)));
  return rows.map((row) => `${indent}${row.map((cell, i) => (i === row.length - 1 ? cell : cell.padEnd(widths[i]))).join("  ")}`.trimEnd());
}

function linkTarget(link: LinkRef, installation: string): string {
  return link.href.startsWith("/") ? `${installation}${link.href}` : link.href;
}

function orgLine(org: ViewAnswer["org"]): string {
  return org === null ? "Organization: none (this answer is not about one organization)" : `Organization: ${orgLabel(org)}`;
}

export function placesText(answer: PlacesAnswer): string[] {
  if (answer.tenant_only) {
    const lines = ["Your account reaches no organization. Your own units:"];
    lines.push(...(answer.places.length > 0 ? table(answer.places.map((p) => [p.label, p.href ? shellWord(p.href) : ""])) : ["  (none)"]));
    return lines;
  }
  const lines = [orgLine(answer.org), "", "Organizations you can see:"];
  lines.push(...table(answer.orgs.map((o) => [o.id === answer.org?.id ? "*" : " ", o.name, o.id])));
  lines.push("", `Places in ${answer.org?.name ?? answer.org?.id}:`);
  if (answer.places.length === 0) lines.push("  (none)");
  const communities = answer.places.filter((p) => p.kind === "community");
  const microgrids = answer.places.filter((p) => p.kind !== "community");
  const rows: string[][] = [];
  for (const community of communities) {
    rows.push([`community  ${community.label}`, community.id]);
    for (const grid of microgrids.filter((m) => m.parent === community.id)) rows.push([`  ${grid.kind}  ${grid.label}`, grid.id]);
  }
  for (const grid of microgrids.filter((m) => !communities.some((c) => c.id === m.parent))) rows.push([`${grid.kind}  ${grid.label}`, grid.id]);
  lines.push(...table(rows));
  return lines;
}

function bodyText(model: ViewModel): string[] {
  const lines: string[] = [];
  switch (model.kind) {
    case "collection": {
      const body = model.body;
      if (body.filters?.length) lines.push(`Filters: ${body.filters.map((f) => (f.current ? `[${f.label}]` : f.label)).join("  ")}`);
      if (body.rows.length === 0) {
        lines.push(body.empty.title);
        if (body.empty.text) lines.push(body.empty.text);
        break;
      }
      const header = body.columns.map((c) => c.label);
      const rows = body.rows.map((row) => body.columns.map((c) => (row.cells[c.key] ? valueText(row.cells[c.key]) : "")));
      const hasLink = body.rows.some((row) => row.href);
      lines.push(...table(hasLink ? [[...header, ""], ...rows.map((r, i) => [...r, body.rows[i].href ? shellWord(body.rows[i].href!) : ""])] : [header, ...rows]));
      if (body.totals) {
        lines.push("", "Totals:");
        lines.push(...table(Object.entries(body.totals).map(([key, value]) => [body.columns.find((c) => c.key === key)?.label ?? key, valueText(value)])));
      }
      if (body.next) lines.push("", `More: mgm view ${shellWord(body.next)}`);
      break;
    }
    case "record":
      for (const section of model.body.sections) {
        if (section.title) lines.push(section.title);
        lines.push(...table(section.fields.map((f) => [`${f.label}:`, valueText(f.value)])));
        lines.push("");
      }
      if (lines[lines.length - 1] === "") lines.pop();
      break;
    case "metrics":
      lines.push(...table(model.body.tiles.map((t) => [`${t.label}:`, valueText(t.value), t.status ? valueText(t.status) : "", t.hint ?? ""])));
      for (const series of model.body.series ?? []) {
        const points = series.points;
        const last = [...points].reverse().find(([, v]) => v !== null);
        lines.push(
          `${series.label}: ${points.length} points${points.length > 0 ? `, ${points[0][0]} to ${points[points.length - 1][0]}` : ""}${last ? `; last ${last[1]} ${series.unit} at ${last[0]}` : ""} (mgm view --json has them all)`,
        );
      }
      break;
    case "feed":
      for (const entry of model.body.entries) {
        lines.push(`${entry.at}  ${entry.author.name}:`);
        lines.push(...richText(entry.text).map((l) => `  ${l}`));
        if (entry.embed?.type === "view") lines.push(`  View: ${shellWord(entry.embed.href)}`);
        if (entry.embed?.type === "values") lines.push(`  ${entry.embed.values.map(valueText).join("  ")}`);
      }
      if (model.body.entries.length === 0) lines.push("(no entries)");
      break;
    case "flow":
      lines.push(...table(model.body.steps.map((s) => [`[${s.state}]`, s.title, s.detail ?? "", s.href ? shellWord(s.href) : ""])));
      break;
  }
  return lines;
}

/**
 * How to run one of a view's controls: a ready `mgm do … --from` command,
 * with the --param and --label that pick it when the view offers the
 * action more than once (refSelector in act/refs.ts), or why it cannot run
 * now. A proposal is never offered as a command (act/refs.ts refuses it),
 * nor is a control that nothing on the command line tells apart from
 * another.
 */
function refCommand(ref: ActionRef, refs: readonly ActionRef[], href: string): string {
  if (ref.provenance) return "proposed: review it on the page";
  if (!ref.enabled) return `not now: ${ref.reason ?? "unavailable"}`;
  const selector = refSelector(ref, refs);
  if (!selector) return "use the page: another control here is the same";
  const words = selector.params.map(([name, value]) => ` ${flagWords("--param", `${name}=${value}`)}`);
  if (selector.label !== undefined) words.push(` ${flagWords("--label", selector.label)}`);
  return `mgm do ${shellWord(ref.action)} --from ${shellWord(href)}${words.join("")}`;
}

export function viewText(answer: ViewAnswer): string[] {
  const { model, installation } = answer;
  const lines = [model.title];
  if (model.subtitle) lines.push(model.subtitle);
  lines.push(orgLine(answer.org));
  if (model.trail.length > 0) lines.push(`Trail: ${model.trail.map((t) => t.label).join(" > ")}`);
  if (model.notice) lines.push(`Note (${model.notice.tone}): ${model.notice.text}`);
  lines.push("", ...bodyText(model));
  if (model.signals) lines.push("", `Signals: ${model.signals.count} (mgm signals lists them)`);
  if (model.links.length > 0) {
    lines.push("", "Links:");
    lines.push(...table(model.links.map((l) => [l.download ? `${l.label} (${l.download.filename})` : l.label, linkTarget(l, installation)])));
  }
  const refs = refSlots(model);
  if (refs.length > 0) {
    lines.push("", "Actions in this view:");
    lines.push(...table(refs.map((ref) => [ref.label, ref.action, refCommand(ref, refs, answer.href)])));
  }
  if (model.attached.length > 0) {
    lines.push("", "Attached views:");
    lines.push(...table(model.attached.map((a) => [a.title, shellWord(a.href)])));
  }
  return lines;
}

function actionLines(entry: CatalogEntry): string[] {
  const starts = entry.humanOnly ? "only a person may start it" : "a client may start it too";
  const facts = [`risk ${entry.risk}`, `confirm ${entry.confirm}`, starts, `repeat ${entry.repeat}`];
  const lines = [`${entry.id}  ${entry.title}`, `  ${facts.join(" · ")}`];
  const { availability } = entry;
  if (availability.available) {
    lines.push("  available: no check refused it");
  } else {
    lines.push("  unavailable:");
    for (const reason of availability.reasons) lines.push(`    ${reason.check} (${reason.code}): ${reason.message}`);
  }
  if (availability.unchecked.length > 0) lines.push(`  not decided: ${availability.unchecked.join(", ")}`);
  if (!entry.targeted) lines.push("  offered only from a view that links it");
  return lines;
}

export function actionsText(answer: ActionsAnswer): string[] {
  if (answer.tenant_only) {
    return ["No actions. Your account reaches no organization, and the views of your own units offer none."];
  }
  const lines = [orgLine(answer.org)];
  if (answer.entities.length > 0) lines.push(`On: ${answer.entities.map((e) => `${e.kind}:${e.id}`).join(", ")}`);
  lines.push("");
  if (answer.actions.length === 0) lines.push("No actions.");
  for (const entry of answer.actions) lines.push(...actionLines(entry), "");
  if (lines[lines.length - 1] === "") lines.pop();
  return lines;
}

function signalLine(signal: Signal): string[] {
  const facts = signal.facts?.length ? `  ${signal.facts.map(valueText).join(" · ")}` : "";
  return [`[${signal.severity}] ${signal.title}${facts}`, `  ${signal.kind} · ${signal.at} · mgm open ${shellWord(signal.href)}`];
}

export function signalsText(answer: SignalsAnswer): string[] {
  const s = answer.signals;
  const lines = [orgLine(answer.org)];
  const attention = s.attention !== undefined ? `, ${s.attention} warn or critical` : "";
  lines.push(`Signals: ${s.count}${attention}`, "");
  for (const signal of s.top) lines.push(...signalLine(signal));
  if (s.count > s.top.length) lines.push("", `Showing ${s.top.length} of ${s.count}. Open MGM to see the rest.`);
  if (s.count === 0) {
    if (s.checked.length === 0 && s.unchecked.length === 0) {
      lines.push("No source was checked, so mgm cannot say whether anything needs you.");
    } else {
      lines.push(s.unchecked.length === 0 ? "Nothing needs you: every source answered." : "No signals from the sources that answered.");
    }
  }
  if (s.unchecked.length > 0) {
    lines.push("", `Not checked (did not answer in time), so this is not everything: ${s.unchecked.join(", ")}`);
  }
  return lines;
}

export function searchText(answer: SearchAnswer): string[] {
  const where = answer.org === null ? "" : ` in ${orgLabel(answer.org)}`;
  const lines = [`Search ${answer.prefix}${answer.query}${where}:`];
  if (answer.hits.length === 0) lines.push("  No matches.");
  lines.push(...table(answer.hits.map((h) => [h.kind, h.label, shellWord(h.href)])));
  return lines;
}

export function openedText(answer: Opened): string[] {
  return [answer.url];
}
