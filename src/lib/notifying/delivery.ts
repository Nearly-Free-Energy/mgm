/**
 * Notifying's delivery capability (NTF 2, #469; RFC #454 § 4.7, § 5.2): what
 * the notifying-deliver job does with one organization's outbox, in a worker
 * scope (src/lib/runtime/worker.ts) for that job and organization.
 *
 * Notifying's plugin provides it as `notifyingDelivery` into a worker scope
 * of the notifying-deliver job only (./compose.ts, requireOrganizationAudience
 * with that job's name), and provides nothing that rests on a person there:
 * a worker scope carries no userId and no roles. Every call goes through the
 * job's worker functions (migration 20261209130000), each granted to
 * service_role alone and checking the run's live lease, so the capability
 * passes the scope's worker and run and the scope's organization, never an
 * id from a request.
 *
 * Pure apart from the repository: no clock, no server-only import.
 */
import type { WorkerIdentity } from "@/lib/runtime/services";
import type { NoticeSeverity } from "./topics";

/** How fn_notifying_settle ends a claimed delivery (20261209130000 header item 5). */
export type SettleOutcome = "sent" | "retry" | "failed" | "dropped";

/** A delivery's status after a settle. */
export type DeliveryStatus = "sent" | "pending" | "failed" | "dropped";

/** One delivery the claim took and leased, with what the route renders and where it sends it. */
export type ClaimedDelivery = {
  deliveryId: string;
  channel: string;
  /** Attempts counted so far, this one included (1 to 8). */
  attemptCount: number;
  noticeId: string;
  topic: string;
  event: string;
  severity: NoticeSeverity;
  sourceId: string;
  facts: unknown;
  labels: unknown;
  noticeCreatedAt: string;
  /** The recipient's address on the channel, read only for this delivery. */
  address: string;
  /** The organization's name, for the footer; null when it has none. */
  organizationName: string | null;
};

/** One delivery the claim settled itself: gone subscription, refused recipient, no address, attempts used up. */
export type SettledByClaim = {
  deliveryId: string;
  disposition: "dropped" | "failed";
  code: string;
};

export type ClaimAnswer = { claimed: ClaimedDelivery[]; settled: SettledByClaim[] };

/**
 * An organization with deliveries due or failing (fn_notifying_due), oldest
 * due first. One with only failing deliveries has `due` 0 and no
 * `oldestDueAt`: its deliveries wait in their backoff.
 */
export type DueOrganization = {
  organizationId: string;
  /** Deliveries claimable now. */
  due: number;
  oldestDueAt: string | null;
  /** A delivery has been due for more than ten minutes. */
  overdue: boolean;
  /** A pending delivery's last attempt failed, more than ten minutes after its creation, and nothing was sent in the last ten. */
  failing: boolean;
};

export type PruneAnswer = { noticesDeleted: number; deliveriesDropped: number };

/** A refusal or failure of a worker function, by the DETAIL it raised (worker_lease_not_live, …), or null. */
export class NotifyingDeliveryError extends Error {
  constructor(
    message: string,
    readonly code: string | null
  ) {
    super(message);
    this.name = "NotifyingDeliveryError";
  }
}

/**
 * The job's worker functions, called with the route's service client. Each
 * throws NotifyingDeliveryError when the database refuses.
 */
export interface NotifyingDeliveryRepository {
  due(worker: WorkerIdentity): Promise<DueOrganization[]>;
  prune(worker: WorkerIdentity): Promise<PruneAnswer>;
  claim(worker: WorkerIdentity, organizationId: string, limit: number): Promise<ClaimAnswer>;
  settle(worker: WorkerIdentity, deliveryId: string, outcome: SettleOutcome, code: string | null): Promise<DeliveryStatus>;
}

/** The most deliveries fn_notifying_claim takes in one call (its _limit, 1 to 50). */
export const MAX_CLAIM = 50;

export interface NotifyingDeliveryContract {
  /** The organization the scope is for. */
  readonly organizationId: string;
  /** Claims at most `limit` (1 to MAX_CLAIM) of the organization's due deliveries. */
  claim(limit: number): Promise<ClaimAnswer>;
  settle(deliveryId: string, outcome: SettleOutcome, code?: string | null): Promise<DeliveryStatus>;
}

export class NotifyingDelivery implements NotifyingDeliveryContract {
  constructor(
    private readonly repo: NotifyingDeliveryRepository,
    private readonly scope: { organizationId: string; worker: WorkerIdentity },
    private readonly isActive: () => boolean
  ) {}

  get organizationId(): string {
    return this.scope.organizationId;
  }

  private requireActive(): void {
    if (!this.isActive()) throw new NotifyingDeliveryError("This run's Notifying delivery scope has ended.", "notifying_scope_disposed");
  }

  async claim(limit: number): Promise<ClaimAnswer> {
    this.requireActive();
    if (!Number.isInteger(limit) || limit < 1 || limit > MAX_CLAIM) {
      throw new NotifyingDeliveryError(`A claim takes 1 to ${MAX_CLAIM} deliveries`, "notifying_claim_arguments");
    }
    return this.repo.claim(this.scope.worker, this.scope.organizationId, limit);
  }

  async settle(deliveryId: string, outcome: SettleOutcome, code: string | null = null): Promise<DeliveryStatus> {
    this.requireActive();
    return this.repo.settle(this.scope.worker, deliveryId, outcome, code);
  }
}
