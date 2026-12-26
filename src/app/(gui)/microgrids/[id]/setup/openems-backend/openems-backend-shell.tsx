"use client";

// OpenemsBackendShell — client shell for the OpenEMS Backend setup tab (#102).
//
// Owns:
//   - mode state (empty | configured | editing)
//   - form state (type + fields)
//   - Save & test promise + result banner state
//   - Test-again promise
//   - typed-confirm dialog state (closed-period bypass)
//
// Data flow:
//   Server component passes (microgrid, health, counts, secretLast4, canConfigure).
//   On Save/Test/Dialog-confirm success → router.refresh() so the server
//   component re-fetches health + counts.

import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { StatusChip } from "@/components/ui/status-chip";
import { Banner } from "@/components/ui/banner";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { LocalDate } from "@/components/format/local-date";
import type { OpenemsBackendHealth } from "@/lib/metering/backend-health";

type MicrogridProps = {
  id: string;
  name: string;
  ems_type: "cloud_aws" | "direct_url" | null;
  ems_backend_url: string | null;
  ems_aws_region: string | null;
  ems_aws_access_key_id: string | null;
  ems_basic_auth_username: string | null;
  /**
   * Whether a Basic password is on record. Deliberately a boolean and not the
   * ciphertext: this prop crosses to the client, and #106's rule is that no
   * encrypted column reaches client-bound JSON or SSR HTML. The form only ever
   * needs to know whether "leave blank to keep" is a meaningful offer.
   */
  ems_has_basic_auth_password: boolean;
  /**
   * Whether a Keycloak bearer token is on record. Deliberately a boolean —
   * same rule as the Basic password above: the form only needs to know
   * whether "leave blank to keep" is a meaningful offer. Optional so
   * existing callers keep working; the page passes the real value.
   */
  ems_has_bearer_token?: boolean;
  /**
   * Whether a complete Keycloak client triple is on record. Deliberately a
   * boolean — same rule as the other secrets.
   */
  ems_has_keycloak?: boolean;
  ems_known_edge_ids: string[];
  ems_last_discover_at: string | null;
  ems_last_discover_status: string | null;
  ems_last_discover_error: string | null;
  ems_last_discover_count: number | null;
};

export type OpenemsBackendShellProps = {
  microgrid: MicrogridProps;
  health: OpenemsBackendHealth;
  draftPeriodsCount: number;
  closedPeriodsCount: number;
  secretLast4: string | null;
  /**
   * True iff the viewer may change this microgrid's OpenEMS configuration —
   * since #321, org access to the microgrid, or super_admin. Resolved
   * server-side via `currentUserCanAccessMicrogrid`, and enforced
   * independently by a BEFORE UPDATE trigger on `microgrids` (migration
   * 00053), so this only controls what is offered.
   *
   * The page that renders this shell 404s without that same access, so it
   * passes `true` today. The prop stays because the read-only branches below
   * are the shell's contract, not the page's, and they are what a narrower
   * configuration rule would switch back on.
   */
  canConfigure: boolean;
  /**
   * The people who can configure this microgrid, from `fn_list_ems_operators`
   * — since #321 the org's managers. The read-only banner copy below refers to
   * this list ("the people listed below") — if this stops rendering, that copy
   * is wrong and needs rewriting.
   */
  emsOperators: { userId: string; name: string }[];
  /**
   * Organization-level metering plugin state (issue #4). Plugin-enabled and
   * connection-ready are separate states: the toggle gates the metering
   * surface, while readiness below derives from the stored configuration
   * plus a successful test or discovery run. Defaults true so existing
   * callers (and tests) keep working; the page passes the real value.
   */
  meteringPluginEnabled?: boolean;
};

type FormType = "cloud_aws" | "direct_url";

type SaveOutcome =
  | { kind: "success"; edgeCount: number; message: string }
  | { kind: "zero_edges"; message: string }
  | { kind: "auth_failed"; message: string }
  | { kind: "unreachable"; message: string }
  | { kind: "unknown_error"; message: string }
  | { kind: "permission_denied"; message: string }
  | { kind: "generic_error"; message: string }
  | { kind: "invalid_edges"; message: string; invalidEdges: string[] };

const AWS_REGIONS = [
  "us-east-1",
  "us-west-2",
  "eu-west-1",
  "ap-southeast-1",
] as const;

export function OpenemsBackendShell(props: OpenemsBackendShellProps) {
  const {
    microgrid,
    health,
    draftPeriodsCount,
    closedPeriodsCount,
    secretLast4,
    canConfigure,
    emsOperators,
    meteringPluginEnabled = true,
  } = props;

  const router = useRouter();

  // Mode: "empty" if not configured, else "configured". Editing overlays.
  // The mode is derived from server-fetched props and never toggled at runtime;
  // any transition (Save success) flows through router.refresh() which re-
  // renders the server component. We memoize via useState purely to stabilize
  // the value across renders of children that might (in a follow-up) rely on
  // referential equality.
  const initialMode: "empty" | "configured" =
    microgrid.ems_type == null ? "empty" : "configured";
  const [mode] = React.useState<"empty" | "configured">(initialMode);
  const [isEditing, setIsEditing] = React.useState(false);

  // Form state — initialize from the saved microgrid record when editing.
  const [formType, setFormType] = React.useState<FormType | null>(
    microgrid.ems_type
  );
  const [backendUrl, setBackendUrl] = React.useState<string>(
    microgrid.ems_backend_url ?? ""
  );
  const [region, setRegion] = React.useState<string>(
    microgrid.ems_aws_region ?? "us-east-1"
  );
  const [accessKeyId, setAccessKeyId] = React.useState<string>(
    microgrid.ems_aws_access_key_id ?? ""
  );
  const [secretAccessKey, setSecretAccessKey] = React.useState<string>("");
  const [basicAuthUsername, setBasicAuthUsername] = React.useState<string>(
    microgrid.ems_basic_auth_username ?? ""
  );
  const [basicAuthPassword, setBasicAuthPassword] = React.useState<string>("");
  const hasStoredBasicAuthPassword = microgrid.ems_has_basic_auth_password;
  // Bearer token (issue #4): typed value only, never the stored secret.
  const [bearerToken, setBearerToken] = React.useState<string>("");
  const hasStoredBearerToken = microgrid.ems_has_bearer_token ?? false;
  const hasStoredKeycloak = microgrid.ems_has_keycloak ?? false;
  // Keycloak client-credentials (issue #4 follow-up): identifiers retyped
  // with a blank secret preserve the stored secret; all three blank clears.
  const [keycloakTokenUrl, setKeycloakTokenUrl] = React.useState<string>("");
  const [keycloakClientId, setKeycloakClientId] = React.useState<string>("");
  const [keycloakClientSecret, setKeycloakClientSecret] = React.useState<string>("");

  // Known edge IDs input state.
  // Prefill logic (3 cases, pinned in #112):
  //   1. Empty-state form (new microgrid, ems_type == null) → empty
  //   2. Reconfigure form with a populated list → joined list (e.g. "edge0, edge1")
  //   3. Reconfigure form with deliberately empty list (ems_type set, list=[]) → ""
  //      Do NOT re-prefill "edge0" — the user deliberately saved an empty list.
  const [knownEdgeIds, setKnownEdgeIds] = React.useState<string>(() => {
    if (initialMode === "empty") return "";
    if (microgrid.ems_known_edge_ids.length > 0) {
      return microgrid.ems_known_edge_ids.join(", ");
    }
    return "";
  });

  // Mid-period guard banner visibility (derived from draftPeriodsCount +
  // "user clicked Reconfigure"). Distinct from the form-visible flag so
  // that dismissing the banner never opens the form; the user must click
  // Reconfigure again after resolving the draft.
  const [showMidPeriodBanner, setShowMidPeriodBanner] = React.useState(false);

  // Save & test outcome (null = no submit since last edit).
  const [outcome, setOutcome] = React.useState<SaveOutcome | null>(null);
  const [saving, setSaving] = React.useState(false);
  const [testingAgain, setTestingAgain] = React.useState(false);

  // Test-without-save outcome (issue #4). Independent from the save outcome
  // so a failed probe never looks like a saved configuration.
  const [testOutcome, setTestOutcome] = React.useState<
    | { kind: "success"; edgeCount: number }
    | { kind: "failure"; message: string }
    | null
  >(null);
  const [testing, setTesting] = React.useState(false);

  // Type-to-confirm dialog (closed-period bypass).
  const [typedConfirmOpen, setTypedConfirmOpen] = React.useState(false);
  const [pendingPayload, setPendingPayload] =
    React.useState<Record<string, unknown> | null>(null);

  const putUrl = `/api/microgrids/${microgrid.id}/openems-backend`;
  const discoverUrl = `/api/microgrids/${microgrid.id}/openems-backend/discover`;
  const testUrl = `/api/microgrids/${microgrid.id}/openems-backend/test`;

  // Test the form's candidate configuration WITHOUT persisting anything
  // (issue #4). Secrets travel in this single request only: built into an
  // in-memory client server-side, never logged, never stored, never
  // returned.
  async function handleTestWithoutSave() {
    const payload = buildPayload();
    if (!payload) return;
    setTesting(true);
    setTestOutcome(null);
    try {
      const res = await fetch(testUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const json = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        edgeCount?: number;
        message?: string;
        error?: string;
      };
      if (!res.ok) {
        setTestOutcome({
          kind: "failure",
          message:
            typeof json.error === "string" && json.error
              ? json.error
              : `Test failed (HTTP ${res.status}).`,
        });
        return;
      }
      if (json.ok) {
        setTestOutcome({
          kind: "success",
          edgeCount:
            typeof json.edgeCount === "number" ? json.edgeCount : 0,
        });
      } else {
        setTestOutcome({
          kind: "failure",
          message:
            typeof json.message === "string" && json.message
              ? json.message
              : "Connection test failed.",
        });
      }
    } catch {
      setTestOutcome({
        kind: "failure",
        message: "Network error. Please retry.",
      });
    } finally {
      setTesting(false);
    }
  }

  // ── Reconfigure click flow ─────────────────────────────────────────────
  function handleReconfigureClick() {
    setOutcome(null);
    setShowMidPeriodBanner(false);
    if (draftPeriodsCount > 0) {
      setShowMidPeriodBanner(true);
      return;
    }
    // Initialize form from the current config. Secret is intentionally blank.
    setFormType(microgrid.ems_type);
    setBackendUrl(microgrid.ems_backend_url ?? "");
    setRegion(microgrid.ems_aws_region ?? "us-east-1");
    setAccessKeyId(microgrid.ems_aws_access_key_id ?? "");
    setSecretAccessKey("");
    setBasicAuthUsername(microgrid.ems_basic_auth_username ?? "");
    setBasicAuthPassword("");
    setBearerToken("");
    setKeycloakTokenUrl("");
    setKeycloakClientId("");
    setKeycloakClientSecret("");
    // Prefill known edge IDs from the saved list (case 2 + 3 above).
    setKnownEdgeIds(microgrid.ems_known_edge_ids.join(", "));
    setIsEditing(true);
  }

  function handleCancel() {
    setIsEditing(false);
    setOutcome(null);
    setShowMidPeriodBanner(false);
    if (initialMode === "empty") {
      setFormType(null);
    }
  }

  // ── Build PUT payload from form state ──────────────────────────────────
  function buildPayload(): Record<string, unknown> | null {
    if (!formType) return null;

    // Parse known_edge_ids: split on comma, trim, filter empties, dedupe.
    const seenIds = new Set<string>();
    const parsedEdgeIds: string[] = [];
    for (const part of knownEdgeIds.split(",")) {
      const trimmed = part.trim();
      if (trimmed && !seenIds.has(trimmed)) {
        seenIds.add(trimmed);
        parsedEdgeIds.push(trimmed);
      }
    }

    if (formType === "direct_url") {
      const base: Record<string, unknown> = {
        type: "direct_url",
        backendUrl,
        known_edge_ids: parsedEdgeIds,
        basicAuthUsername,
      };
      // Same rule as the AWS secret: send the password only when typed, so a
      // blank field means "keep the stored one" rather than "clear it".
      if (basicAuthPassword && basicAuthPassword.length > 0) {
        base.basicAuthPassword = basicAuthPassword;
      }
      // Same rule for the bearer token (issue #4): typed values only.
      if (bearerToken && bearerToken.trim().length > 0) {
        base.bearerToken = bearerToken;
      }
      // Same rule for the Keycloak fields: typed values only. Retyped
      // identifiers with a blank secret preserve the stored secret; blank
      // identifiers clear the Keycloak identity (explicit switch).
      if (keycloakTokenUrl.trim().length > 0) {
        base.keycloakTokenUrl = keycloakTokenUrl.trim();
      }
      if (keycloakClientId.trim().length > 0) {
        base.keycloakClientId = keycloakClientId.trim();
      }
      if (keycloakClientSecret && keycloakClientSecret.length > 0) {
        base.keycloakClientSecret = keycloakClientSecret;
      }
      return base;
    }
    const base: Record<string, unknown> = {
      type: "cloud_aws",
      backendUrl,
      region,
      accessKeyId,
      known_edge_ids: parsedEdgeIds,
    };
    // Only include secretAccessKey when the user actually typed one — an empty
    // string signals "preserve the existing secret" to the server (#102
    // AC-SECRET-PRESERVE, enforced by the PUT handler).
    if (secretAccessKey && secretAccessKey.length > 0) {
      base.secretAccessKey = secretAccessKey;
    }
    return base;
  }

  async function submit(payload: Record<string, unknown>) {
    setSaving(true);
    setOutcome(null);
    try {
      const res = await fetch(putUrl, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const json = (await res.json()) as Record<string, unknown>;

      if (res.status === 409 && typeof json.code === "string" && json.code.endsWith("_disabled")) {
        // The MGM runtime gate: the plugin is off for this organization.
        setOutcome({
          kind: "generic_error",
          message:
            (typeof json.error === "string" ? json.error : "") ||
            "This feature is disabled for your organization. Enable it in Settings → Plugins.",
        });
        return;
      }

      if (res.status === 409) {
        // Branch (a) draft exists, or branch (b) requires_typed_confirmation.
        if (
          typeof json.requires_typed_confirmation === "object" &&
          json.requires_typed_confirmation !== null
        ) {
          setPendingPayload(payload);
          setTypedConfirmOpen(true);
          return;
        }
        // Draft-exists 409 (stale cache — server wins). Render mid-period banner.
        setShowMidPeriodBanner(true);
        setIsEditing(false);
        return;
      }

      if (res.status === 403) {
        setOutcome({
          kind: "permission_denied",
          message:
            (typeof json.error === "string"
              ? json.error
              : "") ||
            "You do not have permission to configure this microgrid.",
        });
        return;
      }

      if (res.status === 400) {
        // Check for invalid_edges rejection (step 5 validation in the PUT route).
        if (Array.isArray(json.invalid_edges) && json.invalid_edges.length > 0) {
          setOutcome({
            kind: "invalid_edges",
            message:
              (typeof json.error === "string" ? json.error : "") ||
              "Some edge IDs were not found on the backend.",
            invalidEdges: json.invalid_edges as string[],
          });
          return;
        }
        setOutcome({
          kind: "generic_error",
          message:
            (typeof json.error === "string"
              ? json.error
              : "") || "The request was rejected.",
        });
        return;
      }

      if (res.status === 503) {
        // Step 5 pre-save failure — config was NOT saved. Form stays open.
        const reason =
          typeof json.reason === "string" ? json.reason : "unknown_error";
        if (reason === "auth_failed") {
          setOutcome({
            kind: "auth_failed",
            message:
              (typeof json.error === "string" ? json.error : "") ||
              "Authentication failed. Verify your AWS credentials and region (common cause: rotated access key).",
          });
        } else if (reason === "unreachable") {
          setOutcome({
            kind: "unreachable",
            message:
              (typeof json.error === "string" ? json.error : "") ||
              "Could not reach the OpenEMS Backend. Check the URL and that the host is reachable from Vercel.",
          });
        } else {
          setOutcome({
            kind: "unknown_error",
            message:
              (typeof json.error === "string" ? json.error : "") ||
              "Edge validation failed with an unexpected error. Check server logs.",
          });
        }
        return;
      }

      if (!res.ok) {
        setOutcome({
          kind: "generic_error",
          message:
            (typeof json.error === "string"
              ? json.error
              : "") || "Something went wrong saving the configuration.",
        });
        return;
      }

      const status = typeof json.status === "string" ? json.status : "unknown";
      const message = typeof json.message === "string" ? json.message : "";
      const edgeCount =
        typeof json.edgeCount === "number" ? json.edgeCount : 0;

      if (status === "success") {
        setOutcome({ kind: "success", edgeCount, message });
        // Collapse back to summary after 1.5s.
        setTimeout(() => {
          setIsEditing(false);
          router.refresh();
        }, 1500);
        return;
      }
      if (status === "zero_edges") {
        setOutcome({ kind: "zero_edges", message });
        router.refresh();
        return;
      }
      if (status === "auth_failed") {
        setOutcome({ kind: "auth_failed", message });
        return;
      }
      if (status === "unreachable") {
        setOutcome({ kind: "unreachable", message });
        return;
      }
      setOutcome({ kind: "unknown_error", message });
    } catch {
      setOutcome({
        kind: "generic_error",
        message: "Network error — please try again.",
      });
    } finally {
      setSaving(false);
    }
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    const payload = buildPayload();
    if (!payload) return;
    await submit(payload);
  }

  async function handleTypedConfirm(): Promise<void> {
    if (!pendingPayload) return;
    // The ConfirmDialog's typed-input value lives inside the dialog; we'd
    // normally pass it back through the onConfirm callback. We use the
    // expected microgrid name because the dialog only fires onConfirm when
    // the typed input MATCHES expected — so at this point the typed value
    // IS the microgrid name.
    const retry = {
      ...pendingPayload,
      confirmed_name: microgrid.name,
    };
    const res = await fetch(putUrl, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(retry),
    });
    const json = (await res.json()) as Record<string, unknown>;
    if (!res.ok) {
      const msg =
        (typeof json.error === "string" && json.error) ||
        "The request was rejected.";
      // Dialog stays open on throw.
      throw new Error(msg);
    }
    // Success path — fold back into the main outcome banner.
    const status = typeof json.status === "string" ? json.status : "unknown";
    const message = typeof json.message === "string" ? json.message : "";
    const edgeCount = typeof json.edgeCount === "number" ? json.edgeCount : 0;
    if (status === "success") {
      setOutcome({ kind: "success", edgeCount, message });
      setTimeout(() => {
        setIsEditing(false);
        router.refresh();
      }, 1500);
    } else if (status === "zero_edges") {
      setOutcome({ kind: "zero_edges", message });
      router.refresh();
    } else if (status === "auth_failed") {
      setOutcome({ kind: "auth_failed", message });
    } else if (status === "unreachable") {
      setOutcome({ kind: "unreachable", message });
    } else {
      setOutcome({ kind: "unknown_error", message });
    }
    setTypedConfirmOpen(false);
    setPendingPayload(null);
  }

  async function handleTestAgain() {
    setTestingAgain(true);
    setOutcome(null);
    try {
      const res = await fetch(discoverUrl, { method: "POST" });
      const json = (await res.json()) as Record<string, unknown>;
      if (!res.ok) {
        const msg =
          (typeof json.error === "string" && json.error) ||
          "Test failed. See server logs.";
        setOutcome({ kind: "generic_error", message: msg });
        return;
      }
      const status = typeof json.status === "string" ? json.status : "unknown";
      const message = typeof json.message === "string" ? json.message : "";
      const edgeCount = Array.isArray(json.edges) ? json.edges.length : 0;
      if (status === "success")
        setOutcome({ kind: "success", edgeCount, message });
      else if (status === "zero_edges")
        setOutcome({ kind: "zero_edges", message });
      else if (status === "auth_failed")
        setOutcome({ kind: "auth_failed", message });
      else if (status === "unreachable")
        setOutcome({ kind: "unreachable", message });
      else setOutcome({ kind: "unknown_error", message });
      router.refresh();
    } catch {
      setOutcome({
        kind: "generic_error",
        message: "Network error — please try again.",
      });
    } finally {
      setTestingAgain(false);
    }
  }

  // ── Render ─────────────────────────────────────────────────────────────

  const header = (
    <div>
      <p className="text-caption font-semibold uppercase tracking-wide text-muted-foreground">
        OpenEMS Backend
      </p>
      {/* A saved connection is described, not offered again (#238); its
          state is the status line below. */}
      <h3 className="text-lg font-semibold text-foreground">
        {mode === "empty"
          ? "Connect this microgrid to OpenEMS"
          : "OpenEMS connection"}
      </h3>
      {/* Release 2 (issue #4): plugin-enabled and connection-ready are
          separate states. The toggle gates the metering surface; readiness
          derives from the stored configuration plus a successful test or
          discovery run. */}
      <p className="mt-1 text-xs text-muted-foreground">
        Metering plugin: {meteringPluginEnabled ? "Enabled" : "Disabled"} ·{" "}
        Connection:{" "}
        {health === "healthy"
          ? "Ready"
          : health === "failing"
            ? "Failing — test again or reconfigure"
            : "Not configured"}
      </p>
    </div>
  );

  // Empty state
  if (mode === "empty" && !isEditing) {
    if (!canConfigure) {
      return (
        <div className="space-y-4">
          {header}
          <Banner tone="info" title="Not connected yet">
            This microgrid hasn&apos;t been connected to OpenEMS yet. Ask a
            super admin to configure it.
          </Banner>
        </div>
      );
    }
    return (
      <div className="space-y-4">
        {header}
        <div className="mx-auto max-w-[560px] rounded-md border border-border bg-card p-6 shadow-elev-1">
          <p className="text-caption font-semibold uppercase tracking-wide text-muted-foreground">
            Connection
          </p>
          <h4 className="mt-1 text-lg font-semibold text-foreground">
            Connect OpenEMS
          </h4>
          <p className="mt-2 text-sm text-muted-foreground">
            Connect this microgrid to its OpenEMS backend. MGM pulls meter
            data from OpenEMS. Choose how to connect:
          </p>
          <div className="mt-4 inline-flex gap-2 rounded-md bg-muted p-1" role="group" aria-label="Connection type">
            <button
              type="button"
              onClick={() => {
                setFormType("cloud_aws");
                setIsEditing(true);
              }}
              className="rounded-md px-3 py-1.5 text-sm font-medium text-foreground hover:bg-card"
            >
              Cloud (AWS)
            </button>
            <button
              type="button"
              onClick={() => {
                setFormType("direct_url");
                setIsEditing(true);
              }}
              className="rounded-md px-3 py-1.5 text-sm font-medium text-foreground hover:bg-card"
            >
              Direct URL
            </button>
          </div>
          <p className="mt-4 text-xs text-muted-foreground">
            You can change this later. Changing it requires rediscovering
            devices.
          </p>
        </div>
      </div>
    );
  }

  // Configured summary card (also rendered as a read-only header when editing).
  const summaryCard =
    microgrid.ems_type != null ? (
      <div className="rounded-md border border-border bg-card p-5 shadow-elev-1">
        <div className="grid gap-6 md:grid-cols-2">
          {/* Left column */}
          <div className="space-y-3">
            <div>
              <p className="text-caption font-semibold uppercase tracking-wide text-muted-foreground">
                Connection type
              </p>
              <p className="mt-1 text-sm font-medium text-foreground">
                {microgrid.ems_type === "cloud_aws"
                  ? "Cloud (AWS)"
                  : "Direct URL"}
              </p>
            </div>
            <div>
              <p className="text-caption font-semibold uppercase tracking-wide text-muted-foreground">
                {microgrid.ems_type === "cloud_aws"
                  ? "Lambda function URL"
                  : "Backend URL"}
              </p>
              <p className="mt-1 break-all font-mono text-xs text-foreground">
                {microgrid.ems_backend_url ?? "—"}
              </p>
            </div>
            {microgrid.ems_type === "cloud_aws" && (
              <>
                <div>
                  <p className="text-caption font-semibold uppercase tracking-wide text-muted-foreground">
                    Region
                  </p>
                  <p className="mt-1 font-mono text-xs text-foreground">
                    {microgrid.ems_aws_region ?? "—"}
                  </p>
                </div>
                <div>
                  <p className="text-caption font-semibold uppercase tracking-wide text-muted-foreground">
                    Access key ID
                  </p>
                  <p className="mt-1 break-all font-mono text-xs text-foreground">
                    {microgrid.ems_aws_access_key_id ?? "—"}
                  </p>
                </div>
                <div>
                  <p className="text-caption font-semibold uppercase tracking-wide text-muted-foreground">
                    Secret access key
                  </p>
                  <p className="mt-1 font-mono text-xs text-foreground">
                    {secretLast4 ? `••••••••${secretLast4}` : "—"}
                  </p>
                </div>
              </>
            )}
            <div>
              <p className="text-caption font-semibold uppercase tracking-wide text-muted-foreground">
                Edge IDs
              </p>
              <p className="mt-1 font-mono text-xs text-foreground">
                {microgrid.ems_known_edge_ids.length > 0
                  ? microgrid.ems_known_edge_ids.join(", ")
                  : "—"}
              </p>
            </div>
            {microgrid.ems_type === "direct_url" && (
              <div>
                <p className="text-caption font-semibold uppercase tracking-wide text-muted-foreground">
                  Authentication
                </p>
                <p className="mt-1 font-mono text-xs text-foreground">
                  {hasStoredKeycloak
                    ? "Keycloak"
                    : microgrid.ems_has_bearer_token
                      ? "Bearer token"
                      : microgrid.ems_basic_auth_username
                        ? `Username (basic): ${microgrid.ems_basic_auth_username}`
                        : "None"}
                </p>
              </div>
            )}
          </div>

          {/* Right column */}
          <div className="flex flex-col items-start gap-3">
            <StatusChip kind="openemsBackendHealth" status={health} />
            {microgrid.ems_last_discover_at ? (
              <p className="text-xs text-muted-foreground">
                Last successful discovery:{" "}
                <LocalDate value={microgrid.ems_last_discover_at} relative />
                {typeof microgrid.ems_last_discover_count === "number" && (
                  <> · {microgrid.ems_last_discover_count} edge{microgrid.ems_last_discover_count === 1 ? "" : "s"} found</>
                )}
              </p>
            ) : (
              <p className="text-xs text-muted-foreground">
                No discovery has run yet.
              </p>
            )}
            {canConfigure && (
              <button
                type="button"
                onClick={handleTestAgain}
                disabled={testingAgain}
                className="rounded-md border border-border bg-card px-3 py-1.5 text-xs font-medium text-foreground hover:bg-muted disabled:cursor-not-allowed disabled:opacity-60"
              >
                {testingAgain ? "Testing…" : "Test again"}
              </button>
            )}
          </div>
        </div>

        {canConfigure && !isEditing && (
          <div className="mt-5 flex justify-end">
            <button
              type="button"
              onClick={handleReconfigureClick}
              className="rounded-md bg-primary px-3 py-1.5 text-sm font-medium text-primary-foreground hover:opacity-90"
            >
              Reconfigure
            </button>
          </div>
        )}
      </div>
    ) : null;

  // Form (visible when editing)
  const form = isEditing && formType ? (
    <form onSubmit={handleSubmit} className="rounded-md border border-border bg-card p-5 shadow-elev-1 space-y-5">
      <div>
        <p className="text-caption font-semibold uppercase tracking-wide text-muted-foreground">
          {initialMode === "empty" ? "New connection" : "Reconfigure connection"}
        </p>
        <h4 className="mt-1 text-lg font-semibold text-foreground">
          {formType === "cloud_aws" ? "Cloud (AWS)" : "Direct URL"}
        </h4>
      </div>

      {formType === "cloud_aws" ? (
        <>
          <fieldset className="space-y-3">
            <legend className="text-caption font-semibold uppercase tracking-wide text-muted-foreground">
              Endpoint
            </legend>
            <div>
              <label htmlFor="lambda-url" className="mb-1 block text-xs font-medium text-foreground">
                Lambda function URL
              </label>
              <Input
                id="lambda-url"
                type="url"
                value={backendUrl}
                onChange={(e) => setBackendUrl(e.target.value)}
                placeholder="https://<id>.lambda-url.<region>.on.aws/"
                required
                className="font-mono text-xs"
              />
            </div>
            <div>
              <label htmlFor="aws-region" className="mb-1 block text-xs font-medium text-foreground">
                AWS region
              </label>
              <Select value={region} onValueChange={setRegion}>
                <SelectTrigger id="aws-region">
                  <SelectValue placeholder="us-east-1" />
                </SelectTrigger>
                <SelectContent>
                  {AWS_REGIONS.map((r) => (
                    <SelectItem key={r} value={r}>
                      {r}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </fieldset>

          <fieldset className="space-y-3">
            <legend className="text-caption font-semibold uppercase tracking-wide text-muted-foreground">
              Credentials
            </legend>
            <div>
              <label htmlFor="access-key-id" className="mb-1 block text-xs font-medium text-foreground">
                Access key ID
              </label>
              <Input
                id="access-key-id"
                type="text"
                value={accessKeyId}
                onChange={(e) => setAccessKeyId(e.target.value)}
                autoComplete="off"
                spellCheck={false}
                required
                className="font-mono text-xs"
              />
            </div>
            <div>
              <label htmlFor="secret-access-key" className="mb-1 block text-xs font-medium text-foreground">
                Secret access key
              </label>
              <Input
                id="secret-access-key"
                type="password"
                value={secretAccessKey}
                onChange={(e) => setSecretAccessKey(e.target.value)}
                autoComplete="off"
                spellCheck={false}
                placeholder={
                  initialMode === "configured"
                    ? "Leave blank to keep the current secret"
                    : ""
                }
                className="font-mono text-xs"
              />
              {initialMode === "configured" && (
                <p className="mt-1 text-caption text-muted-foreground">
                  Leave blank to keep the current secret. If you change the
                  backend URL, enter it again.
                </p>
              )}
            </div>
          </fieldset>
        </>
      ) : (
        <>
          <div>
            <label htmlFor="backend-url" className="mb-1 block text-xs font-medium text-foreground">
              Backend URL
            </label>
            <Input
              id="backend-url"
              type="url"
              value={backendUrl}
              onChange={(e) => setBackendUrl(e.target.value)}
              placeholder="https://openems.example.com"
              required
              className="font-mono text-xs"
            />
            <p className="mt-1 text-caption text-muted-foreground">
              The address of the OpenEMS Backend REST/JSON-RPC API — not the
              OpenEMS UI. `/jsonrpc` is appended automatically, so enter the
              base path without it.
            </p>
          </div>

          {/* HTTP Basic credentials (#327). Optional: leave both blank for an
              unauthenticated backend. Required together — the route rejects a
              half-filled pair, because a username with no password sends a
              well-formed header carrying an empty password and the backend
              reports bad credentials rather than missing ones. */}
          <fieldset className="space-y-3 rounded-md border border-border p-3">
            <legend className="px-1 text-xs font-medium text-muted-foreground">
              Authentication (optional)
            </legend>
            <p className="text-caption text-muted-foreground">
              Leave blank if your backend accepts unauthenticated requests. If
              the REST API is enabled with credentials, enter them here and
              they are stored encrypted.
            </p>
            <div>
              <label htmlFor="basic-auth-username" className="mb-1 block text-xs font-medium text-foreground">
                Username
              </label>
              <Input
                id="basic-auth-username"
                type="text"
                value={basicAuthUsername}
                onChange={(e) => setBasicAuthUsername(e.target.value)}
                autoComplete="off"
                spellCheck={false}
                className="font-mono text-xs"
              />
            </div>
            <div>
              <label htmlFor="basic-auth-password" className="mb-1 block text-xs font-medium text-foreground">
                Password
              </label>
              <Input
                id="basic-auth-password"
                type="password"
                value={basicAuthPassword}
                onChange={(e) => setBasicAuthPassword(e.target.value)}
                autoComplete="off"
                spellCheck={false}
                placeholder={
                  hasStoredBasicAuthPassword
                    ? "Leave blank to keep the current password"
                    : ""
                }
                className="font-mono text-xs"
              />
              {hasStoredBasicAuthPassword && (
                <p className="mt-1 text-caption text-muted-foreground">
                  Leave blank to keep the current password. If you change
                  the backend URL, enter it again.
                </p>
              )}
            </div>
            {/* Bearer token (issue #4): Keycloak token for the dedicated MGM
                account. Mutually exclusive with the Basic pair above — the
                save route rejects a request naming both. */}
            <div>
              <label htmlFor="bearer-token" className="mb-1 block text-xs font-medium text-foreground">
                Bearer token
              </label>
              <Input
                id="bearer-token"
                type="password"
                value={bearerToken}
                onChange={(e) => setBearerToken(e.target.value)}
                autoComplete="off"
                spellCheck={false}
                placeholder={
                  hasStoredBearerToken
                    ? "Leave blank to keep the current token"
                    : ""
                }
                className="font-mono text-xs"
              />
              {hasStoredBearerToken ? (
                <p className="mt-1 text-caption text-muted-foreground">
                  A token is on record — leave blank to keep it, unless you
                  change the backend URL. Typing a username above switches to
                  Basic and clears it.
                </p>
              ) : (
                <p className="mt-1 text-caption text-muted-foreground">
                  For backends behind Keycloak: the dedicated account&apos;s
                  token. Leave blank for Basic or unauthenticated access.
                </p>
              )}
            </div>
            {/* Keycloak client-credentials (issue #4 follow-up): the server
                obtains and refreshes access tokens itself, so the dedicated
                account keeps working without retyping. Mutually exclusive
                with both fields above — the save route rejects a mix. */}
            <div>
              <label htmlFor="keycloak-token-url" className="mb-1 block text-xs font-medium text-foreground">
                Keycloak token URL
              </label>
              <Input
                id="keycloak-token-url"
                type="text"
                value={keycloakTokenUrl}
                onChange={(e) => setKeycloakTokenUrl(e.target.value)}
                autoComplete="off"
                spellCheck={false}
                placeholder="https://keycloak.example/realms/energy/protocol/openid-connect/token"
                className="font-mono text-xs"
              />
            </div>
            <div>
              <label htmlFor="keycloak-client-id" className="mb-1 block text-xs font-medium text-foreground">
                Keycloak client ID
              </label>
              <Input
                id="keycloak-client-id"
                type="text"
                value={keycloakClientId}
                onChange={(e) => setKeycloakClientId(e.target.value)}
                autoComplete="off"
                spellCheck={false}
                className="font-mono text-xs"
              />
            </div>
            <div>
              <label htmlFor="keycloak-client-secret" className="mb-1 block text-xs font-medium text-foreground">
                Keycloak client secret
              </label>
              <Input
                id="keycloak-client-secret"
                type="password"
                value={keycloakClientSecret}
                onChange={(e) => setKeycloakClientSecret(e.target.value)}
                autoComplete="off"
                spellCheck={false}
                placeholder={
                  hasStoredKeycloak
                    ? "Leave blank to keep the current secret"
                    : ""
                }
                className="font-mono text-xs"
              />
              {hasStoredKeycloak ? (
                <p className="mt-1 text-caption text-muted-foreground">
                  A Keycloak client is on record — leave blank to keep its
                  secret, unless you change the backend URL or the token URL.
                  Naming a bearer token or username above switches away and
                  clears it.
                </p>
              ) : (
                <p className="mt-1 text-caption text-muted-foreground">
                  Retype the URL and client ID with a blank secret to keep a
                  stored one; leave all three blank to clear Keycloak.
                </p>
              )}
            </div>
          </fieldset>
        </>
      )}

      {/* Known edge IDs — shown for both connection types, below credentials (#112) */}
      <div>
        <label htmlFor="known-edge-ids" className="mb-1 block text-xs font-medium text-foreground">
          Known edge IDs (optional)
        </label>
        <Input
          id="known-edge-ids"
          type="text"
          value={knownEdgeIds}
          onChange={(e) => setKnownEdgeIds(e.target.value)}
          placeholder="edge0, edge1, edge2"
          autoComplete="off"
          spellCheck={false}
          className="font-mono text-xs"
        />
        <p className="mt-1 text-caption text-muted-foreground">
          Automatic discovery lists edges when this connection has an OpenEMS UI username and password. Enter IDs here only for connections that cannot use UI discovery.
        </p>
      </div>

      {outcome && (
        <OutcomeBanner outcome={outcome} />
      )}

      {testOutcome && testOutcome.kind === "success" && (
        <Banner tone="success" title="Connection test passed">
          Reached the backend{testOutcome.edgeCount > 0 ? ` — ${testOutcome.edgeCount} edge${testOutcome.edgeCount === 1 ? "" : "s"} responded` : ""}. Nothing was saved.
        </Banner>
      )}
      {testOutcome && testOutcome.kind === "failure" && (
        <Banner tone="destructive" title="Connection test failed">
          {testOutcome.message} Nothing was saved.
        </Banner>
      )}

      <div className="flex items-center justify-end gap-2">
        <button
          type="button"
          onClick={handleCancel}
          className="rounded-md px-3 py-1.5 text-sm font-medium text-foreground hover:bg-muted"
        >
          Cancel
        </button>
        <button
          type="button"
          onClick={handleTestWithoutSave}
          disabled={testing || saving}
          className="rounded-md border border-border bg-card px-3 py-1.5 text-sm font-medium text-foreground hover:bg-muted disabled:cursor-not-allowed disabled:opacity-60"
        >
          {testing ? "Testing…" : "Test without saving"}
        </button>
        <button
          type="submit"
          disabled={saving}
          className="inline-flex items-center gap-2 rounded-md bg-primary px-3 py-1.5 text-sm font-medium text-primary-foreground hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-60"
        >
          {saving ? (
            <>
              <span aria-hidden="true" className="inline-block h-3 w-3 animate-spin rounded-full border-2 border-primary-foreground border-r-transparent" />
              Testing connection…
            </>
          ) : (
            "Save & test connection"
          )}
        </button>
      </div>
    </form>
  ) : null;

  return (
    <div className="space-y-4">
      {header}

      {/* Copy depends on the operator line below rendering — "the people
          listed below" resolves to <EmsOperatorLine />. Do not remove one
          without rewriting the other. */}
      {!canConfigure && mode === "configured" && (
        <Banner tone="info" title="Read-only">
          You can view this connection but not change it. The organization
          managers listed below and super admins can.
        </Banner>
      )}

      {summaryCard}

      <EmsOperatorLine operators={emsOperators} />

      {showMidPeriodBanner && (
        <Banner
          tone="warn"
          title="There's an open billing period"
          action={
            <Link
              href={`/microgrids/${microgrid.id}/billing`}
              className="text-sm font-medium text-warning-fg underline"
            >
              Open billing periods →
            </Link>
          }
        >
          Close or delete the draft period first — changing the OpenEMS
          backend requires rediscovering devices and would invalidate
          readings from the current period.
        </Banner>
      )}

      {/* In configured mode, surface Test-again outcome above the card so it
          doesn't disappear when the form is hidden. */}
      {!isEditing && outcome && <OutcomeBanner outcome={outcome} />}

      {form}

      <ConfirmDialog
        open={typedConfirmOpen}
        onOpenChange={(next) => {
          setTypedConfirmOpen(next);
          if (!next) setPendingPayload(null);
        }}
        tone="neutral"
        title="Confirm backend change"
        description={`This microgrid has ${closedPeriodsCount} closed billing period${closedPeriodsCount === 1 ? "" : "s"}. Changing the OpenEMS backend may affect historical invoice verification if edge IDs differ after rediscovery.`}
        confirmLabel="Save & test"
        requireTypedConfirmation={{
          label: "Type the microgrid name to confirm",
          expected: microgrid.name,
        }}
        onConfirm={handleTypedConfirm}
      />
    </div>
  );
}

function OutcomeBanner({ outcome }: { outcome: SaveOutcome }) {
  if (outcome.kind === "success") {
    return (
      <Banner tone="success" title="Connected">
        {outcome.message || `Connected. ${outcome.edgeCount} edge${outcome.edgeCount === 1 ? "" : "s"} validated.`}
      </Banner>
    );
  }
  if (outcome.kind === "zero_edges") {
    return (
      <Banner tone="warn" title="No edges discovered">
        {outcome.message || "The OpenEMS Backend returned zero edges."}
      </Banner>
    );
  }
  if (outcome.kind === "invalid_edges") {
    return (
      <Banner tone="destructive" title="Edge IDs not found">
        {outcome.message} Remove or fix:{" "}
        <span className="font-mono">{outcome.invalidEdges.join(", ")}</span>
      </Banner>
    );
  }
  if (outcome.kind === "auth_failed") {
    return (
      <Banner tone="destructive" title="Authentication failed">
        {outcome.message ||
          "Verify your AWS credentials and region (common cause: rotated access key)."}
      </Banner>
    );
  }
  if (outcome.kind === "unreachable") {
    return (
      <Banner tone="destructive" title="Backend unreachable">
        {outcome.message ||
          "Could not reach the OpenEMS Backend. Check the URL and that the host is reachable from Vercel."}
      </Banner>
    );
  }
  if (outcome.kind === "permission_denied") {
    return (
      <Banner tone="destructive" title="Permission denied">
        {outcome.message}
      </Banner>
    );
  }
  return (
    <Banner tone="destructive" title="Something went wrong">
      {outcome.message}
    </Banner>
  );
}

/**
 * Attributability line: who can configure this connection.
 *
 * This is the surface the read-only banner points at ("the people listed
 * below"), and the only place the answer to "who do I ask" becomes visible to
 * a human — so it renders in both the read-only and the configurable state
 * rather than only for viewers who cannot edit.
 *
 * Data comes from `fn_list_ems_operators`, which since #321 returns the org
 * managers of the microgrid's parent org and applies its own access gate,
 * returning zero rows for a microgrid the caller cannot access. An empty list
 * therefore means "this org has no managers" for anyone who can see this page
 * at all — if that function's gate or its population is changed again, this
 * copy needs revisiting.
 */
function EmsOperatorLine({
  operators,
}: {
  operators: { userId: string; name: string }[];
}) {
  return (
    <p
      className="text-xs text-muted-foreground"
      data-testid="ems-operator-line"
    >
      {operators.length === 0 ? (
        <>
          This organisation has no managers yet, so only super admins can
          configure this connection.
        </>
      ) : (
        <>
          {/* Names the role the list holds: a super admin who also
              manages the organization is listed for that row, so "plus
              super admins" read as if they were not one (#238). */}
          Organization managers who can configure this connection:{" "}
          <span className="text-foreground">
            {operators.map((o) => o.name).join(", ")}
          </span>
          . Super admins can too.
        </>
      )}
    </p>
  );
}
