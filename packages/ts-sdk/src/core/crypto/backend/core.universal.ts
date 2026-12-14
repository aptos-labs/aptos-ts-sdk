// Copyright © Aptos Foundation
// SPDX-License-Identifier: Apache-2.0

import { createNobleCoreCrypto } from "./core.noble.js";
import { createNodeCoreCrypto, type NodeCryptoModule } from "./nodeCoreImpl.js";
import type { CoreCryptoBackend } from "./types.js";

function tryGetBuiltinNodeCrypto(): NodeCryptoModule | undefined {
  try {
    const proc =
      typeof process !== "undefined" ? (process as { getBuiltinModule?: (id: string) => unknown }) : undefined;
    if (typeof proc?.getBuiltinModule === "function") {
      const mod = proc.getBuiltinModule("node:crypto");
      if (mod && typeof mod === "object") {
        return mod as NodeCryptoModule;
      }
    }
  } catch {
    // Not a Node-compatible runtime.
  }
  return undefined;
}

function createUniversalCoreCrypto(): CoreCryptoBackend {
  const noble = createNobleCoreCrypto();
  const nodeCrypto = tryGetBuiltinNodeCrypto();
  if (!nodeCrypto) {
    return noble;
  }
  return createNodeCoreCrypto(nodeCrypto, () => noble);
}

export const defaultCoreCrypto: CoreCryptoBackend = createUniversalCoreCrypto();
