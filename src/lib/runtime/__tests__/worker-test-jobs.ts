/**
 * Test jobs for the unit tests of the worker machinery, which replace
 * WORKER_JOBS (../worker-jobs.ts) with these through vi.mock, so they cover
 * every kind of job whatever the real list holds; these never reach the
 * database or a route.
 */
import type { WorkerJob } from "../worker-jobs";

export const TEST_WORKER_JOBS: Readonly<Record<string, Readonly<WorkerJob>>> = Object.freeze({
  "example-duty": {
    plugin: "operations",
    scope: "installation",
    kind: "application",
    schedule: "*/2 * * * *",
    failureLimit: 3,
    whileOff: "skip",
    repeat: "safe",
    route: "/api/workers/example-duty",
    timeBound: "90s",
  },
  "example-remove": {
    plugin: "operations",
    scope: "installation",
    kind: "application",
    schedule: "*/5 * * * *",
    failureLimit: 3,
    whileOff: "run",
    repeat: "safe",
    route: "/api/workers/example-remove",
    timeBound: "60s",
  },
  "example-org": {
    plugin: "operations",
    scope: "org",
    kind: "application",
    schedule: "*/5 * * * *",
    failureLimit: 3,
    whileOff: "skip",
    repeat: "safe",
    route: "/api/workers/example-org",
    timeBound: "30s",
  },
  "example-database": {
    plugin: "operations",
    scope: "installation",
    kind: "database",
    schedule: "*/5 * * * *",
    failureLimit: 12,
    whileOff: "run",
    repeat: "safe",
    function: "fn_worker_example",
    statementTimeout: "60s",
  },
});
