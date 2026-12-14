// Copyright © Aptos Foundation
// SPDX-License-Identifier: Apache-2.0

import { defaultCoreCrypto } from "#crypto/core";
import type { CoreCryptoBackend, EcdsaCurveBackend, Ed25519Backend, Secp256k1Backend } from "./types.js";

export type CoreCryptoProviderOverrides = Partial<
  Omit<CoreCryptoBackend, "ed25519" | "secp256k1" | "secp256r1"> & {
    ed25519: Partial<Ed25519Backend>;
    secp256k1: Partial<Secp256k1Backend>;
    secp256r1: Partial<EcdsaCurveBackend>;
  }
>;

let activeCoreCrypto: CoreCryptoBackend = defaultCoreCrypto;

/**
 * Returns the active core cryptographic backend for the current runtime.
 * @group Implementation
 * @category Crypto
 */
export function getCoreCrypto(): CoreCryptoBackend {
  return activeCoreCrypto;
}

/**
 * Overrides any subset of core cryptographic primitives at runtime.
 *
 * Useful for environments with optional native modules (such as React Native
 * with `react-native-quick-crypto`) or for testing alternative backends.
 *
 * @group Implementation
 * @category Crypto
 */
export function setCryptoProvider(overrides: CoreCryptoProviderOverrides): void {
  const base = activeCoreCrypto;
  activeCoreCrypto = {
    ...base,
    ...overrides,
    ed25519: overrides.ed25519 ? { ...base.ed25519, ...overrides.ed25519 } : base.ed25519,
    secp256k1: overrides.secp256k1 ? { ...base.secp256k1, ...overrides.secp256k1 } : base.secp256k1,
    secp256r1: overrides.secp256r1 ? { ...base.secp256r1, ...overrides.secp256r1 } : base.secp256r1,
  };
}

/**
 * Restores the runtime's default cryptographic backend.
 * @group Implementation
 * @category Crypto
 */
export function resetCryptoProvider(): void {
  activeCoreCrypto = defaultCoreCrypto;
}
