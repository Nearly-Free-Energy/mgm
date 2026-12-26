"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { LocalDateTime } from "@/components/format/local-date-time";
import { Input } from "@/components/ui/input";
import { importChecklistPath, startRunPath } from "@/lib/site-checks/names";
import type { VersionChoice } from "@/lib/site-checks/read";

// The two forms of the Site checks page (RFC #525): Start a run and Import a
// checklist. Each sends to its action's route (checks.start-run,
// checks.import-checklist), which keeps its own gate; nothing is written
// here.

/** A time in the person's locale; LocalDateTime reads the locale context, so it renders on the client. */
export function When({ value }: { value: string }) {
  return <LocalDateTime value={value} />;
}

const BUTTON =
  "inline-flex min-h-11 items-center justify-center rounded-md bg-primary px-4 py-2 text-body font-medium text-primary-foreground hover:opacity-90 focus:outline-none focus:ring-2 focus:ring-ring focus:ring-offset-2 focus:ring-offset-card disabled:cursor-not-allowed disabled:opacity-50";

async function answerOf(response: Response): Promise<{ ok: boolean; message: string; href?: string }> {
  const body = (await response.json().catch(() => ({}))) as { error?: string; message?: string; href?: string };
  return response.ok
    ? { ok: true, message: body.message ?? "Done.", href: body.href }
    : { ok: false, message: body.error ?? "That did not work. Try again." };
}

export function StartRunForm({ microgridId, versions }: { microgridId: string; versions: VersionChoice[] }) {
  const router = useRouter();
  const [versionId, setVersionId] = React.useState(versions[0]?.id ?? "");
  const [title, setTitle] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const [problem, setProblem] = React.useState<string | null>(null);

  async function start(event: React.FormEvent) {
    event.preventDefault();
    setBusy(true);
    setProblem(null);
    try {
      const response = await fetch(startRunPath(microgridId), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(title.trim() ? { version_id: versionId, title: title.trim() } : { version_id: versionId }),
      });
      const answer = await answerOf(response);
      if (answer.ok && answer.href) router.push(answer.href);
      else setProblem(answer.message);
    } catch {
      setProblem("No connection. Try again when the signal returns.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={start} className="space-y-3 rounded-md border border-border bg-card p-4" aria-labelledby="start-run-title">
      <h3 id="start-run-title" className="text-body font-semibold text-foreground">
        Start a run
      </h3>
      <label className="block text-dense text-foreground">
        Checklist
        <select
          value={versionId}
          onChange={(e) => setVersionId(e.target.value)}
          className="mt-1 block min-h-11 w-full rounded-md border border-border bg-card px-3 text-body text-foreground"
        >
          {versions.map((v) => (
            <option key={v.id} value={v.id}>
              {v.checklist}, version {v.version} ({v.lines} lines)
            </option>
          ))}
        </select>
      </label>
      <label className="block text-dense text-foreground">
        Title (optional)
        <Input
          value={title}
          maxLength={200}
          onChange={(e) => setTitle(e.target.value)}
          placeholder="First visit, Retest after fixes"
          className="mt-1 min-h-11"
        />
      </label>
      {problem && (
        <p role="alert" className="text-dense text-destructive-fg">
          {problem}
        </p>
      )}
      <button type="submit" className={BUTTON} disabled={busy || !versionId}>
        {busy ? "Starting…" : "Start the run"}
      </button>
    </form>
  );
}

export function ImportChecklistForm({ organizationId }: { organizationId: string }) {
  const router = useRouter();
  const [file, setFile] = React.useState<File | null>(null);
  const [busy, setBusy] = React.useState(false);
  const [answer, setAnswer] = React.useState<{ ok: boolean; message: string } | null>(null);

  async function send(event: React.FormEvent) {
    event.preventDefault();
    if (!file) return;
    setBusy(true);
    setAnswer(null);
    try {
      const form = new FormData();
      form.set("file", file);
      const response = await fetch(importChecklistPath(organizationId), { method: "POST", body: form });
      const result = await answerOf(response);
      setAnswer(result);
      if (result.ok) router.refresh();
    } catch {
      setAnswer({ ok: false, message: "No connection. Try again when the signal returns." });
    } finally {
      setBusy(false);
    }
  }

  return (
    <details className="rounded-md border border-border bg-card p-4">
      <summary className="min-h-11 cursor-pointer text-body font-semibold text-foreground">Import a checklist</summary>
      <form onSubmit={send} className="mt-3 space-y-3">
        <p className="text-dense text-muted-foreground">
          A JSON file with a name, a version and its lines (ref, section, title, what, look_for, and an optional reading
          with its unit and limits). A version is frozen once a run uses it; to change a checklist, import a new version.
        </p>
        <input
          type="file"
          accept="application/json,.json"
          onChange={(e) => setFile(e.target.files?.[0] ?? null)}
          className="block min-h-11 w-full text-body text-foreground"
          aria-label="Checklist file"
        />
        {answer && (
          <p role={answer.ok ? "status" : "alert"} className={answer.ok ? "text-dense text-success-fg" : "text-dense text-destructive-fg"}>
            {answer.message}
          </p>
        )}
        <button type="submit" className={BUTTON} disabled={busy || !file}>
          {busy ? "Importing…" : "Import"}
        </button>
      </form>
    </details>
  );
}
