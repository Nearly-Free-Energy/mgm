"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { Banner } from "@/components/ui/banner";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { EmptyState } from "@/components/ui/empty-state";
import { LocalDate } from "@/components/format/local-date";
import { CLIENT_KINDS } from "@/lib/auth/client-consent";
import type { ConnectedApp } from "@/lib/auth/connected-apps";
import { cn } from "@/lib/utils";

export interface ConnectedAppsListProps {
  /** The person's own apps (fn_client_grants_list); null when the list could not be read. */
  apps: ConnectedApp[] | null;
}

/** The route Revoke sends to; it takes only the person's browser session. */
export const REVOKE_ROUTE = "/api/auth/connected-apps";

const REVOKE_BUTTON =
  "inline-flex h-9 shrink-0 items-center justify-center self-start rounded-md border border-destructive px-4 text-dense font-medium text-destructive-fg hover:bg-destructive-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:self-auto";

const FOCUS_TARGET = "rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";

const REVOKE_FALLBACK = "MGM could not revoke this app. Try again.";
const UNREACHABLE = "Could not reach MGM. Check your connection and retry.";

/** What the app is called on this page: its kind, as the command line names it here. */
export function appName(app: ConnectedApp): string {
  return app.kind ? CLIENT_KINDS[app.kind].name : "An app MGM no longer accepts";
}

/**
 * Sessions, not devices: every session of the app not yet ended counts,
 * including one on a machine the person no longer uses, until it is revoked.
 */
export function sessionsText(sessions: number): string {
  if (sessions === 0) return "Not signed in now";
  return sessions === 1 ? "1 session signed in" : `${sessions} sessions signed in`;
}

/**
 * Connected apps (#273, ADR-008 decision 4): the apps that are not a
 * browser the person has approved, each with Revoke. Revoke sends
 * DELETE /api/auth/connected-apps/[clientId] with the person's browser
 * session, then refreshes the page so the list is read again.
 */
export function ConnectedAppsList({ apps }: ConnectedAppsListProps) {
  const router = useRouter();
  const [revoking, setRevoking] = React.useState<ConnectedApp | null>(null);
  // Read out after a revoke, whose row and button are gone once the list refreshes.
  const [announcement, setAnnouncement] = React.useState("");
  const headingRef = React.useRef<HTMLHeadingElement>(null);

  function revoked(app: ConnectedApp) {
    setAnnouncement(`${appName(app)} revoked.`);
    router.refresh();
  }

  async function revoke(app: ConnectedApp) {
    let res: Response;
    try {
      res = await fetch(`${REVOKE_ROUTE}/${app.clientId}`, { method: "DELETE" });
    } catch {
      // The request never reached MGM; ConfirmDialog shows this with Retry.
      throw new Error(UNREACHABLE);
    }
    if (res.status === 204) {
      revoked(app);
      return;
    }
    const body = (await res.json().catch(() => ({}))) as { error?: string; code?: string };
    // Already revoked, here or elsewhere: show the list as it is now.
    if (res.status === 404 && body.code === "not_connected") {
      revoked(app);
      return;
    }
    throw new Error(body.error ?? REVOKE_FALLBACK);
  }

  return (
    <section aria-labelledby="connected-apps-heading" className="space-y-3">
      <h2
        id="connected-apps-heading"
        ref={headingRef}
        tabIndex={-1}
        className={cn("text-title font-semibold text-foreground", FOCUS_TARGET)}
      >
        Connected apps
      </h2>
      <p aria-live="polite" className="sr-only">
        {announcement}
      </p>

      {apps === null ? (
        <Banner tone="destructive" title="Could not load your connected apps">
          Reload the page to see the apps connected to your account.
        </Banner>
      ) : apps.length === 0 ? (
        <EmptyState
          eyebrow="Connected apps"
          title="No apps are connected"
          body="When you sign in with the MGM command line (mgm login) or connect the MGM assistant bridge, the app appears here, and you can revoke it at any time."
        />
      ) : (
        <>
          <p className="text-dense text-muted-foreground">
            These apps can sign in to MGM as you. Revoke one and MGM stops accepting it at once.
          </p>
          <ul className="divide-y divide-border rounded-lg border border-border bg-card">
            {apps.map((app) => (
              <li
                key={app.clientId}
                id={`app-${app.clientId}`}
                className="flex flex-col gap-2 px-4 py-3 sm:flex-row sm:items-center sm:justify-between"
              >
                <div className="min-w-0 space-y-0.5">
                  <p className="text-body font-semibold text-foreground">{appName(app)}</p>
                  {app.label && <p className="break-words text-dense text-muted-foreground">{app.label}</p>}
                  {app.kind && <p className="text-dense text-muted-foreground">{CLIENT_KINDS[app.kind].may}</p>}
                  <p className="text-caption text-subtle-foreground">
                    Connected{" "}
                    {/* UTC, so the server's render and the browser's agree. */}
                    <LocalDate
                      value={app.grantedAt}
                      opts={{ year: "numeric", month: "short", day: "numeric", timeZone: "UTC" }}
                    />
                    {" · "}
                    {sessionsText(app.sessions)}
                  </p>
                </div>
                <button
                  type="button"
                  className={REVOKE_BUTTON}
                  aria-label={`Revoke ${appName(app)}`}
                  onClick={() => {
                    setAnnouncement("");
                    setRevoking(app);
                  }}
                >
                  Revoke
                </button>
              </li>
            ))}
          </ul>
        </>
      )}

      <ConfirmDialog
        open={revoking !== null}
        onOpenChange={(open) => {
          if (!open) setRevoking(null);
        }}
        tone="destructive"
        eyebrow="Revoke app"
        title={revoking ? `Revoke ${appName(revoking)}?` : "Revoke this app?"}
        body={
          revoking ? (
            // ADR-008 decisions 4 and 6. "At once" holds while middleware asks
            // Supabase Auth about every bearer token (verifyBearer) and the
            // revoke deletes the app's sessions; "up to an hour" is the
            // project's JWT expiry (one hour by default). If any changes, revisit.
            <p>
              MGM refuses <span className="break-words">{revoking.label ?? "this app"}</span> at once,
              and it can no longer refresh its sign-in. A token it already holds still works at the
              database API until it expires (up to an hour). To use it again, sign in with it and
              approve it.
            </p>
          ) : undefined
        }
        confirmLabel="Revoke"
        onCloseAutoFocus={(event) => {
          // The row and its button are gone after a revoke: focus the heading.
          event.preventDefault();
          headingRef.current?.focus();
        }}
        onConfirm={async () => {
          if (revoking) await revoke(revoking);
        }}
      />
    </section>
  );
}
