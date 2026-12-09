import "server-only";

/**
 * notifying.send-test's step, an external action's (NTF 3, #470; RFC #454
 * § 4.8): who the test notice goes to and how. It goes to the caller's own
 * account address by email (fn_notifying_test_send, 20261209120000 header
 * item 6, answers the same address), at once and not through the outbox,
 * and counts as one of the person's test sends for today. The route checks
 * everything again and is the one that counts; this only shows the person
 * what will happen before they confirm.
 */
import type { Ceremony } from "@/lib/gui/contract";
import type { ActionRequest, Loaded } from "@/lib/gui/surface";
import { NOTIFYING_TEST_SENDS_PER_DAY } from "../test-notice";

type Refusal = Extract<Loaded<never>, { ok: false }>;

/** The route's 409 `notifying_test_no_address`, as a step's refusal. */
const NO_ADDRESS: Refusal = { ok: false, status: 409, message: "Your account has no email address to send a test notice to." };
const UNAVAILABLE: Refusal = { ok: false, status: 503, message: "The organization could not be read right now. Try again shortly." };
const NOT_FOUND: Refusal = { ok: false, status: 404, message: "This organization could not be found." };

export async function prepareSendTest(req: ActionRequest, input: { params: Record<string, string> }): Promise<Loaded<Ceremony>> {
  const to = req.user.email;
  if (!to) return NO_ADDRESS;
  const { data: organization, error } = await req.supabase
    .from("organizations")
    .select("id, name")
    .eq("id", input.params.id)
    .maybeSingle<{ id: string; name: string | null }>();
  if (error) return UNAVAILABLE;
  if (!organization) return NOT_FOUND;
  return {
    ok: true,
    model: {
      type: "ceremony",
      statement: `MGM sends a test notice to ${to} by email now, so you can see that notices reach you.`,
      facts: [
        { label: "Organization", value: req.fmt.text(organization.name?.trim() || "This organization") },
        { label: "To", value: req.fmt.text(to) },
        { label: "Channel", value: req.fmt.text("Email") },
      ],
      warnings: [`Each person may send ${NOTIFYING_TEST_SENDS_PER_DAY} test notices a day (UTC); this counts as one even if it cannot be delivered.`],
      acknowledgements: [],
    },
  };
}
