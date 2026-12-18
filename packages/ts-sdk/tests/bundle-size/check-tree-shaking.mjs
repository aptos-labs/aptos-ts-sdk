#!/usr/bin/env node

/**
 * Tree-shaking verification tests for the built dist/ output.
 *
 * With plain tsc (no bundler), tree-shaking happens at the consumer's bundler.
 * These tests verify that:
 * 1. All sub-path entry points exist
 * 2. Poseidon code is isolated to its own module (not re-exported from main barrel)
 * 3. Non-keyless entry points do not STATICALLY reach `poseidon-lite` through
 *    their transitive import graph. Dynamic `import()` calls are ignored (they
 *    are the intended lazy-load escape hatch).
 *
 * Run after `pnpm build`:
 *   node tests/bundle-size/check-tree-shaking.mjs
 */

import { readFileSync, existsSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { build as viteBuild } from "vite";

const distDir = join(import.meta.dirname, "../../dist");
let allPassed = true;

function check(name, condition, detail) {
  const status = condition ? "PASS" : "FAIL";
  console.log(`${status}: ${name}${detail ? ` — ${detail}` : ""}`);
  if (!condition) allPassed = false;
}

function fileExists(relPath) {
  return existsSync(join(distDir, relPath));
}

function fileContains(relPath, needle) {
  if (!fileExists(relPath)) return false;
  return readFileSync(join(distDir, relPath), "utf-8").includes(needle);
}

// --- Transitive import graph walker ---

// Matches static `import ... from "..."` and `export ... from "..."` (single or
// double quoted). Captures the specifier. Deliberately does NOT match
// `import(...)` (dynamic imports, which we want to treat as lazy leaves).
//
// We use a single combined regex and iterate matches. tsc ESM output is regular
// enough that regex-based parsing is sufficient here (no template literals in
// specifiers, no comments inside import statements).
const STATIC_IMPORT_RE = /(?:^|[\s;])(?:import|export)\s+(?:[^'"();]*?\s+from\s+)?["']([^"']+)["']/gm;

function parseStaticSpecifiers(source) {
  const specifiers = [];
  for (const m of source.matchAll(STATIC_IMPORT_RE)) {
    specifiers.push(m[1]);
  }
  return specifiers;
}

/**
 * Resolve a specifier from a source file to an absolute path inside dist/, or
 * return null if it's a bare specifier (external package).
 */
function resolveSpecifier(fromFile, specifier) {
  if (!specifier.startsWith(".") && !specifier.startsWith("/")) {
    // Bare module specifier (e.g. "poseidon-lite", "@noble/hashes/sha3.js").
    return null;
  }
  let resolved = resolve(dirname(fromFile), specifier);
  // tsc emits `.js` extensions, but be defensive: if it's a directory,
  // check for index.js; if no extension, try appending .js.
  if (existsSync(resolved) && statSync(resolved).isDirectory()) {
    resolved = join(resolved, "index.js");
  } else if (!existsSync(resolved) && existsSync(`${resolved}.js`)) {
    resolved = `${resolved}.js`;
  }
  return resolved;
}

/**
 * Walk the static transitive import graph starting from `entryRelPath`
 * (relative to dist/). Returns the set of bare specifiers (external packages)
 * reached statically.
 */
function collectStaticExternals(entryRelPath) {
  const entry = join(distDir, entryRelPath);
  const visited = new Set();
  const externals = new Set();
  const stack = [entry];

  while (stack.length > 0) {
    const file = stack.pop();
    if (visited.has(file)) continue;
    visited.add(file);
    if (!existsSync(file)) continue;

    const source = readFileSync(file, "utf-8");
    for (const spec of parseStaticSpecifiers(source)) {
      const resolved = resolveSpecifier(file, spec);
      if (resolved === null) {
        externals.add(spec);
      } else if (!visited.has(resolved)) {
        stack.push(resolved);
      }
    }
  }

  return externals;
}

/**
 * Walk the static transitive import graph from `entryRelPath` and report whether
 * `targetRelPath` (also relative to dist/) is reached. Used to assert that a
 * required side-effect module (e.g. keyless variant registration) stays wired into
 * an entry point's static graph.
 */
function staticGraphReaches(entryRelPath, targetRelPath) {
  const target = join(distDir, targetRelPath);
  const visited = new Set();
  const stack = [join(distDir, entryRelPath)];

  while (stack.length > 0) {
    const file = stack.pop();
    if (visited.has(file)) continue;
    visited.add(file);
    if (file === target) return true;
    if (!existsSync(file)) continue;

    const source = readFileSync(file, "utf-8");
    for (const spec of parseStaticSpecifiers(source)) {
      const resolved = resolveSpecifier(file, spec);
      if (resolved !== null && !visited.has(resolved)) {
        stack.push(resolved);
      }
    }
  }

  return false;
}

// 1. Verify all export entry points exist
const entryPoints = [
  [".", "index.js"],
  ["./account", "functions/account.js"],
  ["./abstraction", "functions/abstraction.js"],
  ["./ans", "functions/ans.js"],
  ["./coin", "functions/coin.js"],
  ["./digitalAsset", "functions/digitalAsset.js"],
  ["./faucet", "functions/faucet.js"],
  ["./fungibleAsset", "functions/fungibleAsset.js"],
  ["./general", "functions/general.js"],
  ["./keyless", "functions/keyless.js"],
  ["./ml-dsa-44", "ml-dsa-44.js"],
  ["./slh-dsa-sha2-128s", "slh-dsa-sha2-128s.js"],
  ["./object", "functions/object.js"],
  ["./staking", "functions/staking.js"],
  ["./table", "functions/table.js"],
  ["./transaction", "functions/transaction.js"],
  ["./view", "functions/view.js"],
  ["./crypto", "core/crypto/index.js"],
  ["./bcs", "bcs/index.js"],
  ["./cli", "cli/index.js"],
];

console.log("--- Entry point existence ---");
for (const [exportPath, filePath] of entryPoints) {
  check(`${exportPath} → ${filePath}`, fileExists(filePath));
  // Also check .d.ts exists
  const dtsPath = filePath.replace(".js", ".d.ts");
  check(`${exportPath} → ${dtsPath}`, fileExists(dtsPath));
}

// 2. Poseidon isolation: poseidon code lives ONLY in its own module
console.log("\n--- Poseidon isolation ---");
check("poseidon.js exists", fileExists("core/crypto/poseidon.js"));

// Main barrel should NOT contain poseidon function definitions
check(
  "index.js does not inline poseidon",
  !fileContains("index.js", "poseidonHash") && !fileContains("index.js", "numInputsToPoseidonFunc"),
);

// 3. Transitive import graph: non-keyless sub-path entry points must not reach
//    `poseidon-lite` through their static import graph. Dynamic `import()`
//    call sites are allowed (they are the escape hatch used by
//    `src/internal/account.ts` and `src/internal/transactionSubmission.ts`).
//
//    NOTE: the main `index.js` barrel is intentionally not checked here — it
//    exposes the full `Aptos` class (with its `.keyless` namespace) and is
//    documented as not tree-shakeable. Consumers that care about bundle size
//    should import from sub-paths like `@aptos-labs/ts-sdk/account`.
console.log("\n--- Transitive poseidon-lite isolation ---");
const nonKeylessEntries = [
  "functions/account.js",
  "functions/coin.js",
  "functions/transaction.js",
  "functions/faucet.js",
  "functions/general.js",
  "functions/staking.js",
];
for (const entry of nonKeylessEntries) {
  const externals = collectStaticExternals(entry);
  const pullsPoseidon = [...externals].some((s) => s === "poseidon-lite" || s.startsWith("poseidon-lite/"));
  check(
    `${entry} does not statically import poseidon-lite`,
    !pullsPoseidon,
    pullsPoseidon
      ? `reachable externals include: ${[...externals].filter((s) => s.includes("poseidon")).join(", ")}`
      : undefined,
  );
}

// Keyless entry SHOULD statically pull poseidon-lite — sanity check that the
// walker actually works and would catch a regression elsewhere.
const keylessExternals = collectStaticExternals("functions/keyless.js");
check(
  "functions/keyless.js DOES statically import poseidon-lite (walker sanity check)",
  [...keylessExternals].some((s) => s === "poseidon-lite" || s.startsWith("poseidon-lite/")),
);

// SLH-DSA should be isolated to its opt-in entry point. The main account entry
// must not reach the optional dependency, while the SLH entry must load it with
// a standard ESM import that works in every supported ESM runtime.
console.log("\n--- SLH-DSA isolation ---");
for (const entry of ["index.js", "functions/account.js", "core/crypto/index.js"]) {
  const externals = collectStaticExternals(entry);
  check(
    `${entry} does not statically import @noble/post-quantum`,
    ![...externals].some((s) => s === "@noble/post-quantum" || s.startsWith("@noble/post-quantum/")),
  );
  check(
    `${entry} does not statically import @scure/bip39/wordlists/*`,
    ![...externals].some((s) => s.startsWith("@scure/bip39/wordlists/")),
  );
}

const slhExternals = collectStaticExternals("slh-dsa-sha2-128s.js");
check(
  "slh-dsa-sha2-128s.js DOES statically import @noble/post-quantum",
  [...slhExternals].some((s) => s === "@noble/post-quantum" || s.startsWith("@noble/post-quantum/")),
);

const mlDsaExternals = collectStaticExternals("ml-dsa-44.js");
check(
  "ml-dsa-44.js DOES statically import @noble/post-quantum",
  [...mlDsaExternals].some((s) => s === "@noble/post-quantum" || s.startsWith("@noble/post-quantum/")),
);

// Non-cli entries must never statically import node:* built-ins (native crypto uses
// runtime process.getBuiltinModule("node:crypto") so browser bundlers stay clean).
console.log("\n--- Browser runtime safety (no static node:* imports) ---");
for (const entry of [
  "index.js",
  "core/crypto/index.js",
  "functions/account.js",
  "slh-dsa-sha2-128s.js",
  "ml-dsa-44.js",
]) {
  const externals = collectStaticExternals(entry);
  const nodeBuiltins = [...externals].filter((s) => s.startsWith("node:"));
  check(
    `${entry} does not statically import node:* built-ins`,
    nodeBuiltins.length === 0,
    nodeBuiltins.length > 0 ? `reached: ${nodeBuiltins.join(", ")}` : undefined,
  );
}

// Hash-only consumers must not pull in elliptic curves or ciphers via the shared provider.
console.log("\n--- Hash-only tree-shaking isolation ---");
const nativeHashExternals = collectStaticExternals("core/crypto/nativeHash.js");
check(
  "core/crypto/nativeHash.js does not statically import @noble/curves",
  ![...nativeHashExternals].some((s) => s === "@noble/curves" || s.startsWith("@noble/curves/")),
  `reached: ${[...nativeHashExternals].join(", ")}`,
);
check(
  "core/crypto/nativeHash.js does not statically import @noble/ciphers",
  ![...nativeHashExternals].some((s) => s === "@noble/ciphers" || s.startsWith("@noble/ciphers/")),
  `reached: ${[...nativeHashExternals].join(", ")}`,
);
check(
  "core/crypto/nativeHash.js does not statically import node:* built-ins",
  ![...nativeHashExternals].some((s) => s.startsWith("node:")),
  `reached: ${[...nativeHashExternals].join(", ")}`,
);

const slhEntryUrl = pathToFileURL(join(distDir, "slh-dsa-sha2-128s.js")).href;
const mainEntryUrl = pathToFileURL(join(distDir, "index.js")).href;
try {
  const slhEntry = await import(slhEntryUrl);
  const privateKey = slhEntry.SlhDsaSha2128sPrivateKey.generate();
  check("SLH-DSA key generation works from the built ESM entry", privateKey.toUint8Array().length === 48);
} catch (error) {
  check(
    "SLH-DSA key generation works from the built ESM entry",
    false,
    error instanceof Error ? error.message : String(error),
  );
}

try {
  await import(slhEntryUrl);
  const { Account, SigningSchemeInput } = await import(mainEntryUrl);
  const account = Account.generate({ scheme: SigningSchemeInput.SlhDsaSha2128s });
  check(
    "SLH-DSA account generation works after importing the opt-in entry",
    account.privateKey.toUint8Array().length === 48,
  );
  const derived = Account.fromDerivationPath({
    scheme: SigningSchemeInput.SlhDsaSha2128s,
    path: "m/44'/637'/0'/0'/0'",
    mnemonic: "shoot island position soft burden budget tooth cruel issue economy destroy above",
  });
  check(
    "SLH-DSA account derivation works after importing the opt-in entry",
    derived.accountAddress.toStringLong() === "0x4d089392ed14c4f0636ea625c114ea40318fc0df6e7a52a489d783b7acd6a589",
  );
} catch (error) {
  check(
    "SLH-DSA account generation and derivation work after importing the opt-in entry",
    false,
    error instanceof Error ? error.message : String(error),
  );
}

const mlDsaEntryUrl = pathToFileURL(join(distDir, "ml-dsa-44.js")).href;
try {
  const mlDsaEntry = await import(mlDsaEntryUrl);
  const privateKey = mlDsaEntry.MlDsa44PrivateKey.generate();
  check("ML-DSA-44 key generation works from the built ESM entry", privateKey.toUint8Array().length === 32);
} catch (error) {
  check(
    "ML-DSA-44 key generation works from the built ESM entry",
    false,
    error instanceof Error ? error.message : String(error),
  );
}

try {
  await import(mlDsaEntryUrl);
  const { Account, SigningSchemeInput } = await import(mainEntryUrl);
  const account = Account.generate({ scheme: SigningSchemeInput.MlDsa44 });
  check(
    "ML-DSA-44 account generation works after importing the opt-in entry",
    account.privateKey.toUint8Array().length === 32,
  );
  const derived = Account.fromDerivationPath({
    scheme: SigningSchemeInput.MlDsa44,
    path: "m/44'/637'/0'/0'/0'",
    mnemonic: "shoot island position soft burden budget tooth cruel issue economy destroy above",
  });
  check(
    "ML-DSA-44 account derivation works after importing the opt-in entry",
    derived.accountAddress.toStringLong() === "0x615700dfe38d7d9d81e8a7e812039a33fcbd5348d09c6bbcda4459c68d74764a",
  );
} catch (error) {
  check(
    "ML-DSA-44 account generation and derivation work after importing the opt-in entry",
    false,
    error instanceof Error ? error.message : String(error),
  );
}

// 4. Main barrel should not re-export functions (to avoid circular deps)
console.log("\n--- Barrel structure ---");
check(
  "index.js does not re-export functions/",
  !fileContains("index.js", 'from "./functions'),
  "functions are sub-path only",
);

// 5. Keyless variant registration must survive tree-shaking.
//
//    Keyless support registers its AnyPublicKey/AnySignature deserializers via the
//    side-effect-only module `core/crypto/keylessRegistration.js`. If the package is
//    marked entirely `sideEffects: false`, a bundler is free to drop the bare import
//    to that module, leaving keyless deserialization to throw at runtime
//    ("Unknown variant index for AnyPublicKey: 3"). Guard against that regressing:
//      a) package.json#sideEffects keeps keylessRegistration.js side-effectful, and
//      b) the module is imported from the keyless primitives (so importing
//         KeylessPublicKey / FederatedKeylessPublicKey alone triggers registration),
//         not just from an account class.
console.log("\n--- Keyless registration retention ---");

const pkg = JSON.parse(readFileSync(join(import.meta.dirname, "../../package.json"), "utf-8"));
const sideEffects = pkg.sideEffects;
const registrationMarkedSideEffectful =
  Array.isArray(sideEffects) && sideEffects.some((p) => typeof p === "string" && p.includes("keylessRegistration"));
check(
  "package.json#sideEffects retains keylessRegistration.js",
  registrationMarkedSideEffectful,
  Array.isArray(sideEffects)
    ? `sideEffects = ${JSON.stringify(sideEffects)}`
    : `sideEffects = ${JSON.stringify(sideEffects)} (must be an array listing keylessRegistration.js, not false)`,
);

const REGISTRATION = "core/crypto/keylessRegistration.js";
check("keylessRegistration.js exists", fileExists(REGISTRATION));

// Importing a keyless primitive directly must drag in the registration side effect.
check(
  "core/crypto/keyless.js imports keylessRegistration.js",
  fileContains("core/crypto/keyless.js", "keylessRegistration.js"),
);
check(
  "core/crypto/federatedKeyless.js imports keylessRegistration.js",
  fileContains("core/crypto/federatedKeyless.js", "keylessRegistration.js"),
);

// The /keyless sub-path entry must statically reach registration so any consumer of
// it (KeylessAccount, KeylessPublicKey, FederatedKeylessPublicKey, ...) gets it.
check(
  "functions/keyless.js statically reaches keylessRegistration.js",
  staticGraphReaches("functions/keyless.js", REGISTRATION),
);

// 6. SLH-DSA bare import registration must survive bundler tree-shaking.
//
//    Consumers register SLH-DSA by writing a bare side-effect import:
//      import "@aptos-labs/ts-sdk/slh-dsa-sha2-128s";
//    Because dist/slh-dsa-sha2-128s.js only re-exports core/crypto/slhDsaSha2128s.js,
//    bundlers that respect package.json#sideEffects will drop the bare import unless
//    BOTH slh-dsa-sha2-128s.js and slhDsaSha2128s.js are listed in sideEffects.
console.log("\n--- SLH-DSA registration retention ---");

const slhImplMarkedSideEffectful =
  Array.isArray(sideEffects) && sideEffects.some((p) => typeof p === "string" && p.includes("slhDsaSha2128s.js"));
check(
  "package.json#sideEffects retains slhDsaSha2128s.js",
  slhImplMarkedSideEffectful,
  `sideEffects = ${JSON.stringify(sideEffects)}`,
);

const slhEntryMarkedSideEffectful =
  Array.isArray(sideEffects) && sideEffects.some((p) => typeof p === "string" && p.includes("slh-dsa-sha2-128s.js"));
check(
  "package.json#sideEffects retains slh-dsa-sha2-128s.js",
  slhEntryMarkedSideEffectful,
  `sideEffects = ${JSON.stringify(sideEffects)}`,
);

try {
  const pkgRoot = resolve(import.meta.dirname, "../..");
  const virtualEntryId = "virtual:slh-bare-import-entry.js";
  const resolvedVirtualEntryId = `\0${virtualEntryId}`;
  const result = await viteBuild({
    root: pkgRoot,
    logLevel: "silent",
    plugins: [
      {
        name: "virtual-slh-bare-import",
        resolveId(id) {
          if (id === virtualEntryId || id.endsWith(virtualEntryId)) return resolvedVirtualEntryId;
          return null;
        },
        load(id) {
          if (id === resolvedVirtualEntryId) {
            return `import "@aptos-labs/ts-sdk/slh-dsa-sha2-128s";\nexport const ok = true;\n`;
          }
          return null;
        },
      },
    ],
    build: {
      write: false,
      minify: false,
      lib: {
        entry: virtualEntryId,
        formats: ["es"],
        fileName: "bundle",
      },
      rollupOptions: {
        external: (id) =>
          !id.startsWith("\0") &&
          !id.startsWith(".") &&
          !id.startsWith("/") &&
          id !== "@aptos-labs/ts-sdk" &&
          !id.startsWith("@aptos-labs/ts-sdk/"),
      },
    },
  });
  const outputs = Array.isArray(result) ? result : [result];
  const bundledCode = outputs
    .flatMap((out) => ("output" in out ? out.output : []))
    .filter((chunk) => chunk.type === "chunk")
    .map((chunk) => chunk.code)
    .join("\n");
  const retainsRegistration =
    bundledCode.includes("registerSingleKeyScheme") &&
    bundledCode.includes("registerPublicKeyVariant") &&
    bundledCode.includes("registerSignatureVariant");
  check(
    'bundled bare `import "@aptos-labs/ts-sdk/slh-dsa-sha2-128s"` retains SLH-DSA registration',
    retainsRegistration,
    retainsRegistration ? undefined : "bundler tree-shook away SLH-DSA registration code",
  );
} catch (error) {
  check(
    'bundled bare `import "@aptos-labs/ts-sdk/slh-dsa-sha2-128s"` retains SLH-DSA registration',
    false,
    error instanceof Error ? error.message : String(error),
  );
}

// 7. ML-DSA-44 bare import registration must survive bundler tree-shaking.
console.log("\n--- ML-DSA-44 registration retention ---");

const mlDsaImplMarkedSideEffectful =
  Array.isArray(sideEffects) && sideEffects.some((p) => typeof p === "string" && p.includes("mlDsa44.js"));
check(
  "package.json#sideEffects retains mlDsa44.js",
  mlDsaImplMarkedSideEffectful,
  `sideEffects = ${JSON.stringify(sideEffects)}`,
);

const mlDsaEntryMarkedSideEffectful =
  Array.isArray(sideEffects) && sideEffects.some((p) => typeof p === "string" && p.includes("ml-dsa-44.js"));
check(
  "package.json#sideEffects retains ml-dsa-44.js",
  mlDsaEntryMarkedSideEffectful,
  `sideEffects = ${JSON.stringify(sideEffects)}`,
);

try {
  const pkgRoot = resolve(import.meta.dirname, "../..");
  const virtualEntryId = "virtual:mldsa44-bare-import-entry.js";
  const resolvedVirtualEntryId = `\0${virtualEntryId}`;
  const result = await viteBuild({
    root: pkgRoot,
    logLevel: "silent",
    plugins: [
      {
        name: "virtual-mldsa44-bare-import",
        resolveId(id) {
          if (id === virtualEntryId || id.endsWith(virtualEntryId)) return resolvedVirtualEntryId;
          return null;
        },
        load(id) {
          if (id === resolvedVirtualEntryId) {
            return `import "@aptos-labs/ts-sdk/ml-dsa-44";\nexport const ok = true;\n`;
          }
          return null;
        },
      },
    ],
    build: {
      write: false,
      minify: false,
      lib: {
        entry: virtualEntryId,
        formats: ["es"],
        fileName: "bundle",
      },
      rollupOptions: {
        external: (id) =>
          !id.startsWith("\0") &&
          !id.startsWith(".") &&
          !id.startsWith("/") &&
          id !== "@aptos-labs/ts-sdk" &&
          !id.startsWith("@aptos-labs/ts-sdk/"),
      },
    },
  });
  const outputs = Array.isArray(result) ? result : [result];
  const bundledCode = outputs
    .flatMap((out) => ("output" in out ? out.output : []))
    .filter((chunk) => chunk.type === "chunk")
    .map((chunk) => chunk.code)
    .join("\n");
  const retainsRegistration =
    bundledCode.includes("registerSingleKeyScheme") &&
    bundledCode.includes("registerPublicKeyVariant") &&
    bundledCode.includes("registerSignatureVariant");
  check(
    'bundled bare `import "@aptos-labs/ts-sdk/ml-dsa-44"` retains ML-DSA-44 registration',
    retainsRegistration,
    retainsRegistration ? undefined : "bundler tree-shook away ML-DSA-44 registration code",
  );
} catch (error) {
  check(
    'bundled bare `import "@aptos-labs/ts-sdk/ml-dsa-44"` retains ML-DSA-44 registration',
    false,
    error instanceof Error ? error.message : String(error),
  );
}

if (!allPassed) {
  console.log("\nSome checks FAILED!");
  process.exit(1);
} else {
  console.log("\nAll tree-shaking checks PASSED!");
}
