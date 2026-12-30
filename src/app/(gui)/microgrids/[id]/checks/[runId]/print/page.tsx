import { notFound } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { keepTenantOnlyToTenantPages } from "@/lib/gui/host/server/tenant-pages";
import { loadRun } from "@/lib/site-checks/read";
import { limitText } from "@/lib/site-checks/checklist";
import { STATUS_LABELS, type ResultStatus } from "@/lib/site-checks/names";
import { PrintButton } from "./print-button";

// A run as a printable page (RFC #525, docs/site-checks.md § 7 screen 4;
// ADR-013 decision 9): the checklist's lines in order with a status, reading
// and comment column, filled with the results so far, or blank
// (`?blank=1`) for a site where a phone is not practical. Paper is a print
// of the same checklist, not a separate document. Photos are not printed:
// the run page and the export carry them.

export default async function SiteCheckPrintPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string; runId: string }>;
  searchParams: Promise<{ blank?: string }>;
}) {
  await keepTenantOnlyToTenantPages();
  const { id, runId } = await params;
  const blank = (await searchParams).blank === "1";
  const supabase = await createClient();

  const view = await loadRun(supabase, runId, { photos: false });
  if (!view || view.run.microgridId !== id) notFound();

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3 print:hidden">
        <p className="text-dense text-muted-foreground">
          {blank ? "A blank copy, to fill in by hand." : "The results so far."} Use your browser&apos;s print to print or save as PDF.
        </p>
        <PrintButton />
      </div>
      <div>
        <h2 className="text-title font-semibold text-foreground">
          {view.run.checklist}, version {view.run.version}
        </h2>
        {view.run.title && <p className="text-dense text-muted-foreground">{view.run.title}</p>}
        {blank && (
          <p className="mt-2 text-dense text-foreground">
            Date: ______________ Engineer: ______________________ Signature: ______________
          </p>
        )}
      </div>
      <div className="relative overflow-x-auto">
        <table className="w-full border-collapse text-dense">
          <thead>
            <tr className="border-b border-border text-left">
              <th scope="col" className="py-2 pr-2 font-semibold">Ref</th>
              <th scope="col" className="py-2 pr-2 font-semibold">Check</th>
              <th scope="col" className="py-2 pr-2 font-semibold">Reading</th>
              <th scope="col" className="py-2 pr-2 font-semibold">Status</th>
              <th scope="col" className="w-1/4 py-2 font-semibold">Comment</th>
            </tr>
          </thead>
          <tbody>
            {view.lines.map((l, index) => {
              const newSection = index === 0 || view.lines[index - 1].line.section !== l.line.section;
              const limit = limitText(l.line.reading_unit, l.line.reading_min, l.line.reading_max);
              return [
                newSection ? (
                  <tr key={`${l.resultId}-section`} className="break-inside-avoid">
                    <th colSpan={5} scope="colgroup" className="pt-4 pb-1 text-left text-body font-semibold">
                      {l.line.section}
                    </th>
                  </tr>
                ) : null,
                <tr key={l.resultId} className="break-inside-avoid border-b border-border align-top">
                  <td className="py-2 pr-2 font-mono">{l.line.ref}</td>
                  <td className="py-2 pr-2">
                    <p className="font-medium">{l.line.title}</p>
                    {l.line.what && <p>{l.line.what}</p>}
                    {l.line.look_for && <p className="text-muted-foreground">Look for: {l.line.look_for}</p>}
                  </td>
                  <td className="py-2 pr-2 tabular-nums">
                    {limit === null ? (
                      "—"
                    ) : blank || l.result.reading_value === null ? (
                      <span className="text-muted-foreground">____ {l.line.reading_unit}{limit !== l.line.reading_unit ? ` (${limit})` : ""}</span>
                    ) : (
                      `${l.result.reading_value} ${l.result.reading_unit ?? l.line.reading_unit}`
                    )}
                  </td>
                  <td className="py-2 pr-2">
                    {blank ? (
                      <span className="text-caption text-muted-foreground">Meets · Fails · Clarify · N/A · Monitoring</span>
                    ) : (
                      STATUS_LABELS[l.result.status as ResultStatus]
                    )}
                  </td>
                  <td className="py-2">{blank ? "" : (l.result.comment ?? "")}</td>
                </tr>,
              ];
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}
