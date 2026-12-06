/**
 * Supabase implementation of `PaymentsRepository`.
 *
 * Composition-root module: the ONLY place in the Payments plugin allowed to
 * touch the Supabase client, auth helpers, and plugin state. The capability
 * consumes the repository interface — see
 * `__tests__/payments-import-boundary.test.ts`.
 */
import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import { isPluginEnabledForOrg } from "@/lib/plugins/state";
import type {
  AttentionAttempt,
  BillSnapshot,
  MerchantAccountPublic,
  MerchantAccountSecret,
  MerchantAccountSetup,
  PaymentAttempt,
  PaymentReceipt,
  PaymentsRepository,
  RepositoryError,
} from "../repository";
import { ATTEMPT_NOT_OPEN } from "../repository";
import { billCurrency, billPeriodLabel } from "../bill-label";

/**
 * How many worker passes check a notification before it is dead-lettered.
 * `fn_payment_due_notifications` (newest definition in
 * `20261010202643_payments_integrity.sql`) writes the same 12 twice: it
 * leases only rows below it and dead-letters due rows at it. If that function
 * is re-issued with another limit, change this with it.
 */
export const NOTIFICATION_TRY_LIMIT = 12;

/**
 * Seconds until a failed notification is due again after `tries` worker
 * passes: doubling from a minute, at most an hour, and never less than the
 * caller's `retryInSeconds` (five minutes by default, the worker's schedule).
 * With one try counted per pass, the twelfth pass comes about seven hours
 * after the first.
 */
export function notificationRetryDelaySeconds(tries: number, retryInSeconds?: number | null): number {
  return Math.max(retryInSeconds ?? 300, Math.min(3600, 60 * 2 ** tries));
}

const ACCOUNT_COLUMNS = "id, org_id, provider, display_name, sandbox, consumer_key, base_url, ipn_id, ipn_url, version, disabled, last_tested_at, last_test_status, last_test_message";

const SETUP_COLUMNS = "id, version, is_default, display_name, sandbox, consumer_key, ipn_id, ipn_url, disabled, last_test_status";

function toSetup(row: Record<string, unknown>): MerchantAccountSetup {
  return {
    id: String(row.id),
    version: Number(row.version ?? 1),
    is_default: Boolean(row.is_default),
    display_name: String(row.display_name ?? ""),
    sandbox: Boolean(row.sandbox),
    consumer_key: String(row.consumer_key ?? ""),
    ipn_id: (row.ipn_id as string | null) ?? null,
    ipn_url: (row.ipn_url as string | null) ?? null,
    disabled: Boolean(row.disabled),
    last_test_status: (row.last_test_status as string | null) ?? null,
  };
}

function toError(error: { code?: string; message?: string; details?: string | null }): RepositoryError {
  return {
    code: error.code,
    message: error.message ?? "Unknown database error",
    ...(typeof error.details === "string" && error.details !== "" ? { details: error.details } : {}),
  };
}

function toPublic(row: Record<string, unknown>, origin: MerchantAccountPublic["origin"], communityId: string | null): MerchantAccountPublic {
  return {
    id: String(row.id),
    org_id: String(row.org_id),
    provider: "pesapal",
    display_name: String(row.display_name ?? "Default Pesapal account"),
    sandbox: Boolean(row.sandbox ?? true),
    consumer_key: String(row.consumer_key ?? ""),
    base_url: String(row.base_url ?? ""),
    ipn_id: (row.ipn_id as string | null) ?? null,
    ipn_url: (row.ipn_url as string | null) ?? null,
    version: Number(row.version ?? 1),
    disabled: Boolean(row.disabled ?? false),
    last_tested_at: (row.last_tested_at as string | null) ?? null,
    last_test_status: (row.last_test_status as string | null) ?? null,
    last_test_message: (row.last_test_message as string | null) ?? null,
    origin,
    community_id: communityId,
  };
}

export function createSupabasePaymentsRepository(
  supabase: SupabaseClient,
  writer: SupabaseClient = supabase
): PaymentsRepository {
  return {
    // Both reads reject when plugin state cannot be read, a database error
    // included, so the capability can tell "off" from "unknown" and fail
    // closed. They are not the plugins/state.ts helpers of the same names,
    // which read a database error as `false`; checkout would then answer
    // 409 where it must answer 503.
    async isPaymentsEnabled(organizationId: string) {
      return isPluginEnabledForOrg(supabase, organizationId, "payments");
    },

    async isPesapalEnabled(organizationId: string) {
      return isPluginEnabledForOrg(supabase, organizationId, "pesapal");
    },

    async getLineItemOrganization(lineItemId: string) {
      const { data: item, error: itemError } = await supabase
        .from("billing_line_items")
        .select("id, billing_period_id")
        .eq("id", lineItemId)
        .maybeSingle<{ id: string; billing_period_id: string }>();
      if (itemError) throw new Error("Could not load bill");
      if (!item) return null;
      const { data: period } = await supabase
        .from("billing_periods")
        .select("id, microgrid_id")
        .eq("id", item.billing_period_id)
        .maybeSingle<{ id: string; microgrid_id: string }>();
      if (!period) return null;
      const { data: microgrid } = await supabase
        .from("microgrids")
        .select("id, community_id")
        .eq("id", period.microgrid_id)
        .maybeSingle<{ id: string; community_id: string }>();
      if (!microgrid) return null;
      const { data: community } = await supabase
        .from("communities")
        .select("id, org_id")
        .eq("id", microgrid.community_id)
        .maybeSingle<{ id: string; org_id: string }>();
      if (!community) return null;
      return { lineItemId: item.id, orgId: community.org_id };
    },

    async loadBillSnapshot(lineItemId: string): Promise<BillSnapshot | null> {
      const { data: item, error: itemError } = await supabase
        .from("billing_line_items")
        .select("id, tenant_id, total_amount, updated_at, payment_status, billing_period_id")
        .eq("id", lineItemId)
        .maybeSingle<{
          id: string;
          tenant_id: string;
          total_amount: number;
          payment_status: string;
          updated_at: string | null;
          billing_period_id: string;
        }>();
      if (itemError) throw new Error("Could not load bill");
      if (!item) return null;
      const { data: period } = await supabase
        .from("billing_periods")
        .select("id, microgrid_id, status, start_date, end_date")
        .eq("id", item.billing_period_id)
        .maybeSingle<{
          id: string;
          microgrid_id: string;
          status: "draft" | "closed";
          start_date: string;
          end_date: string;
        }>();
      if (!period) return null;
      const { data: microgrid } = await supabase
        .from("microgrids")
        .select("id, community_id, currency")
        .eq("id", period.microgrid_id)
        .maybeSingle<{ id: string; community_id: string; currency: string }>();
      if (!microgrid) return null;
      const { data: community } = await supabase
        .from("communities")
        .select("id, org_id")
        .eq("id", microgrid.community_id)
        .maybeSingle<{ id: string; org_id: string }>();
      if (!community) return null;
      const { data: tenant } = await supabase
        .from("tenants")
        .select("id, display_name, primary_email, primary_phone")
        .eq("id", item.tenant_id)
        .maybeSingle<{
          id: string;
          display_name: string;
          primary_email: string | null;
          primary_phone: string | null;
        }>();
      if (!tenant) return null;
      const parts = tenant.display_name.trim().split(/\s+/);
      return {
        lineItemId: item.id,
        orgId: community.org_id,
        communityId: microgrid.community_id,
        totalAmount: Number(item.total_amount),
        currency: billCurrency(microgrid.currency),
        updatedAt: item.updated_at ?? null,
        paymentStatus: item.payment_status,
        periodStatus: period.status,
        contactEmail: tenant.primary_email,
        contactPhone: tenant.primary_phone,
        contactFirstName: parts[0] ?? "",
        contactLastName: parts.slice(1).join(" "),
        periodLabel: billPeriodLabel(period.start_date, period.end_date),
      };
    },

    async resolveMerchantAccount({ orgId, communityId }) {
      // Explicit resolution: override row present → use it (broken errors);
      // absent → org default.
      const { data: override, error: overrideError } = await supabase
        .from("community_payment_overrides")
        .select("id, merchant_account_id")
        .eq("community_id", communityId)
        .maybeSingle<{ id: string; merchant_account_id: string | null }>();
      if (overrideError) throw new Error("Could not resolve community payment override");
      if (override) {
        if (!override.merchant_account_id) {
          return {
            ok: false as const,
            code: "override_broken" as const,
            message:
              "This community has a broken payment override with no merchant account. Fix the override instead of charging the organization default.",
          };
        }
        const { data: account, error } = await supabase
          .from("payment_merchant_accounts")
          .select(ACCOUNT_COLUMNS)
          .eq("id", override.merchant_account_id)
          .maybeSingle<Record<string, unknown>>();
        if (error) return { ok: false as const, code: "override_broken" as const, message: error.message };
        if (!account || (account as Record<string, unknown>).org_id !== orgId) {
          return {
            ok: false as const,
            code: "override_broken" as const,
            message: "The community's override account is missing. Fix the override instead of charging another account.",
          };
        }
        if ((account as Record<string, unknown>).disabled === true) {
          return {
            ok: false as const,
            code: "disabled" as const,
            message: "The community's override account is disabled. Reconfigure it to resume checkouts.",
          };
        }
        const secret = await readMerchantSecret(supabase, String((account as Record<string, unknown>).id));
        if (!secret) {
          return {
            ok: false as const,
            code: "override_broken" as const,
            message: "Could not decrypt the override account secret.",
          };
        }
        const pub = toPublic(account as Record<string, unknown>, "community_override", communityId);
        return { ok: true as const, account: { ...pub, secret }, origin: "community_override" as const };
      }
      const { data: account, error: accountError } = await supabase
        .from("payment_merchant_accounts")
        .select(ACCOUNT_COLUMNS)
        .eq("org_id", orgId)
        .eq("provider", "pesapal")
        .eq("is_default", true)
        .order("created_at", { ascending: true })
        .limit(1)
        .maybeSingle<Record<string, unknown>>();
      if (accountError) throw new Error("Could not resolve payment account");
      if (!account) {
        return { ok: false as const, code: "unconfigured" as const, message: "No Pesapal account configured for this organization." };
      }
      if ((account as Record<string, unknown>).disabled === true) {
        return { ok: false as const, code: "disabled" as const, message: "The organization payment account is disabled." };
      }
      const secret = await readMerchantSecret(supabase, String((account as Record<string, unknown>).id));
      if (!secret) {
        return { ok: false as const, code: "unconfigured" as const, message: "Payment account secret is unavailable." };
      }
      const pub = toPublic(account as Record<string, unknown>, "org_default", null);
      return { ok: true as const, account: { ...pub, secret }, origin: "org_default" as const };
    },

    async loadMerchantAccountPublic({ orgId, communityId }) {
      // The scope check, the override and the org default are independent
      // reads, so they load together. They are judged in the order below, so
      // the outcome is the same as reading them one at a time; the default
      // is used, and its error raised, only when the community has no
      // override row.
      const [
        { data: community, error: scopeError },
        { data: override, error: overrideError },
        { data: defaultAccount, error: defaultAccountError },
      ] = await Promise.all([
        supabase.from("communities").select("id").eq("id", communityId).eq("org_id", orgId).maybeSingle(),
        supabase
          .from("community_payment_overrides")
          .select("id, merchant_account_id")
          .eq("community_id", communityId)
          .maybeSingle<{ id: string; merchant_account_id: string | null }>(),
        supabase
          .from("payment_merchant_accounts")
          .select(ACCOUNT_COLUMNS)
          .eq("org_id", orgId)
          .eq("provider", "pesapal")
          .eq("is_default", true)
          .order("created_at", { ascending: true })
          .limit(1)
          .maybeSingle<Record<string, unknown>>(),
      ]);
      if (scopeError) throw new Error("Could not authorize community");
      if (!community) return { ok: false as const, code: "payments_scope_mismatch", message: "Community not available in this organization." };
      if (overrideError) throw new Error("Could not load community payment override");
      if (override?.merchant_account_id) {
        const { data: account, error: accountError } = await supabase
          .from("payment_merchant_accounts")
          .select(ACCOUNT_COLUMNS)
          .eq("id", override.merchant_account_id)
          .maybeSingle<Record<string, unknown>>();
        if (accountError) throw new Error("Could not load override payment account");
        if (!account || account.org_id !== orgId) {
          return { ok: true as const, account: null, hasOverride: true };
        }
        return {
          ok: true as const,
          account: toPublic(account as Record<string, unknown>, "community_override", communityId),
          hasOverride: true,
        };
      }
      if (override && !override.merchant_account_id) {
        return { ok: true as const, account: null, hasOverride: true };
      }
      if (defaultAccountError) throw new Error("Could not load payment account");
      if (!defaultAccount) return { ok: true as const, account: null, hasOverride: false };
      return {
        ok: true as const,
        account: toPublic(defaultAccount, "org_default", null),
        hasOverride: false,
      };
    },

    async findActiveAttempt({ lineItemId, amount, currency }) {
      const { data, error } = await supabase
        .from("payment_attempts")
        .select("*")
        .eq("line_item_id", lineItemId)
        .in("status", ["pending", "confirmation_pending"])
        .order("created_at", { ascending: false })
        .limit(5);
      if (error) throw new Error("Could not load payment attempts");
      const rows = (data ?? []) as unknown as PaymentAttempt[];
      return (
        rows.find(
          (r) =>
            Number(r.amount) === Number(amount) &&
            r.currency === currency &&
            Number(r.bill_revision_total) === Number(amount)
        ) ?? null
      );
    },

    async findBlockedAttempt(lineItemId: string) {
      const { data, error } = await supabase
        .from("payment_attempts")
        .select("*")
        .eq("line_item_id", lineItemId)
        .eq("status", "needs_reconciliation")
        .order("created_at", { ascending: false })
        .limit(1)
        .maybeSingle<PaymentAttempt>();
      if (error) throw new Error("Could not load blocked attempt");
      return data ?? null;
    },

    async createAttempt(input) {
      const { data, error } = await writer.rpc("fn_payment_reserve_checkout", {
        _org_id: input.orgId, _line_item_id: input.lineItemId, _community_id: input.communityId,
        _account_id: input.merchantAccountId, _account_version: input.merchantAccountVersion,
        _amount: input.amount, _currency: input.currency, _revision: input.billRevisionUpdatedAt,
        _reference: input.merchantReference,
      });
      if (error) return { attempt: null, error: toError(error) };
      return { attempt: data as unknown as PaymentAttempt, error: null };
    },

    async updateAttemptTracking(input) {
      const update = writer
        .from("payment_attempts")
        .update({
          provider_tracking_id: input.providerTrackingId,
          ...(input.checkoutUrl !== undefined ? { checkout_url: input.checkoutUrl } : {}),
          ...(input.status ? { status: input.status } : {}),
        })
        .eq("id", input.attemptId);
      if (!input.requireOpen) {
        const { error } = await update;
        return error ? toError(error) : null;
      }
      const { data, error } = await update
        .in("status", ["pending", "confirmation_pending"])
        .select("id");
      if (error) return toError(error);
      return (data ?? []).length > 0
        ? null
        : { code: ATTEMPT_NOT_OPEN, message: "Payment attempt is no longer open" };
    },

    async markAttemptStatus(input) {
      // An attempt another request has already closed (superseded, settled)
      // keeps its status; reopening it would block the bill again.
      const { error } = await writer
        .from("payment_attempts")
        .update({
          status: input.status,
          failure_code: input.failureCode ?? null,
          failure_message: input.failureMessage ?? null,
        })
        .eq("id", input.attemptId)
        .in("status", ["pending", "confirmation_pending"]);
      return error ? toError(error) : null;
    },

    async failUnlinkedAttempt(input) {
      const { data, error } = await writer
        .from("payment_attempts")
        .update({
          status: "failed",
          failure_code: input.failureCode,
          failure_message: input.failureMessage,
        })
        .eq("id", input.attemptId)
        .in("status", ["pending", "confirmation_pending"])
        .is("provider_tracking_id", null)
        .is("checkout_url", null)
        .select("id");
      if (error) return { failed: false, error: toError(error) };
      return { failed: (data ?? []).length > 0, error: null };
    },

    async getAttempt(attemptId: string) {
      const { data, error } = await supabase
        .from("payment_attempts")
        .select("*")
        .eq("id", attemptId)
        .maybeSingle<PaymentAttempt>();
      if (error) throw new Error("Could not load payment attempt");
      return (data as unknown as PaymentAttempt | null) ?? null;
    },

    async listAttemptsForLineItem(lineItemId: string) {
      const { data, error } = await supabase
        .from("payment_attempts")
        .select("*")
        .eq("line_item_id", lineItemId)
        .order("created_at", { ascending: true });
      if (error) throw new Error("Could not load payment history");
      return ((data ?? []) as unknown as PaymentAttempt[]) ?? [];
    },

    async listAttentionAttempts(input) {
      // The tracking id and the receipts are read only to say whether the
      // provider knows of the attempt; neither leaves this function.
      let query = supabase
        .from("payment_attempts")
        .select("id, line_item_id, status, failure_code, updated_at, community_id, provider_tracking_id, payment_receipts(count)")
        .eq("org_id", input.orgId)
        .eq("status", input.status);
      if (input.since !== undefined) query = query.gte("updated_at", input.since);
      // NOT IN alone would also drop a row whose failure code is null. The
      // codes are the capability's own constants, never request input.
      if (input.exceptFailureCodes?.length) {
        query = query.or(`failure_code.is.null,failure_code.not.in.(${input.exceptFailureCodes.join(",")})`);
      }
      if (input.onlyFailureCode !== undefined) query = query.eq("failure_code", input.onlyFailureCode);
      const { data, error } = await query
        .order("updated_at", { ascending: false })
        .order("id", { ascending: true })
        .limit(input.limit);
      if (error) throw new Error("Could not load payment attempts");
      type Row = {
        id: string;
        line_item_id: string;
        status: AttentionAttempt["status"];
        failure_code: string | null;
        updated_at: string;
        community_id: string | null;
        provider_tracking_id: string | null;
        payment_receipts: { count: number }[] | null;
      };
      return ((data ?? []) as unknown as Row[]).map((row) => ({
        id: row.id,
        lineItemId: row.line_item_id,
        status: row.status,
        failureCode: row.failure_code,
        updatedAt: row.updated_at,
        communityId: row.community_id,
        reachedProvider: Boolean(row.provider_tracking_id) || (row.payment_receipts?.[0]?.count ?? 0) > 0,
      }));
    },

    async recordReceipt(input) {
      const { error } = await writer.from("payment_receipts").insert({
        org_id: input.orgId,
        attempt_id: input.attemptId,
        amount: input.amount,
        currency: input.currency,
        provider: "pesapal",
        provider_status: input.providerStatus,
        provider_tracking_id: input.providerTrackingId,
        confirmation_code: input.confirmationCode,
        payment_method: input.paymentMethod,
        raw_payload: input.rawPayload,
      });
      if (error) {
        // Idempotent duplicate delivery: unique violation means already stored.
        if (error.code === "23505") return { created: false, error: null };
        return { created: false, error: toError(error) };
      }
      return { created: true, error: null };
    },

    async listExternalAdjustments(lineItemId) {
      const { data, error } = await supabase.from("payment_events").select("at, raw_payload").eq("line_item_id", lineItemId).eq("source", "manual");
      if (error) throw new Error("Could not load payment adjustments");
      return (data ?? []).flatMap(row => {
        const payload = row.raw_payload as Record<string, unknown> | null;
        return payload && typeof payload.external_amount === "number" ? [{ amount: payload.external_amount, reference: typeof payload.reference === "string" ? payload.reference : null, notes: typeof payload.notes === "string" ? payload.notes : null, at: row.at }] : [];
      });
    },

    async listReceiptsForAttempt(attemptId: string) {
      const { data, error } = await supabase
        .from("payment_receipts")
        .select("id, attempt_id, amount, currency, provider_status, provider_tracking_id, confirmation_code, payment_method, created_at")
        .eq("attempt_id", attemptId)
        .order("created_at", { ascending: true });
      // Throws like the other history reads: listHistory's received total
      // and difference are built from these, so a failed read must not
      // read as "no receipts".
      if (error) throw new Error("Could not load payment receipts");
      return ((data ?? []) as unknown as PaymentReceipt[]) ?? [];
    },

    async upsertNotification(input) {
      const { data, error } = await writer.rpc("fn_payment_enqueue_notification", {
        _org: input.orgId, _tracking: input.trackingId, _reference: input.merchantReference, _payload: input.rawPayload,
      });
      if (error) return { id: "", error: toError(error) };
      return { id: String(data), error: null };
    },

    async markNotification(input) {
      if (input.status === "failed") {
        // Reads the count and leaves it as it is: the worker's lease
        // (fn_payment_due_notifications) has already counted this try, and
        // counting it here too reached the limit after six passes. A failure
        // handled inline, for Pesapal's notification or the payer's return,
        // is not a worker pass and counts nothing.
        const { data: current } = await writer
          .from("payment_notifications")
          .select("attempt_count")
          .eq("id", input.id)
          .maybeSingle<{ attempt_count: number }>();
        const tries = current?.attempt_count ?? 0;
        const { error } = await writer
          .from("payment_notifications")
          .update({
            status: tries >= NOTIFICATION_TRY_LIMIT ? "dead_letter" : "failed",
            last_error: input.lastError ?? null,
            processed_attempt_id: input.processedAttemptId ?? null,
            next_retry_at: new Date(Date.now() + notificationRetryDelaySeconds(tries, input.retryInSeconds) * 1000).toISOString(),
          })
          .eq("id", input.id);
        return error ? toError(error) : null;
      }
      const { error } = await writer
        .from("payment_notifications")
        .update({
          status: input.status,
          last_error: input.lastError ?? null,
          processed_attempt_id: input.processedAttemptId ?? null,
        })
        .eq("id", input.id);
      return error ? toError(error) : null;
    },

    async dueNotifications(limit: number) {
      const { data, error } = await supabase.rpc("fn_payment_due_notifications", {
        _limit: limit,
      });
      if (error) return [];
      return (data ?? []) as {
        id: string;
        tracking_id: string;
        merchant_reference: string;
        attempt_count: number;
        raw_payload: unknown;
      }[];
    },

    async findAttemptByReference(merchantReference: string) {
      const { data, error } = await supabase
        .from("payment_attempts")
        .select("*")
        .eq("merchant_reference", merchantReference)
        .maybeSingle<PaymentAttempt>();
      if (error) throw new Error("Could not load payment attempt");
      return (data as unknown as PaymentAttempt | null) ?? null;
    },

    async findAttemptByTracking(trackingId: string) {
      const { data, error } = await supabase
        .from("payment_attempts")
        .select("*")
        .eq("provider_tracking_id", trackingId)
        .maybeSingle<PaymentAttempt>();
      if (error) throw new Error("Could not load payment attempt");
      return (data as unknown as PaymentAttempt | null) ?? null;
    },

    async applyBillPayment(input) {
      const { error } = await writer.rpc("fn_apply_payment_event", {
        _line_item_id: input.lineItemId,
        _to_status: input.toStatus,
        _source: "ipn",
        _actor_user_id: null,
        _raw_payload: input.rawPayload,
        _actor_kind: "system",
        _actor_ref: input.actorRef,
      });
      return { error: error ? toError(error) : null };
    },

    // Merchant setup and community overrides read through the caller's own
    // client, as the payment-accounts and override routes did, so row-level
    // security decides which organization's rows they see.
    async findSetupAccount(input) {
      const query = supabase.from("payment_merchant_accounts").select(SETUP_COLUMNS).eq("org_id", input.orgId);
      const { data, error } = await ("accountId" in input ? query.eq("id", input.accountId) : query.eq("is_default", true))
        .maybeSingle<Record<string, unknown>>();
      if (error) return { account: null, error: toError(error) };
      return { account: data ? toSetup(data) : null, error: null };
    },

    async findOverrideAccounts({ orgId, consumerKey, sandbox }) {
      const { data, error } = await supabase
        .from("payment_merchant_accounts")
        .select(SETUP_COLUMNS)
        .eq("org_id", orgId)
        .eq("is_default", false)
        .eq("consumer_key", consumerKey)
        .eq("sandbox", sandbox)
        .order("created_at", { ascending: true });
      if (error) return { accounts: [], error: toError(error) };
      return { accounts: ((data ?? []) as Record<string, unknown>[]).map(toSetup), error: null };
    },

    async readSetupSecret(accountId) {
      return readMerchantSecret(supabase, accountId);
    },

    async saveMerchantAccount(input) {
      // Encrypted on the caller's own client, as the route did.
      const { data: encrypted, error: encryptError } = await supabase.rpc("fn_ems_encrypt_secret", {
        p_plaintext: input.secret,
      });
      if (encryptError || !encrypted) {
        return { id: null, error: { code: "encrypt_failed", message: "Could not encrypt the secret" } };
      }
      const payload: Record<string, unknown> = {
        org_id: input.orgId,
        provider: "pesapal",
        display_name: input.displayName,
        is_default: input.isDefault,
        sandbox: input.sandbox,
        consumer_key: input.consumerKey,
        secret_encrypted: encrypted,
        base_url: input.baseUrl,
        ipn_id: input.ipnId,
        ipn_url: input.ipnUrl,
        disabled: false,
        last_tested_at: new Date().toISOString(),
        last_test_status: "success",
        last_test_message: "Connected. Pesapal authentication succeeded.",
      };
      const { data, error } = await writer.rpc("fn_payment_save_account", {
        _payload: payload,
        _account_id: input.accountId,
        _expected_version: input.expectedVersion,
      });
      if (error) return { id: null, error: toError(error) };
      return { id: typeof data === "string" ? data : null, error: null };
    },

    async getCommunityOrganization(communityId) {
      const { data, error } = await supabase
        .from("communities")
        .select("id, org_id")
        .eq("id", communityId)
        .maybeSingle<{ id: string; org_id: string }>();
      if (error) throw new Error("Could not load community");
      return data?.org_id ?? null;
    },

    async getMerchantAccountOrganization(accountId) {
      const { data, error } = await supabase
        .from("payment_merchant_accounts")
        .select("id, org_id")
        .eq("id", accountId)
        .maybeSingle<{ id: string; org_id: string }>();
      if (error) throw new Error("Could not load merchant account");
      return data?.org_id ?? null;
    },

    async getCommunityOverride(communityId) {
      const { data, error } = await supabase
        .from("community_payment_overrides")
        .select("merchant_account_id")
        .eq("community_id", communityId)
        .maybeSingle<{ merchant_account_id: string | null }>();
      if (error) throw new Error("Could not load community override");
      return data ? { merchantAccountId: data.merchant_account_id } : null;
    },

    async saveCommunityOverride({ orgId, communityId, merchantAccountId }) {
      const { error } = await supabase
        .from("community_payment_overrides")
        .upsert({ org_id: orgId, community_id: communityId, merchant_account_id: merchantAccountId }, { onConflict: "community_id" });
      return error ? toError(error) : null;
    },

    async clearCommunityOverride(communityId) {
      const { error } = await supabase.from("community_payment_overrides").delete().eq("community_id", communityId);
      return error ? toError(error) : null;
    },

    async reconcileAttempt(input) {
      const { error } = await writer.rpc("fn_payment_reconcile", {
        _attempt_id: input.attemptId, _action: input.action,
        _external_amount: input.externalAmount ?? 0, _reference: input.externalReference ?? null,
        _notes: input.notes ?? null, _actor: input.actorUserId,
        // The service role's value is kept as given (20261126180000), so the
        // person's client is passed here; omitted for a browser session. If
        // that trigger starts filling the column for the service role, revisit.
        _actor_client_id: input.actorClientId ?? undefined,
      });
      return { error: error ? toError(error) : null };
    },
    async closeUnpaidAttempt(input) {
      const { data, error } = await writer.rpc("fn_payment_close_unpaid", {
        _attempt_id: input.attemptId,
        _actor: input.actorUserId,
        // As for fn_payment_reconcile above: omitted for a browser session.
        _actor_client_id: input.actorClientId ?? undefined,
      });
      if (error) return { outcome: null, error: toError(error) };
      if (data === "closed" || data === "already_closed") return { outcome: data, error: null };
      return { outcome: null, error: { message: "fn_payment_close_unpaid answered an unknown outcome" } };
    },
    async loadAttemptAccount(attempt) {
      // Attempt was read with the caller's RLS client before privileged decrypt.
      const { data, error } = await writer.rpc("fn_payment_account_version", {
        _account_id: attempt.merchant_account_id, _version: attempt.merchant_account_version,
        _org_id: attempt.org_id,
      });
      if (error || !data) return null;
      const row = data as Record<string, unknown>;
      return { ...toPublic(row, "community_override", attempt.community_id), secret: String(row.secret) };
    },
    async commitVerification(input) {
      const { error } = await writer.rpc("fn_payment_commit_verification", {
        _attempt_id: input.attemptId, _amount: input.amount, _currency: input.currency,
        _status: input.providerStatus, _tracking: input.trackingId,
        _confirmation: input.confirmationCode, _method: input.paymentMethod, _payload: input.rawPayload,
      });
      return { error: error ? toError(error) : null };
    },

  };
}

async function readMerchantSecret(
  authorizedClient: SupabaseClient,
  accountId: string
): Promise<string | null> {
  // Authorize-then-decrypt (mirrors src/lib/openems/config.ts ordering, which
  // is load-bearing — do not reorder):
  //   1. Read the merchant-account row on the caller's own RLS-evaluated
  //      client. This is the ONLY authorization; cross-org callers exit here.
  //   2. Terminal on no row.
  //   3. Decrypt on the service-role client via the service_role-only
  //      `fn_get_payment_merchant_secret`, which contributes no authorization
  //      of its own. Reuses the existing envelope DEK (same as community
  //      payment secrets) — no new Vault secret.
  const { data: authorizedRow, error: authErr } = await authorizedClient
    .from("payment_merchant_accounts")
    .select("id")
    .eq("id", accountId)
    .maybeSingle<{ id: string }>();
  if (authErr || !authorizedRow) return null;

  const { createServiceClient } = await import("@/lib/supabase/service");
  const { data: secret, error: secretErr } = await createServiceClient().rpc(
    "fn_get_payment_merchant_secret",
    { _account_id: accountId }
  );
  if (secretErr) return null;
  return typeof secret === "string" && secret.length > 0 ? secret : null;
}

export type { MerchantAccountSecret };
