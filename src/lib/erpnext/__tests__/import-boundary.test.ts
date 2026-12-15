/**
 * Where the ERPNext plugin reaches the service role and the network (RFC
 * #494 § 14 amendments 9 and 10). Only infrastructure/connection-secret.ts
 * builds a service-role client, and only client.ts calls fetch, which it
 * does on an address that has passed the backend URL validator. A new file
 * that needs either is a decision, made here.
 *
 * It reads billing and community management through their two contracts
 * alone (RFC #494 § 3.2): billing's issued invoices and community
 * management's customer accounts, never their tables, capabilities or
 * readers' implementations, which their own plugins provide into the job's
 * scope. The job's repository runs on the client the route hands it and
 * builds none (./infrastructure/sync-repository.ts).
 *
 * The pages' labels are the one exception, decided with the pages (ADR-012
 * D22): surface/reads.ts reads a tenant's display name and microgrid, a
 * bill's invoice number, issue date and tenant, and the organization's
 * microgrids by name, with the person's own client, and no other file names
 * another plugin's table.
 */
import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";

const ROOT = join(process.cwd(), "src", "lib", "erpnext");

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return name === "__tests__" ? [] : sources(path);
    return name.endsWith(".ts") ? [path] : [];
  });
}

const files = sources(ROOT).map((path) => ({ file: relative(ROOT, path), text: readFileSync(path, "utf8") }));

describe("the ERPNext plugin's boundaries", () => {
  it("reaches the service role only from infrastructure/connection-secret.ts", () => {
    const reaching = files.filter(({ text }) => /@\/lib\/supabase\/service|createServiceClient|SUPABASE_SERVICE_ROLE_KEY/.test(text));
    expect(reaching.map(({ file }) => file)).toEqual(["infrastructure/connection-secret.ts"]);
  });

  it("reads billing and community management only through their two contracts", () => {
    const imports = files.flatMap(({ file, text }) =>
      [...text.matchAll(/from "(@\/lib\/(?:billing|community-management)\/[^"]+)"/g)].map((m) => `${file}: ${m[1]}`)
    );
    expect(imports.length).toBeGreaterThan(0);
    for (const entry of imports) {
      expect(entry).toMatch(/: @\/lib\/(?:billing\/issued-invoices|community-management\/customer-accounts)$/);
    }
  });

  it("names another plugin's table only in surface/reads.ts, and there only the label columns", () => {
    const OWN = /^erpnext_/;
    const naming = files.flatMap(({ file, text }) =>
      [...text.matchAll(/\.from\("([a-z_]+)"\)/g)].filter((m) => !OWN.test(m[1])).map((m) => `${file}: ${m[1]}`)
    );
    expect(naming.sort()).toEqual([
      "surface/reads.ts: billing_line_items",
      "surface/reads.ts: microgrids",
      "surface/reads.ts: microgrids",
      "surface/reads.ts: tenants",
    ]);
    const reads = files.find(({ file }) => file === "surface/reads.ts")!.text;
    const selected = [...reads.matchAll(/\.select\("([^"]+)"/g)].map((m) => m[1]);
    expect(selected).toEqual([
      "id, display_name, microgrid_id, microgrids!inner(communities!inner(org_id))",
      "id, invoice_number, issue_date, tenant_id, billing_periods!inner(microgrids!inner(communities!inner(org_id)))",
      "id, communities!inner(org_id)",
      "id, name, communities!inner(org_id)",
    ]);
  });

  it("the job's repository builds no client of its own", () => {
    const repository = files.find(({ file }) => file === "infrastructure/sync-repository.ts");
    expect(repository, "infrastructure/sync-repository.ts").toBeDefined();
    if (!repository) return;
    expect(repository.text).not.toMatch(/createClient|createServiceClient|createBrowserClient/);
  });

  it("calls the network only from client.ts", () => {
    const calling = files.filter(({ text }) => /\bfetch\s*\(|globalThis\.fetch|node:https?|XMLHttpRequest/.test(text));
    expect(calling.map(({ file }) => file)).toEqual([]);
    // client.ts calls fetch only through the implementation it holds.
    const client = files.find(({ file }) => file === "client.ts")!.text;
    expect(client).toMatch(/this\.fetchImpl\(checked\.url,/);
  });
});
