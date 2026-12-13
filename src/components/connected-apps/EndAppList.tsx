"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { connectedAppName, sessionsText, type ConnectedApp } from "@/lib/auth/connected-apps";

export interface EndAppListProps {
  /** Another person's apps, as the caller may end them (fn_client_grants_visible or fn_client_grants_of_tenant). */
  apps: ConnectedApp[];
  /** Who the apps are, in the confirmation and the buttons' names: their address. */
  person: string;
  /** The route that ends one app: POST with `{ client_id, confirmation }`. */
  endPath: string;
}

const END_BUTTON =
  "inline-flex h-8 shrink-0 items-center justify-center self-start rounded-md border border-destructive px-3 text-dense font-medium text-destructive-fg hover:bg-destructive-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring pointer-coarse:min-h-11 sm:self-auto";

const END_FALLBACK = "MGM could not end this app. Try again.";
const UNREACHABLE = "Could not reach MGM. Check your connection and retry.";

/**
 * Another person's connected apps, each with End app (#273), for an
 * administrator: on the Users page (POST /api/users/[id]/apps/end) and on a
 * unit's access list (POST /api/tenants/[id]/access/[accessId]/apps/end).
 * Only apps the database lets the caller end are passed in, so nothing here
 * decides who may. End sends the ceremony's empty confirmation, as the GUI
 * host would, then refreshes the page so the lists are read again.
 */
export function EndAppList({ apps, person, endPath }: EndAppListProps) {
  const router = useRouter();
  const [ending, setEnding] = React.useState<ConnectedApp | null>(null);
  // Read out after an end, whose row is gone once the page refreshes.
  const [announcement, setAnnouncement] = React.useState("");
  const listRef = React.useRef<HTMLUListElement>(null);

  async function end(app: ConnectedApp) {
    let res: Response;
    try {
      res = await fetch(endPath, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ client_id: app.clientId, confirmation: { acknowledged: [] } }),
      });
    } catch {
      // The request never reached MGM; ConfirmDialog shows this with Retry.
      throw new Error(UNREACHABLE);
    }
    if (res.status === 200) {
      setAnnouncement(`${connectedAppName(app)} ended for ${person}.`);
      router.refresh();
      return;
    }
    const body = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(body.error ?? END_FALLBACK);
  }

  if (apps.length === 0) return null;

  return (
    <div className="space-y-1">
      <p aria-live="polite" className="sr-only">
        {announcement}
      </p>
      <ul ref={listRef} tabIndex={-1} className="space-y-2 rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
        {apps.map((app) => (
          <li key={app.clientId} className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
            <div className="min-w-0">
              <p className="text-dense font-medium text-foreground">
                {connectedAppName(app)}
                {app.label && <span className="break-words font-normal text-muted-foreground"> · {app.label}</span>}
              </p>
              <p className="text-caption text-subtle-foreground">{sessionsText(app.sessions)}</p>
            </div>
            <button
              type="button"
              className={END_BUTTON}
              aria-label={`End ${connectedAppName(app)} for ${person}`}
              onClick={() => {
                setAnnouncement("");
                setEnding(app);
              }}
            >
              End app
            </button>
          </li>
        ))}
      </ul>

      <ConfirmDialog
        open={ending !== null}
        onOpenChange={(open) => {
          if (!open) setEnding(null);
        }}
        tone="destructive"
        eyebrow="End app"
        title={ending ? `End ${connectedAppName(ending)}?` : "End this app?"}
        body={
          ending ? (
            // ADR-008 decisions 4, 5 and 6. "At once" holds while middleware asks
            // Supabase Auth about every bearer token (verifyBearer) and the end
            // deletes the app's sessions; "up to an hour" is the project's JWT
            // expiry (one hour by default). If any changes, revisit.
            <p>
              MGM refuses <span className="break-words">{ending.label ?? connectedAppName(ending)}</span> for{" "}
              <span className="break-all">{person}</span> at once, and it can no longer refresh its sign-in. A token it
              already holds still works at the database API until it expires (up to an hour). It can sign in as them
              again only after they approve it again. Their access and their other apps are not changed.
            </p>
          ) : undefined
        }
        confirmLabel="End app"
        onCloseAutoFocus={(event) => {
          // The row and its button are gone after an end: focus the list.
          event.preventDefault();
          listRef.current?.focus();
        }}
        onConfirm={async () => {
          if (ending) await end(ending);
        }}
      />
    </div>
  );
}
