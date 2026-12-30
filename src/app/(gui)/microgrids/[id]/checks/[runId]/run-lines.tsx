"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { limitText, suggestStatus } from "@/lib/site-checks/checklist";
import { addPhotoPath, recordResultPath, RESULT_STATUSES, STATUS_LABELS, submitRunPath, type ResultStatus } from "@/lib/site-checks/names";
import { LatestOnlySender } from "@/lib/site-checks/line-sender";
import { canRetry, INVALID_READING, saveView, settledChange, type Save } from "@/lib/site-checks/line-save";
import { shrinkPhoto } from "@/lib/site-checks/shrink";
import type { LineView, PhotoView } from "@/lib/site-checks/read";
import { cn } from "@/lib/utils";

// The run page's lines (RFC #525, docs/site-checks.md § 7 screen 2 and § 8),
// drawn for a 360 px phone first: one card per line, the six statuses as
// big buttons, the reading with its unit, its limits and the status they
// suggest, the comment, and the photos. A line is sent when it changes: a
// status at once, a reading or a comment a moment after the typing stops
// and when the field is left. Each line keeps its own state (saving, saved,
// not saved), and the bar at the top counts the lines left and the lines
// not saved. The status is the engineer's; the suggestion only offers one
// (ADR-013 decision 4). The send queue for a weak signal (keeping unsent
// changes in the browser) is slice 4: until then a line that could not be
// sent says so and is sent again with Retry. A line has at most one send in
// flight, so an older send can never land after a newer one. A reading
// that is not a number is never sent, and its own flag keeps the line
// "not saved" until the reading is fixed, whatever a send in flight answers
// (src/lib/site-checks/line-save.ts). Each send names the line's revision
// as the page last saw it; a line changed on another device since is
// refused, and its card says so without Retry until the page is reloaded.

interface LineState {
  status: ResultStatus;
  reading: string;
  comment: string;
  save: Save;
  problem: string | null;
  invalid: string | null;
  conflict: boolean;
  photos: PhotoView[];
  photoBusy: boolean;
  photoProblem: string | null;
}

const TYPING_PAUSE_MS = 800;

/** What one PUT of a line carries: the whole result (RecordResultBody). */
type RecordBody = { status: ResultStatus; reading: number | null; comment: string | null };

/** A reading as typed ("8,3" or "8.3"), as a number; null for an empty field; NaN for anything else. */
export function readingOf(text: string): number | null {
  const t = text.trim().replace(",", ".");
  if (t === "") return null;
  return /^[-+]?(\d+\.?\d*|\.\d+)(e[-+]?\d+)?$/i.test(t) ? Number(t) : Number.NaN;
}

const STATUS_STYLE: Readonly<Record<ResultStatus, string>> = {
  open: "border-border bg-muted text-foreground",
  meets: "border-border bg-success-muted text-success-fg",
  fails: "border-border bg-destructive-muted text-destructive-fg",
  clarify: "border-border bg-warning-muted text-warning-fg",
  not_applicable: "border-border bg-muted text-muted-foreground",
  monitoring: "border-border bg-warning-muted text-warning-fg",
};

function initial(line: LineView): LineState {
  return {
    status: line.result.status as ResultStatus,
    reading: line.result.reading_value === null ? "" : String(line.result.reading_value),
    comment: line.result.comment ?? "",
    save: "saved",
    problem: null,
    invalid: null,
    conflict: false,
    photos: line.photos,
    photoBusy: false,
    photoProblem: null,
  };
}

export function RunLines({
  runId,
  lines,
  editable,
  submitted,
}: {
  runId: string;
  lines: LineView[];
  editable: boolean;
  submitted: boolean;
}) {
  const router = useRouter();
  const [state, setState] = React.useState<Record<string, LineState>>(() =>
    Object.fromEntries(lines.map((l) => [l.resultId, initial(l)])),
  );
  // One sender per line: at most one PUT in flight, the newest state sent
  // after it, and only the newest answer shown (src/lib/site-checks/line-sender.ts).
  const senders = React.useRef<Record<string, LatestOnlySender<RecordBody>>>({});
  const timers = React.useRef<Record<string, ReturnType<typeof setTimeout>>>({});
  const [submitting, setSubmitting] = React.useState(false);
  const [submitProblem, setSubmitProblem] = React.useState<string | null>(null);

  const patch = React.useCallback((resultId: string, change: Partial<LineState>) => {
    setState((s) => ({ ...s, [resultId]: { ...s[resultId], ...change } }));
  }, []);

  // The revision each line opened with; its sender then keeps the newest it saw.
  const openedAt = React.useMemo(() => Object.fromEntries(lines.map((l) => [l.resultId, l.result.revision])), [lines]);

  const senderFor = React.useCallback(
    (resultId: string) => {
      senders.current[resultId] ??= new LatestOnlySender<RecordBody>(
        async (body, revision) => {
          const response = await fetch(recordResultPath(resultId), {
            method: "PUT",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ ...body, revision }),
          });
          const answer = (await response.json().catch(() => ({}))) as { error?: string; code?: string; revision?: number };
          if (response.ok) return { ok: true, revision: answer.revision };
          if (answer.code === "site_checks_result_changed")
            return { ok: false, conflict: true, problem: answer.error ?? "Changed on another device. Reload the run." };
          return { ok: false, problem: answer.error ?? "Not saved. Try again." };
        },
        (outcome) => patch(resultId, settledChange(outcome)),
        () => ({ ok: false, problem: "Not saved: no connection. Retry when the signal returns." }),
        openedAt[resultId] ?? 0,
      );
      return senders.current[resultId];
    },
    [patch, openedAt],
  );

  const send = React.useCallback(
    (resultId: string, line: Pick<LineState, "status" | "reading" | "comment">) => {
      const reading = readingOf(line.reading);
      if (Number.isNaN(reading)) {
        patch(resultId, { invalid: INVALID_READING });
        return;
      }
      patch(resultId, { save: "saving", problem: null, invalid: null });
      senderFor(resultId).send({ status: line.status, reading, comment: line.comment.trim() === "" ? null : line.comment });
    },
    [patch, senderFor],
  );

  function change(resultId: string, next: Partial<Pick<LineState, "status" | "reading" | "comment">>, at: "now" | "pause") {
    const merged = { ...state[resultId], ...next };
    patch(resultId, { ...next, save: "saving" });
    clearTimeout(timers.current[resultId]);
    delete timers.current[resultId];
    if (at === "now") send(resultId, merged);
    else
      timers.current[resultId] = setTimeout(() => {
        delete timers.current[resultId];
        send(resultId, merged);
      }, TYPING_PAUSE_MS);
  }

  function flush(resultId: string) {
    if (timers.current[resultId] === undefined) return;
    clearTimeout(timers.current[resultId]);
    delete timers.current[resultId];
    send(resultId, state[resultId]);
  }

  async function addPhoto(resultId: string, file: File) {
    patch(resultId, { photoBusy: true, photoProblem: null });
    try {
      const shrunk = await shrinkPhoto(file);
      const form = new FormData();
      form.set("file", new File([shrunk.blob], "photo.jpg", { type: "image/jpeg" }));
      const response = await fetch(addPhotoPath(resultId), { method: "POST", body: form });
      const body = (await response.json().catch(() => ({}))) as { id?: string; url?: string | null; added_at?: string; error?: string };
      if (response.ok && body.id && body.added_at) {
        setState((s) => ({
          ...s,
          [resultId]: {
            ...s[resultId],
            photoBusy: false,
            photos: [...s[resultId].photos, { id: body.id!, url: body.url ?? null, addedAt: body.added_at!, takenAt: null }],
          },
        }));
      } else patch(resultId, { photoBusy: false, photoProblem: body.error ?? "The photo was not added. Try again." });
    } catch {
      patch(resultId, { photoBusy: false, photoProblem: "The photo was not added: no connection, or the image could not be read." });
    }
  }

  async function submit() {
    setSubmitting(true);
    setSubmitProblem(null);
    try {
      const response = await fetch(submitRunPath(runId), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{}",
      });
      if (response.ok) router.refresh();
      else {
        const body = (await response.json().catch(() => ({}))) as { error?: string };
        setSubmitProblem(body.error ?? "The run was not submitted. Try again.");
      }
    } catch {
      setSubmitProblem("No connection. Try again when the signal returns.");
    } finally {
      setSubmitting(false);
    }
  }

  const values = Object.values(state);
  const open = values.filter((l) => l.status === "open").length;
  const views = values.map(saveView);
  const saving = views.filter((v) => v.kind === "saving").length;
  const failed = views.filter((v) => v.kind === "error").length;

  const sections: { name: string; lines: LineView[] }[] = [];
  for (const line of lines) {
    const last = sections[sections.length - 1];
    if (last && last.name === line.line.section) last.lines.push(line);
    else sections.push({ name: line.line.section, lines: [line] });
  }

  return (
    <div className="space-y-4">
      <div
        className="sticky top-0 z-10 -mx-4 flex flex-wrap items-center justify-between gap-2 border-b border-border bg-card px-4 py-2 shadow-elev-1"
        role="status"
        aria-live="polite"
      >
        <span className="text-dense font-medium text-foreground">
          {open === 0 ? "No line open" : `${open} of ${lines.length} line${lines.length === 1 ? "" : "s"} open`}
        </span>
        <span className={cn("text-dense", failed > 0 ? "text-destructive-fg" : "text-muted-foreground")}>
          {failed > 0 ? `${failed} not saved` : saving > 0 ? "Saving…" : "All saved"}
        </span>
      </div>

      {sections.map((section) => (
        <section key={section.name} aria-label={section.name} className="space-y-3">
          <h3 className="text-body font-semibold text-foreground">{section.name}</h3>
          {section.lines.map((l) => {
            const s = state[l.resultId];
            const view = saveView(s);
            const reading = readingOf(s.reading);
            const suggestion =
              l.line.reading_unit !== null && typeof reading === "number" && !Number.isNaN(reading)
                ? suggestStatus(reading, { min: l.line.reading_min, max: l.line.reading_max })
                : null;
            const limit = limitText(l.line.reading_unit, l.line.reading_min, l.line.reading_max);
            const fieldId = `line-${l.resultId}`;
            return (
              <article key={l.resultId} className="space-y-3 rounded-md border border-border bg-card p-4" aria-labelledby={`${fieldId}-title`}>
                <div>
                  <p id={`${fieldId}-title`} className="text-body font-semibold text-foreground">
                    <span className="font-mono text-dense text-muted-foreground">{l.line.ref}</span> {l.line.title}
                  </p>
                  {l.line.what && <p className="mt-1 text-dense text-foreground">{l.line.what}</p>}
                  {l.line.look_for && (
                    <p className="mt-1 text-dense text-muted-foreground">
                      <span className="font-medium">Look for:</span> {l.line.look_for}
                    </p>
                  )}
                </div>

                {l.line.reading_unit !== null && (
                  <div>
                    <label htmlFor={`${fieldId}-reading`} className="block text-dense font-medium text-foreground">
                      Reading ({l.line.reading_unit}){limit && limit !== l.line.reading_unit ? `, ${limit}` : ""}
                    </label>
                    <div className="mt-1 flex items-center gap-2">
                      <input
                        id={`${fieldId}-reading`}
                        inputMode="decimal"
                        autoComplete="off"
                        value={s.reading}
                        disabled={!editable}
                        onChange={(e) => change(l.resultId, { reading: e.target.value }, "pause")}
                        onBlur={() => flush(l.resultId)}
                        className="min-h-11 w-36 rounded-md border border-border bg-card px-3 text-body tabular-nums text-foreground disabled:opacity-60"
                      />
                      <span className="text-body text-muted-foreground">{l.line.reading_unit}</span>
                    </div>
                    {suggestion && suggestion !== s.status && editable && (
                      <button
                        type="button"
                        onClick={() => change(l.resultId, { status: suggestion }, "now")}
                        className="mt-2 inline-flex min-h-11 items-center rounded-md border border-border px-3 text-dense text-foreground hover:bg-muted"
                      >
                        The reading suggests {STATUS_LABELS[suggestion]}: set it
                      </button>
                    )}
                  </div>
                )}

                <fieldset>
                  <legend className="text-dense font-medium text-foreground">Status</legend>
                  <div className="mt-1 grid grid-cols-2 gap-2 sm:grid-cols-3">
                    {RESULT_STATUSES.map((status) => {
                      const chosen = s.status === status;
                      return (
                        <button
                          key={status}
                          type="button"
                          aria-pressed={chosen}
                          disabled={!editable}
                          onClick={() => change(l.resultId, { status }, "now")}
                          className={cn(
                            "min-h-12 rounded-md border px-2 text-body font-medium focus:outline-none focus:ring-2 focus:ring-ring disabled:cursor-not-allowed",
                            chosen ? cn(STATUS_STYLE[status], "ring-2 ring-primary") : "border-border bg-card text-foreground hover:bg-muted",
                          )}
                        >
                          {STATUS_LABELS[status]}
                        </button>
                      );
                    })}
                  </div>
                </fieldset>

                <div>
                  <label htmlFor={`${fieldId}-comment`} className="block text-dense font-medium text-foreground">
                    Comment
                  </label>
                  <textarea
                    id={`${fieldId}-comment`}
                    rows={2}
                    maxLength={4000}
                    value={s.comment}
                    disabled={!editable}
                    onChange={(e) => change(l.resultId, { comment: e.target.value }, "pause")}
                    onBlur={() => flush(l.resultId)}
                    className="mt-1 block w-full rounded-md border border-border bg-card px-3 py-2 text-body text-foreground disabled:opacity-60"
                  />
                </div>

                <div className="space-y-2">
                  {s.photos.length > 0 && (
                    <ul className="flex flex-wrap gap-2" aria-label="Photos">
                      {s.photos.map((p) => (
                        <li key={p.id}>
                          {p.url ? (
                            <a href={p.url} target="_blank" rel="noreferrer">
                              {/* A signed link to a private object; next/image cannot cache it. */}
                              {/* eslint-disable-next-line @next/next/no-img-element */}
                              <img src={p.url} alt={`Photo of ${l.line.ref}`} className="h-20 w-20 rounded-md border border-border object-cover" />
                            </a>
                          ) : (
                            <span className="flex h-20 w-20 items-center justify-center rounded-md border border-border text-caption text-muted-foreground">
                              Reload to see
                            </span>
                          )}
                        </li>
                      ))}
                    </ul>
                  )}
                  {editable && (
                    <label className="inline-flex min-h-11 cursor-pointer items-center rounded-md border border-border px-3 text-dense font-medium text-foreground hover:bg-muted">
                      {s.photoBusy ? "Adding photo…" : "Add photo"}
                      <input
                        type="file"
                        accept="image/*"
                        capture="environment"
                        className="sr-only"
                        disabled={s.photoBusy}
                        onChange={(e) => {
                          const file = e.target.files?.[0];
                          e.target.value = "";
                          if (file) void addPhoto(l.resultId, file);
                        }}
                      />
                    </label>
                  )}
                  {s.photoProblem && (
                    <p role="alert" className="text-dense text-destructive-fg">
                      {s.photoProblem}
                    </p>
                  )}
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className={cn("text-caption", view.kind === "error" ? "text-destructive-fg" : "text-muted-foreground")}>
                    {view.text}
                  </span>
                  {canRetry(s) && editable && (
                    <button
                      type="button"
                      onClick={() => send(l.resultId, s)}
                      className="inline-flex min-h-11 items-center rounded-md border border-border px-3 text-dense text-foreground hover:bg-muted"
                    >
                      Retry
                    </button>
                  )}
                </div>
              </article>
            );
          })}
        </section>
      ))}

      {editable && (
        <div className="space-y-2 rounded-md border border-border bg-card p-4">
          <p className="text-dense text-muted-foreground">
            Submit when every line has a status other than Open. Nothing can be changed after.
          </p>
          {submitProblem && (
            <p role="alert" className="text-dense text-destructive-fg">
              {submitProblem}
            </p>
          )}
          <button
            type="button"
            onClick={() => void submit()}
            disabled={submitting || open > 0 || saving > 0 || failed > 0}
            className="inline-flex min-h-11 w-full items-center justify-center rounded-md bg-primary px-4 py-2 text-body font-medium text-primary-foreground hover:opacity-90 focus:outline-none focus:ring-2 focus:ring-ring disabled:cursor-not-allowed disabled:opacity-50 sm:w-auto"
          >
            {submitting ? "Submitting…" : "Submit the run"}
          </button>
        </div>
      )}
      {submitted && <p className="text-dense text-muted-foreground">This run was submitted. Its lines can no longer change.</p>}
    </div>
  );
}
