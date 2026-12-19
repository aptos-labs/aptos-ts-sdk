// Copyright © Aptos Foundation
// SPDX-License-Identifier: Apache-2.0

/**
 * Vitest setup file for `pnpm unit-test:noble`: hides `process.getBuiltinModule`
 * before any SDK module loads, so `nativeCrypto` / `slhDsaBackend` / `mlDsa44Backend`
 * select the pure-JS `@noble/*` providers exactly as they do in browsers and React Native.
 * Running the whole unit suite this way gives the noble path the same coverage
 * as the native `node:crypto` path.
 */
Object.defineProperty(process, "getBuiltinModule", { value: undefined, configurable: true, writable: true });
