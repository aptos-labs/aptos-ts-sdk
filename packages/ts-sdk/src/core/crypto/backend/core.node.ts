// Copyright © Aptos Foundation
// SPDX-License-Identifier: Apache-2.0

import * as nodeCrypto from "node:crypto";
import { createRequire } from "node:module";
import { createNodeCoreCrypto } from "./nodeCoreImpl.js";
import type { CoreCryptoBackend } from "./types.js";

let lazyFallback: CoreCryptoBackend | undefined;

/**
 * Loads the `@noble/*` fallback synchronously ONLY if a per-primitive runtime
 * probe fails on a non-standard/FIPS Node.js build. Standard Node 22+ OpenSSL
 * supports all core primitives natively and never executes this path.
 */
function getLazyNobleFallback(): CoreCryptoBackend {
  if (lazyFallback === undefined) {
    const req = createRequire(import.meta.url);
    const mod = req("./core.noble.js") as { createNobleCoreCrypto: () => CoreCryptoBackend };
    lazyFallback = mod.createNobleCoreCrypto();
  }
  return lazyFallback;
}

export const defaultCoreCrypto: CoreCryptoBackend = createNodeCoreCrypto(nodeCrypto, getLazyNobleFallback);
