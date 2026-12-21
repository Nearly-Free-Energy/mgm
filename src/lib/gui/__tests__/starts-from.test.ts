/**
 * Where each contributed action may be started (StartsFrom in ../contract),
 * pinned action by action, so a change to one shows in review.
 *
 * "view": only from an ActionRef in a view's model, because its starting
 * values (a loader's prefill) or the steps that explain it are that view's.
 * "any": also from the action catalog by id. A targeted action is "any",
 * which the catalog says for it. The contribution check requires the field
 * on every `targeted: false` action (contribution-schema.ts), so a new
 * action fails registration until it says, and then fails here until it is
 * added below.
 *
 * The actions come from the snapshot of the runtime root, as in
 * gui-surface.test.ts, and each is read through describeAction, as the
 * catalog and the OpenAPI document read it.
 */
import { afterAll, describe, expect, it } from "vitest";
import type { Id, StartsFrom } from "../contract";
import { describeAction } from "../host/server/catalog";
import { getMgmRuntime, resetMgmRuntimeForTests } from "@/lib/runtime/root";

const STARTS_FROM: Readonly<Record<Id, StartsFrom>> = {
  "billing.bill-from-readings": "view",
  "billing.cancel-payment-link": "view",
  "billing.close-period": "view",
  "billing.create-period": "view",
  "billing.create-rate-schedule": "any",
  "billing.delete-period": "any",
  "billing.generate-from-meters": "any",
  "billing.grid-tariff-add": "view",
  "billing.grid-tariff-delete": "any",
  "billing.mark-failed": "view",
  "billing.mark-paid": "view",
  "billing.mark-refunded": "view",
  "billing.mark-unpaid": "view",
  "billing.record-usage": "view",
  "billing.regenerate-bill": "any",
  "billing.revise-rate-schedule": "any",
  "billing.save-invoice-settings": "view",
  "billing.savings-settings": "view",
  "billing.upload-invoice-logo": "any",
  "checks.add-photo": "any",
  "checks.import-checklist": "any",
  "checks.record-result": "any",
  "checks.start-run": "any",
  "checks.submit-run": "any",
  "community.create-community": "any",
  "community.create-microgrid": "any",
  "community.create-tenant": "any",
  "community.delete-community": "any",
  "community.delete-microgrid": "any",
  "community.delete-tenant": "any",
  "community.end-tenant-app": "any",
  "community.grant-tenant-access": "any",
  "community.revoke-tenant-access": "any",
  "community.update-community": "any",
  "community.update-microgrid": "any",
  "community.update-tenant": "any",
  "erpnext.save-connection": "any",
  "erpnext.test-connection": "any",
  "erpnext.save-mapping": "view",
  "erpnext.save-selection": "view",
  "erpnext.retry-posting": "any",
  "metering.check-connection": "any",
  "metering.delete-edge": "any",
  "metering.edit-device": "any",
  "metering.edit-edge": "any",
  "metering.record-opening-register": "any",
  "metering.register-edges": "any",
  "metering.save-connection": "view",
  "metering.save-devices": "any",
  "monitoring.set-rule": "view",
  "notifying.send-test": "any",
  "notifying.subscribe": "view",
  "notifying.unsubscribe": "view",
  "operations.assist-investigation": "any",
  "operations.cancel-investigation": "any",
  "operations.continue-investigation": "any",
  "operations.start-investigation": "view",
  "org.change-role": "any",
  "org.create-organization": "any",
  "org.delete-organization": "any",
  "org.end-user-app": "any",
  "org.invite-user": "any",
  // A duty is named by its job, which a person types or the workers view prefills (#462).
  "org.pause-worker": "any",
  "org.remove-email-sender": "any",
  "org.remove-user": "any",
  "org.resend-invite": "any",
  "org.resume-worker": "any",
  "org.save-email-sender": "any",
  "org.set-plugin": "any",
  "org.update-organization": "any",
  "org.update-profile": "any",
  "payments.accept-receipts": "any",
  "payments.clear-community-account": "any",
  "payments.record-adjustment": "any",
  "payments.refresh-attempt": "any",
  "payments.save-merchant-account": "any",
  "payments.set-community-account": "any",
};

describe("where each action starts", () => {
  afterAll(() => resetMgmRuntimeForTests());

  it("matches the pinned table, action by action", async () => {
    const actions = [...(await getMgmRuntime()).mgmSurface.snapshot().actions.values()];
    const served = Object.fromEntries(actions.map((a) => [a.def.id, describeAction(a).startsFrom]));
    expect(served).toEqual(STARTS_FROM);
  });

  it("is declared on every action that is not targeted, and served as any for a targeted one", async () => {
    for (const { def } of (await getMgmRuntime()).mgmSurface.snapshot().actions.values()) {
      if (def.targeted === false) expect(def.startsFrom, def.id).toMatch(/^(view|any)$/);
      else expect(def.startsFrom, def.id).toBeUndefined();
    }
  });
});
