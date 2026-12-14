// Copyright © Aptos Foundation
// SPDX-License-Identifier: Apache-2.0

import type { NodeCryptoModule } from "./nodeCoreImpl.js";
import { createNodeSlhDsaBackend } from "./nodeSlhDsaImpl.js";
import { createNobleSlhDsaBackend } from "./slhDsa.noble.js";
import type { SlhDsaBackend } from "./types.js";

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

function createUniversalSlhDsaBackend(): SlhDsaBackend {
  const noble = createNobleSlhDsaBackend();
  const nodeCrypto = tryGetBuiltinNodeCrypto();
  if (!nodeCrypto) {
    return noble;
  }
  return createNodeSlhDsaBackend(nodeCrypto, noble);
}

export const defaultSlhDsaBackend: SlhDsaBackend = createUniversalSlhDsaBackend();
