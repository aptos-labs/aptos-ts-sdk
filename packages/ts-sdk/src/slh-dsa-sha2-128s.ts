// Copyright © Aptos Foundation
// SPDX-License-Identifier: Apache-2.0

/**
 * SLH-DSA-SHA2-128s (post-quantum) signing primitives.
 *
 * Import from `@aptos-labs/ts-sdk/slh-dsa-sha2-128s` so your bundle only pulls in
 * `@noble/post-quantum` when you use this scheme.
 *
 * @packageDocumentation
 */
export * from "./core/crypto/slhDsaSha2128s.js";
export {
  getSlhDsaBackend,
  setSlhDsaProvider,
  resetSlhDsaProvider,
} from "./core/crypto/backend/slhDsaRegistry.js";
export type { SlhDsaBackend, SlhDsaSignOptions } from "./core/crypto/backend/types.js";
