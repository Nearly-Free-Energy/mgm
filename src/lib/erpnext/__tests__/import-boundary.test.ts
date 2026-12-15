/**
 * Where the ERPNext plugin reaches the service role and the network (RFC
 * #494 § 14 amendments 9 and 10). Only infrastructure/connection-secret.ts
 * builds a service-role client, and only client.ts calls fetch, which it
 * does on an address that has passed the backend URL validator. A new file
 * that needs either is a decision, made here.
 *
 * It reads billing and community management through their contracts alone
 * (RFC #494 § 3.2): billing's issued invoices and community management's
 * customer accounts and organization microgrids, never their tables,
 * capabilities or readers' implementations, which their own plugins provide:
 * into the job's scope, and into a person's when compose.ts loads them with
 * `contractsOnly`, the one place that names their plugins. The job's
 * repository runs on the client the route hands it and builds none
 * (./infrastructure/sync-repository.ts). The pages read their labels through
 * the same contracts (surface/labels.ts), so no file names another plugin's
 * table.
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

  it("reads billing and community management only through their contracts", () => {
    const imports = files.flatMap(({ file, text }) =>
      [...text.matchAll(/from "(@\/lib\/(?:billing|community-management)\/[^"]+)"/g)].map((m) => `${file}: ${m[1]}`)
    );
    expect(imports.length).toBeGreaterThan(0);
    for (const entry of imports) {
      expect(entry).toMatch(
        /^[^:]+: @\/lib\/(?:billing\/issued-invoices|community-management\/customer-accounts|community-management\/organization-microgrids)$|^compose\.ts: @\/lib\/(?:billing|community-management)\/compose$/
      );
    }
  });

  it("loads billing's and community management's plugins only in compose.ts, and there for their contracts alone", () => {
    const naming = files.filter(({ text }) => /\b(?:BillingPlugin|CommunityManagementPlugin)\b/.test(text)).map(({ file }) => file);
    expect(naming).toEqual(["compose.ts"]);
    const compose = files.find(({ file }) => file === "compose.ts")!.text;
    const loads = [...compose.matchAll(/\.load\((BillingPlugin|CommunityManagementPlugin),\s*([^)]*)\)/g)].map((m) => `${m[1]} ${m[2].trim()}`);
    expect(loads.sort()).toEqual(["BillingPlugin { contractsOnly: true }", "CommunityManagementPlugin { contractsOnly: true }"]);
    // Nothing else of theirs is read from the scope: their capabilities and scopes stay unloaded and unasked.
    const gets = [...compose.matchAll(/ctx\.get\("([A-Za-z]+)"\)/g)].map((m) => m[1]);
    expect(gets.filter((name) => !name.startsWith("erpnext")).sort()).toEqual(["customerAccounts", "issuedInvoices", "organizationMicrogrids"]);
  });

  it("names no table of another plugin's: not tenants, billing_line_items, microgrids or communities", () => {
    const OWN = /^erpnext_/;
    const naming = files.flatMap(({ file, text }) =>
      [...text.matchAll(/\.from\("([a-z_]+)"\)/g)].filter((m) => !OWN.test(m[1])).map((m) => `${file}: ${m[1]}`)
    );
    expect(naming).toEqual([]);
    for (const { file, text } of files) {
      expect(text, file).not.toMatch(/\.from\(\s*["'`](?:tenants|billing_line_items|microgrids|communities)["'`]/);
    }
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
