import { expect, test, type Locator } from "@playwright/test";
import { checkNarrowPage, checkTouchTargets, reportTiming, watchPage } from "./checks";
import { readSmokeFixtures } from "./fixtures";

// Signed in as the smoke's organization manager (auth.setup.ts), on a
// 360 px touch screen (playwright.config.ts).

test("Today, the home page, renders at 360 px", async ({ page }) => {
  const { microgridId, periodId } = readSmokeFixtures();
  // Opening the page only reads: the signals are collected and the tile
  // loaded with GETs, and nothing is pressed.
  const watch = await watchPage(page);
  await page.goto("/");
  // The host's catch-all serves "/" by the org.today view.
  await expect(page.locator('[data-gui-view="org.today"]')).toBeVisible();
  await expect(page.getByRole("heading", { name: "Today", level: 1 })).toBeVisible();
  // Billing's watcher: the smoke's October period has ended, with bills, and is not closed.
  await expect(page.locator(`a[href="/microgrids/${microgridId}/billing/${periodId}/close"]`)).toBeVisible();
  // The shell fetches the same signals after the first paint and shows their
  // count in the tray (the installed app's badge is not checked: a headless
  // browser has none).
  await expect(page.getByRole("button", { name: /^Needs you: [1-9]\d*$/ })).toBeVisible();
  // Billing's tile, loaded after the first paint.
  const tile = page.locator('[data-gui-tile="billing.current-periods"]');
  await expect(tile.getByRole("heading", { name: "Current billing periods" })).toBeVisible();
  await expect(tile.getByText("Smoke microgrid 1", { exact: true })).toBeVisible();
  await checkNarrowPage(page);
  await checkTouchTargets(page, "main");
  await reportTiming(page, "Today");
  watch.assertClean();
});

test("the tenants page renders at 360 px", async ({ page }) => {
  const { microgridId } = readSmokeFixtures();
  const watch = await watchPage(page);
  await page.goto(`/microgrids/${microgridId}/setup/tenants`);
  await expect(page.getByRole("heading", { name: "3 tenants" })).toBeVisible();
  const table = page.getByRole("table");
  await expect(table.getByText("Smoke tenant 1 with a long display name")).toBeVisible();
  await checkNarrowPage(page);
  await reportTiming(page, "Tenants");

  // The Add tenant dialog fits the screen. Nothing is submitted.
  await page.getByRole("button", { name: "+ Add tenant" }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toBeVisible();
  const box = await dialog.boundingBox();
  expect(box, "the dialog has a box").not.toBeNull();
  expect(box!.x).toBeGreaterThanOrEqual(0);
  expect(box!.y).toBeGreaterThanOrEqual(0);
  expect(box!.x + box!.width).toBeLessThanOrEqual(360);
  expect(box!.y + box!.height).toBeLessThanOrEqual(800);
  await checkTouchTargets(page, '[role="dialog"]');
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  watch.assertClean();
});

test("a tenant record's app access renders at 360 px", async ({ page }) => {
  const { microgridId, accessEmail } = readSmokeFixtures();
  expect(accessEmail, "the fixtures give the first tenant app access").toBeTruthy();
  const watch = await watchPage(page);
  await page.goto(`/microgrids/${microgridId}/setup/tenants`);
  // The fixtures store no tenant id: take the record's address from the
  // row's menu, and load it on its own so its timing is its own.
  await page.getByRole("button", { name: "Actions for Smoke tenant 1 with a long display name" }).click();
  const recordPath = await page.getByRole("menuitem", { name: "View detail" }).getAttribute("href");
  expect(recordPath, "the row's menu links to the tenant record").toMatch(/\/setup\/tenants\/[0-9a-f-]+$/);
  await page.goto(recordPath!);
  await expect(page.getByRole("heading", { name: "App access", exact: true })).toBeVisible();
  // The tenant app is on for the smoke's organization and one long address
  // has access (fixtures.ts): the list, not the empty state.
  await expect(page.getByText(accessEmail!, { exact: true })).toBeVisible();
  await checkNarrowPage(page);
  await reportTiming(page, "Tenant record");

  // Give access: the dialog fits the screen. Nothing is submitted.
  await page.getByRole("button", { name: "Give access" }).click();
  const give = page.getByRole("dialog");
  await expect(give).toBeVisible();
  await checkDialogFits(give);
  await checkTouchTargets(page, '[role="dialog"]');
  await page.keyboard.press("Escape");
  await expect(give).toBeHidden();

  // Remove: the destructive confirmation, with the long address, fits the
  // screen and does not scroll sideways. Nothing is confirmed.
  await page.getByRole("button", { name: `Remove access for ${accessEmail}` }).click();
  const confirm = page.getByRole("alertdialog");
  await expect(confirm).toBeVisible();
  await expect(confirm.getByText(accessEmail!, { exact: true })).toBeVisible();
  await checkDialogFits(confirm);
  await checkTouchTargets(page, '[role="alertdialog"]');
  await confirm.getByRole("button", { name: "Cancel" }).click();
  await expect(confirm).toBeHidden();
  await checkNarrowPage(page);
  watch.assertClean();
});

/** The dialog is inside the 360 x 800 screen and its own content does not scroll sideways. */
async function checkDialogFits(dialog: Locator) {
  const box = await dialog.boundingBox();
  expect(box, "the dialog has a box").not.toBeNull();
  expect(box!.x).toBeGreaterThanOrEqual(0);
  expect(box!.y).toBeGreaterThanOrEqual(0);
  expect(box!.x + box!.width).toBeLessThanOrEqual(360);
  expect(box!.y + box!.height).toBeLessThanOrEqual(800);
  expect(
    await dialog.evaluate((el) => el.scrollWidth - el.clientWidth),
    "the dialog scrolls sideways"
  ).toBeLessThanOrEqual(0);
}

test("a microgrid's billing periods render at 360 px", async ({ page }) => {
  const { microgridId, periodId } = readSmokeFixtures();
  // Opening New billing period prepares the action, a POST that writes
  // nothing (src/lib/gui/host/server/prepare.ts); if prepare starts writing,
  // take it out of here. Nothing is submitted and no period is deleted.
  const watch = await watchPage(page, { expectedWrites: [/^\/api\/gui\/prepare$/] });
  await page.goto(`/microgrids/${microgridId}/billing`);
  // The host's catch-all serves the path: the legacy list had no view marker.
  await expect(page.locator('[data-gui-view="billing.periods"]')).toBeVisible();
  await expect(page.getByRole("heading", { name: "Billing periods" })).toBeVisible();
  await expect(page.locator(`a[href="/microgrids/${microgridId}/billing/${periodId}"]`).first()).toBeVisible();
  await expect(page.getByText("Draft", { exact: true }).first()).toBeVisible();
  await checkNarrowPage(page);
  await reportTiming(page, "Billing periods");

  // Below 600 px the page's actions are in Gridtop's window bar, behind its
  // Actions sheet (src/gui/gridtop/shell/window-bar.tsx), and the view below
  // it draws none (#238); if the bar ever shows them itself, or the fixtures
  // stop holding a period (at zero rows the empty state owns the action),
  // look for the button on the page instead.
  await page.getByRole("button", { name: "Actions" }).click();
  const sheet = page.getByRole("dialog");
  await expect(sheet).toBeVisible();
  // The create form fits the screen. Escape leaves it unsent.
  await sheet.getByRole("button", { name: "New billing period" }).click();
  const dialog = page.locator('[role="dialog"], [role="alertdialog"]');
  await expect(dialog).toHaveCount(1);
  await expect(dialog).toBeVisible();
  const box = await dialog.boundingBox();
  expect(box, "the dialog has a box").not.toBeNull();
  expect(box!.x).toBeGreaterThanOrEqual(0);
  expect(box!.y).toBeGreaterThanOrEqual(0);
  expect(box!.x + box!.width).toBeLessThanOrEqual(360);
  expect(box!.y + box!.height).toBeLessThanOrEqual(800);
  await checkTouchTargets(page, '[role="dialog"], [role="alertdialog"]');
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  watch.assertClean();
});

test("a period's review renders at 360 px", async ({ page }) => {
  const { microgridId, periodId } = readSmokeFixtures();
  // Loading the review writes nothing, and nothing is pressed: a bill's
  // actions open in a native disclosure, which sends no request.
  const watch = await watchPage(page);
  await page.goto(`/microgrids/${microgridId}/billing/${periodId}`);
  // The host's catch-all serves the path: the legacy page had no view marker.
  const review = page.locator('[data-gui-view="billing.period-review"]');
  await expect(review).toBeVisible();
  // Below 600 px Gridtop draws the bills as cards and hides the copy table
  // (src/gui/gridtop/renderers/period-review/view.tsx); if it draws the
  // table there, look for its rows instead.
  const bills = review.getByRole("list", { name: "Bills", exact: true });
  for (const n of [1, 2]) {
    await expect(bills.getByRole("heading", { name: `Smoke tenant ${n} with a long display name` })).toBeVisible();
  }
  await expect(review.getByRole("region", { name: "Totals" })).toBeVisible();
  // The window bar leaves the period's controls to the view
  // (PLACE_PAGE_CONTROLS in src/gui/gridtop/renderers/index.ts), so they are
  // on the page; if the bar takes them, look in its Actions sheet instead.
  const controls = review.getByRole("list", { name: "Period actions" });
  await expect(controls.getByRole("button", { name: "Refresh readings from meters" })).toBeVisible();
  for (const name of ["View history", "Close period", "Payment links"]) {
    await expect(controls.getByRole("link", { name })).toBeVisible();
  }
  await checkNarrowPage(page);
  await checkTouchTargets(page, '[data-period-review] ul[aria-label="Period actions"]');
  await reportTiming(page, "Period review");

  // The first bill's actions open in the flow of its card, inside the screen.
  const tenant = "Smoke tenant 1 with a long display name";
  await bills.locator(`summary[aria-label="Actions for ${tenant}"]`).click();
  const actions = bills.getByRole("list", { name: `Actions for ${tenant}` });
  await expect(actions).toBeVisible();
  await expect(actions.getByRole("button").first()).toBeVisible();
  await checkNarrowPage(page);
  await checkTouchTargets(page, '[data-period-review] ul[aria-label="Bills"] details[open]');
  watch.assertClean();
});

test("a period's history renders at 360 px", async ({ page }) => {
  const { microgridId, periodId } = readSmokeFixtures();
  const watch = await watchPage(page);
  await page.goto(`/microgrids/${microgridId}/billing/${periodId}/history`);
  await expect(page.locator('[data-gui-view="billing.period-history"]')).toBeVisible();
  await expect(page.getByRole("heading", { name: "Audit history" })).toBeVisible();
  // The fixtures write no audit entry of their own, so this checks the
  // frame and its way back, not the entries.
  await checkNarrowPage(page);
  await reportTiming(page, "Period history");

  // Below 600 px Gridtop's window bar keeps a view's links in its Actions
  // sheet (src/gui/gridtop/shell/window-bar.tsx); if the bar ever shows them
  // itself, look for the link on the page instead. Opening it writes nothing.
  await page.getByRole("button", { name: "Actions" }).click();
  const sheet = page.getByRole("dialog");
  await expect(sheet).toBeVisible();
  await expect(sheet.locator(`a[href="/microgrids/${microgridId}/billing/${periodId}"]`)).toBeVisible();
  await checkTouchTargets(page, '[role="dialog"]');
  await page.keyboard.press("Escape");
  await expect(sheet).toBeHidden();
  watch.assertClean();
});

test("a period's close checklist and its confirmation render at 360 px", async ({ page }) => {
  const { microgridId, periodId } = readSmokeFixtures();
  // Opening Close prepares the action, a POST that writes nothing
  // (src/lib/gui/host/server/prepare.ts); if prepare starts writing, take it
  // out of here. Nothing is confirmed: a POST to the close route is flagged.
  const watch = await watchPage(page, { expectedWrites: [/^\/api\/gui\/prepare$/] });
  await page.goto(`/microgrids/${microgridId}/billing/${periodId}/close`);
  await expect(page.getByRole("heading", { name: "Close October 2026" })).toBeVisible();
  for (const step of ["Bills for every tenant", "Usage on every bill", "Totals to file", "Close the period"]) {
    await expect(page.getByText(step, { exact: true })).toBeVisible();
  }
  await checkNarrowPage(page);
  await reportTiming(page, "Close checklist");

  // The host's confirmation step: the totals, a box for each
  // acknowledgement and the name to type, inside the screen.
  // A confirm-level step is an alertdialog (the kit's Overlay,
  // src/lib/gui/kit/overlay.tsx); if the host frames it otherwise, follow it.
  await page.getByRole("button", { name: "Close period" }).click();
  const dialog = page.getByRole("alertdialog");
  await expect(dialog).toBeVisible();
  await expect(dialog.getByText("Type October 2026 to confirm")).toBeVisible();
  await expect(dialog.getByRole("checkbox")).toHaveCount(3);
  await expect(dialog.getByRole("textbox")).toBeVisible();
  // Drawn neutral: a close is neither a DELETE nor destructive (actionTone,
  // ADR-006 decision 10). Never clicked.
  const confirm = dialog.getByRole("button", { name: "Close period" });
  await expect(confirm).toHaveClass(/\bbg-primary\b/);
  await expect(confirm).not.toHaveClass(/\bbg-destructive\b/);
  const box = await dialog.boundingBox();
  expect(box, "the dialog has a box").not.toBeNull();
  expect(box!.x).toBeGreaterThanOrEqual(0);
  expect(box!.y).toBeGreaterThanOrEqual(0);
  expect(box!.x + box!.width).toBeLessThanOrEqual(360);
  expect(box!.y + box!.height).toBeLessThanOrEqual(800);
  await checkTouchTargets(page, '[role="alertdialog"]');
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  watch.assertClean();
});

test("a period's send queue renders at 360 px", async ({ page }) => {
  const { microgridId, periodId } = readSmokeFixtures();
  // Loading the queue writes nothing and calls no provider; no link is
  // opened or copied here (copying is covered by the renderer's unit test).
  const watch = await watchPage(page);
  await page.goto(`/microgrids/${microgridId}/billing/${periodId}/send`);
  await expect(page.getByRole("heading", { name: "October 2026 payment links" })).toBeVisible();
  await expect(page.getByText("Nothing is sent from this page. Copy each bill's link and share it with its tenant yourself.")).toBeVisible();
  for (const n of [1, 2]) await expect(page.getByText(`Smoke tenant ${n} with a long display name`, { exact: true })).toBeVisible();
  await expect(page.getByText("Payment links use a sandbox account: payments made through them are tests.")).toBeVisible();
  // The bill with usage has a link to copy; the zero bill has nothing to collect.
  await expect(page.getByRole("button", { name: "Copy payment link for Smoke tenant 1 with a long display name" })).toBeVisible();
  await expect(page.getByText("Nothing to collect.")).toBeVisible();
  await checkNarrowPage(page);
  await checkTouchTargets(page, "[data-send-queue]");
  await reportTiming(page, "Send queue");
  watch.assertClean();
});

test("a bill's payments render at 360 px", async ({ page }) => {
  const { microgridId, periodId, billId } = readSmokeFixtures();
  // Opening Record completed adjustment prepares the action, a POST that
  // writes nothing (src/lib/gui/host/server/prepare.ts); if prepare starts
  // writing, take it out of here. Nothing is submitted, and Refresh status is
  // never pressed: it asks the payment provider.
  const watch = await watchPage(page, { expectedWrites: [/^\/api\/gui\/prepare$/] });
  await page.goto(`/microgrids/${microgridId}/billing/${periodId}/payments?bill=${billId}`);
  await expect(page.getByRole("heading", { name: "Payments: Smoke tenant 1 with a long display name" })).toBeVisible();
  await expect(page.getByText("Needs reconciliation", { exact: true })).toBeVisible();
  for (const name of ["Refresh status", "Record completed adjustment", "Accept exact receipts"]) {
    await expect(page.getByRole("button", { name })).toBeVisible();
  }
  await checkNarrowPage(page);
  await reportTiming(page, "Bill payments");

  // The typed step fits the screen. Escape leaves it unsent.
  await page.getByRole("button", { name: "Record completed adjustment" }).click();
  const dialog = page.locator('[role="dialog"], [role="alertdialog"]');
  await expect(dialog).toBeVisible();
  const box = await dialog.boundingBox();
  expect(box, "the dialog has a box").not.toBeNull();
  expect(box!.x).toBeGreaterThanOrEqual(0);
  expect(box!.y).toBeGreaterThanOrEqual(0);
  expect(box!.x + box!.width).toBeLessThanOrEqual(360);
  expect(box!.y + box!.height).toBeLessThanOrEqual(800);
  await checkTouchTargets(page, '[role="dialog"], [role="alertdialog"]');
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  watch.assertClean();
});
