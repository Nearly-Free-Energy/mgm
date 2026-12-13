/**
 * The codes of the Postgres refusals of DELETE /api/communities/[id] and
 * DELETE /api/microgrids/[id], which `mapPgError`
 * (src/lib/entity-deletion/shared.ts) turns into a status and a text. They
 * are community management's own, as the codes of the capability's
 * operations are: a refused access is `community_forbidden` wherever this
 * plugin refuses it, and the rest take the entity's name, as the tenant's
 * `tenant_delete_failed` and `tenant_has_billing_history` do.
 *
 * If another entity's delete route gives its refusals codes from
 * `mapPgError`, give it its own here. If `mapPgError` gains a refusal, it
 * gains a `failure` and this switch refuses to compile until it is named.
 */
import type { PgDeleteFailure } from "@/lib/entity-deletion/shared";

export function deleteFailureCode(entity: "community" | "microgrid", failure: PgDeleteFailure): string {
  switch (failure) {
    case "forbidden":
      return "community_forbidden";
    case "billing_kept":
      return `${entity}_has_billing_history`;
    case "conflict":
      return `${entity}_delete_conflict`;
    case "failed":
      return `${entity}_delete_failed`;
  }
}
