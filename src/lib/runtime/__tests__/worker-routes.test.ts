/**
 * The worker routes (RFC #398 § 5, ADR-010 decision 7), pinned. Each listed
 * route is a public path in middleware, so the scheduler's secret is its
 * only gate; a route is listed with everything its job's work must add with
 * it (./worker-routes.ts). The list holds monitoring-evaluate (MON 5, #472)
 * and the per-route checks below run on it; notifying-deliver (RFC #454
 * NTF 2) is listed with its own job and gets the same checks. If the list
 * is ever emptied again, those checks hold vacuously, so revisit this
 * comment then. The checks of the matching itself use a list of their own.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import * as path from "node:path";
import { describe, expect, it } from "vitest";
import { getRouteOwner } from "@/lib/plugins/bundled";
import { isReleasedRoute } from "@/lib/mgm/released-routes";
import { OWN_PAGES_EXEMPT_WRITES } from "@/lib/security/cross-site";
import { UNDESCRIBED_WRITES, UNGATED_WRITES, exemptionKey, exportedNames } from "./route-rules";
import { WORKER_JOBS } from "../worker-jobs";
import { MAX_APPLICATION_TIME_BOUND_SECONDS, timeBoundSeconds } from "../worker-lease";
import { WORKER_ROUTES, isWorkerRoute, type WorkerRoute } from "../worker-routes";

const REPO = path.resolve(__dirname, "../../../..");
const WORKERS_DIR = "src/app/api/workers";

function routeFiles(dir: string): string[] {
  if (!existsSync(path.join(REPO, dir))) return [];
  return readdirSync(path.join(REPO, dir), { withFileTypes: true }).flatMap((entry) => {
    const rel = `${dir}/${entry.name}`;
    if (entry.isDirectory()) return entry.name === "__tests__" ? [] : routeFiles(rel);
    return entry.name === "route.ts" ? [rel] : [];
  });
}

const fileOf = (route: WorkerRoute) => `src/app${route.path}/route.ts`;

/** Every method a Next.js route file may export a handler for. */
const HTTP_METHODS = new Set(["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"]);
const exportedMethods = (text: string) => [...exportedNames(text)].filter((name) => HTTP_METHODS.has(name)).sort();

describe("WORKER_ROUTES", () => {
  it("is frozen, entry by entry", () => {
    expect(Object.isFrozen(WORKER_ROUTES)).toBe(true);
    for (const route of WORKER_ROUTES) expect(Object.isFrozen(route), route.path).toBe(true);
  });

  it("lists each application job's route once, at /api/workers/<job>, with POST, and nothing else", () => {
    const listed = WORKER_ROUTES.map((r) => r.job);
    expect(new Set(listed).size, "a job listed twice").toBe(listed.length);
    for (const route of WORKER_ROUTES) {
      expect(route.method, route.path).toBe("POST");
      expect(route.path, route.job).toBe(`/api/workers/${route.job}`);
      const job = Object.hasOwn(WORKER_JOBS, route.job) ? WORKER_JOBS[route.job] : undefined;
      expect(job?.kind, `${route.job} is an application job in WORKER_JOBS`).toBe("application");
      if (job?.kind === "application") expect(job.route, route.job).toBe(route.path);
    }
    const applicationJobs = Object.entries(WORKER_JOBS)
      .filter(([, job]) => job.kind === "application")
      .map(([name]) => name)
      .sort();
    expect([...listed].sort()).toEqual(applicationJobs);
  });

  it("names every route file under src/app/api/workers, and each exports POST alone", () => {
    expect(routeFiles(WORKERS_DIR).sort()).toEqual(WORKER_ROUTES.map(fileOf).sort());
    for (const route of WORKER_ROUTES) {
      const text = readFileSync(path.join(REPO, fileOf(route)), "utf8");
      expect(exportedMethods(text), route.path).toEqual(["POST"]);
    }
  });

  it("reads every exported method, in any export form, when it checks for POST alone", () => {
    expect(exportedMethods("export async function POST() {}")).toEqual(["POST"]);
    for (const text of [
      "export async function POST() {}\nexport function GET() {}",
      "export async function POST() {}\nexport const GET = POST;",
      "export async function POST() {}\nexport { POST as HEAD };",
      'export async function POST() {}\nexport { handler as OPTIONS } from "./shared";',
    ]) {
      expect(exportedMethods(text), text).not.toEqual(["POST"]);
    }
  });

  it("gives every application job a time bound fn_worker_lease accepts, 1 to its cap of seconds", () => {
    for (const [name, job] of Object.entries(WORKER_JOBS)) {
      if (job.kind !== "application") continue;
      const seconds = timeBoundSeconds(job);
      expect(seconds >= 1 && seconds <= MAX_APPLICATION_TIME_BOUND_SECONDS, `${name}: ${job.timeBound}`).toBe(true);
    }
  });

  it("each route checks the scheduler's secret, leases its run and settles it", () => {
    for (const route of WORKER_ROUTES) {
      const text = readFileSync(path.join(REPO, fileOf(route)), "utf8");
      expect(text, `${route.path} calls schedulerRefusal`).toMatch(/\bschedulerRefusal\(/);
      expect(text, `${route.path} leases a run`).toMatch(/\bleaseWorkerRun\(/);
      expect(text, `${route.path} settles its run`).toMatch(/\bsettleWorkerRun\(/);
    }
  });

  it("each route is released, owned by its job's plugin, and has its entry in every route list", () => {
    for (const route of WORKER_ROUTES) {
      const key = exemptionKey("POST", route.path);
      expect(isReleasedRoute(route.path), `${route.path} is released`).toBe(true);
      expect(getRouteOwner(route.path)?.name, route.path).toBe(WORKER_JOBS[route.job]?.plugin);
      expect(UNDESCRIBED_WRITES[key], `${key} in UNDESCRIBED_WRITES`).toMatchObject({ kind: "permanent" });
      expect(Object.hasOwn(UNGATED_WRITES, key), `${key} in UNGATED_WRITES`).toBe(true);
      expect(OWN_PAGES_EXEMPT_WRITES[key] ?? "", `${key} in OWN_PAGES_EXEMPT_WRITES`).toMatch(/Wrong once /);
    }
  });
});

describe("isWorkerRoute", () => {
  const routes: readonly WorkerRoute[] = [Object.freeze({ method: "POST", path: "/api/workers/example-job", job: "example-job" })];

  it("matches only an exact listed path, whatever the method", () => {
    expect(isWorkerRoute("/api/workers/example-job", routes)).toBe(true);
    for (const pathname of [
      "/api/workers/example-job/",
      "/api/workers/example-job/x",
      "/api/workers/Example-job",
      "/api/workers",
      "/api/workers/other-job",
      "/api/payments/reconcile-worker",
    ]) {
      expect(isWorkerRoute(pathname, routes), pathname).toBe(false);
    }
  });

  it("reads WORKER_ROUTES by default", () => {
    for (const route of WORKER_ROUTES) expect(isWorkerRoute(route.path)).toBe(true);
    expect(isWorkerRoute("/api/workers/example-job")).toBe(WORKER_ROUTES.some((r) => r.path === "/api/workers/example-job"));
  });
});
