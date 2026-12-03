// Compatibility shim for typedoc@0.28.20 under minimatch@11 (forced via pnpm overrides for CVE-2026-118764 / CVE-2026-140006).
// minimatch@11 made matchOne private (#matchOne); typedoc calls mini.matchOne(childPath, row, true) for partial directory recursion.
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";

const requireFromSdk = createRequire(new URL("../packages/ts-sdk/package.json", import.meta.url));
const requireFromTypedoc = createRequire(requireFromSdk.resolve("typedoc/package.json"));
const minimatchDir = dirname(requireFromTypedoc.resolve("minimatch/package.json"));
const { Minimatch } = await import(pathToFileURL(join(minimatchDir, "dist/esm/index.js")).href);

if (typeof Minimatch.prototype.matchOne !== "function") {
  Minimatch.prototype.matchOne = function matchOne(file, _pattern, partial) {
    return this.match(Array.isArray(file) ? file.join("/") : String(file), partial);
  };
}
