import { expect, test } from "@playwright/test";
import { APPROVALS_ROUTE, CODE_PATH, CONSENT_PATH } from "@/lib/auth/client-consent";
import { decodePastedCode } from "@/lib/auth/pasted-code";
import { LOCAL_SUPABASE_URL, testAnonKey } from "../src/lib/supabase/__tests__/rls.helpers";
import { checkNarrowPage, watchPage } from "./checks";
import { registerSmokeClient, removeSmokeClient, startLogin, type SmokeClient } from "./oauth-client";

// A client sign-in through MGM's consent and code pages (#271, ADR-008
// decisions 2 and 3) on a 360 px touch screen, run twice: signed in as the
// smoke's organization manager (the narrow project) and as its tenant, whose
// rows are all tenant rows (the tenant project; playwright.config.ts). The
// spec registers a client of its own with Supabase Auth, whose one return
// address is this server's code page, and lists it in mgm_clients, as
// docs/setup.md registers the CLI. It does what `mgm login` will: starts the
// authorize request with PKCE, opens the consent page Supabase Auth names,
// and exchanges the string the code page shows. Connect's record is the one
// write the pages make.

const LABEL = "Smoke CLI";
const APPROVALS = new RegExp(`^${APPROVALS_ROUTE}$`);

let client: SmokeClient = { clientId: "", redirectUri: "" };

test.beforeAll(async () => {
  const { project } = test.info();
  const redirectUri = `${new URL(String(project.use.baseURL)).origin}${CODE_PATH}`;
  client = await registerSmokeClient(`mgm-smoke-${project.name}`, redirectUri, LABEL);
});

test.afterAll(async () => {
  await removeSmokeClient(client.clientId);
});

test("a client sign-in through the consent and code pages at 360 px", async ({ page }) => {
  const watch = await watchPage(page, { expectedWrites: [APPROVALS] });

  // The question: the client, its kind, the warning, and two 44 px answers.
  const first = await startLogin(client);
  await page.goto(first.consent);
  await expect(page.getByRole("heading", { name: `Connect ${LABEL}?` })).toBeVisible();
  await expect(page.getByText("Command line", { exact: true })).toBeVisible();
  await expect(page.getByText("Did you run mgm login just now?")).toBeVisible();
  await checkNarrowPage(page, { landmarks: false });

  // Connect records the approval, and the browser lands on the code page,
  // which takes the code off the address bar.
  await page.getByRole("button", { name: "Connect", exact: true }).click();
  await page.waitForURL((url) => url.pathname === CODE_PATH);
  const shown = page.getByLabel("Sign-in code");
  await expect(shown).toBeVisible();
  await expect.poll(() => new URL(page.url()).search).toBe("");
  await expect(page.getByText("Paste it only into the terminal that asked for it")).toBeVisible();
  await checkNarrowPage(page, { landmarks: false });

  // The string the person pastes gets the CLI its token.
  const pasted = decodePastedCode((await shown.textContent()) ?? "");
  expect(pasted?.state).toBe(first.state);
  const token = await fetch(`${LOCAL_SUPABASE_URL}/auth/v1/oauth/token`, {
    method: "POST",
    headers: { apikey: testAnonKey()!, "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "authorization_code",
      code: pasted!.code,
      client_id: client.clientId,
      redirect_uri: client.redirectUri,
      code_verifier: first.verifier,
    }),
  });
  const body = (await token.json()) as { access_token?: string };
  expect(token.status, JSON.stringify(body)).toBe(200);
  const claims = JSON.parse(Buffer.from(body.access_token!.split(".")[1], "base64url").toString("utf8"));
  expect(claims).toMatchObject({ client_id: client.clientId, mgm_client_kind: "operator" });

  // A second sign-in of the same client, which Supabase Auth would approve
  // without asking, still gets the question; Don't connect asks nobody.
  const second = await startLogin(client);
  await page.goto(second.consent);
  await expect(page.getByRole("heading", { name: `Connect ${LABEL}?` })).toBeVisible();
  await expect(page.getByText("Did you run mgm login just now?")).toBeVisible();
  await checkNarrowPage(page, { landmarks: false });
  await page.getByRole("button", { name: "Don't connect" }).click();
  await expect(page.getByRole("heading", { name: "Not connected" })).toBeVisible();
  await checkNarrowPage(page, { landmarks: false });

  // A sign-in MGM cannot find shows a refusal and a way back, and no question.
  await page.goto(`${CONSENT_PATH}?authorization_id=${"A".repeat(32)}`);
  await expect(page.getByRole("main").getByRole("alert")).toContainText("could not find this sign-in");
  await expect(page.getByRole("link", { name: "Go to MGM" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Connect", exact: true })).toHaveCount(0);
  await checkNarrowPage(page, { landmarks: false });

  // The code page with nothing in its address, as after a reload.
  await page.goto(CODE_PATH);
  await expect(page.getByRole("main").getByRole("alert")).toContainText("incomplete");
  await expect(page.getByLabel("Sign-in code")).toHaveCount(0);
  await checkNarrowPage(page, { landmarks: false });

  watch.assertClean();
});
