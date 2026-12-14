// Copyright © Aptos Foundation
// SPDX-License-Identifier: Apache-2.0

import { defaultSlhDsaBackend } from "#crypto/slh-dsa";
import type { SlhDsaBackend } from "./types.js";

let activeSlhDsaBackend: SlhDsaBackend = defaultSlhDsaBackend;

/**
 * Returns the active SLH-DSA-SHA2-128s backend for the current runtime.
 * @group Implementation
 * @category Crypto
 */
export function getSlhDsaBackend(): SlhDsaBackend {
  return activeSlhDsaBackend;
}

/**
 * Overrides any subset of SLH-DSA-SHA2-128s primitives at runtime.
 * @group Implementation
 * @category Crypto
 */
export function setSlhDsaProvider(overrides: Partial<SlhDsaBackend>): void {
  activeSlhDsaBackend = {
    ...activeSlhDsaBackend,
    ...overrides,
  };
}

/**
 * Restores the runtime's default SLH-DSA-SHA2-128s backend.
 * @group Implementation
 * @category Crypto
 */
export function resetSlhDsaProvider(): void {
  activeSlhDsaBackend = defaultSlhDsaBackend;
}
