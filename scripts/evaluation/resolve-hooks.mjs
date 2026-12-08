// Lets Node run the evaluation runner (./run.ts) with its own type stripping,
// as the mgm CLI runs: `node --import ./scripts/evaluation/resolve-hooks.mjs
// scripts/evaluation/run.ts` (`npm run evaluation`).
//
// The runner imports the evaluation library (src/lib/operations/evaluation/)
// by path, and the library writes its relative imports without an extension
// (`./score`), as the rest of src/ does for the bundler. Node's resolver
// needs the extension, so this adds `.ts`, or `/index.ts` for a directory,
// to a relative specifier with none, imported from a `.ts` file, when that
// file exists. It resolves nothing else: no `@/` alias, no package, no other
// extension. If the library comes to import `@/` modules, the runner cannot
// load it this way; its purity test (src/lib/operations/evaluation/__tests__/
// purity.test.ts) allows only `./`, `../site-day-result` and `zod`, which is
// what keeps this enough.
import { existsSync } from "node:fs";
import { registerHooks } from "node:module";
import { fileURLToPath } from "node:url";

registerHooks({
  resolve(specifier, context, nextResolve) {
    const relative = specifier.startsWith("./") || specifier.startsWith("../");
    if (relative && !/\.[cm]?[jt]s$/.test(specifier) && context.parentURL?.endsWith(".ts")) {
      const base = new URL(specifier, context.parentURL).href;
      for (const candidate of [`${base}.ts`, `${base}/index.ts`]) {
        if (existsSync(fileURLToPath(candidate))) return nextResolve(candidate, context);
      }
    }
    return nextResolve(specifier, context);
  },
});
