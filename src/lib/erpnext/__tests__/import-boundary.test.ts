/**
 * Where the ERPNext plugin reaches the service role and the network (RFC
 * #494 § 14 amendments 9 and 10). Only infrastructure/connection-secret.ts
 * builds a service-role client, and only client.ts calls fetch, which it
 * does on an address that has passed the backend URL validator. A new file
 * that needs either is a decision, made here.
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

  it("calls the network only from client.ts", () => {
    const calling = files.filter(({ text }) => /\bfetch\s*\(|globalThis\.fetch|node:https?|XMLHttpRequest/.test(text));
    expect(calling.map(({ file }) => file)).toEqual([]);
    // client.ts calls fetch only through the implementation it holds.
    const client = files.find(({ file }) => file === "client.ts")!.text;
    expect(client).toMatch(/this\.fetchImpl\(checked\.url,/);
  });
});
