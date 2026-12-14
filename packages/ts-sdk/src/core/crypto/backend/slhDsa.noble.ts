// Copyright © Aptos Foundation
// SPDX-License-Identifier: Apache-2.0

import { slh_dsa_sha2_128s } from "@noble/post-quantum/slh-dsa.js";
import type { SlhDsaBackend, SlhDsaSignOptions } from "./types.js";
import { verifySlhDsaSha2128sWebCrypto } from "./webcrypto.js";

/**
 * Creates an `SlhDsaBackend` backed by `@noble/post-quantum` for synchronous
 * operations and `globalThis.crypto.subtle` for async verification when the
 * host runtime supports the WICG Modern Algorithms SLH-DSA extension.
 */
export function createNobleSlhDsaBackend(): SlhDsaBackend {
  return {
    name: "noble",

    expandSeedToSecretKey(threeSeeds: Uint8Array): Uint8Array {
      return slh_dsa_sha2_128s.keygen(threeSeeds).secretKey;
    },

    getPublicKey(secretKey: Uint8Array): Uint8Array {
      return slh_dsa_sha2_128s.getPublicKey(secretKey);
    },

    sign(message: Uint8Array, secretKey: Uint8Array, _options?: SlhDsaSignOptions): Uint8Array {
      // extraEntropy: false selects deterministic signing (opt_rand = PK.seed, FIPS 205 Alg. 19).
      return slh_dsa_sha2_128s.sign(message, secretKey, { extraEntropy: false });
    },

    verify(signature: Uint8Array, message: Uint8Array, publicKey: Uint8Array): boolean {
      return slh_dsa_sha2_128s.verify(signature, message, publicKey);
    },

    async verifyAsync(signature: Uint8Array, message: Uint8Array, publicKey: Uint8Array): Promise<boolean> {
      const subtleResult = await verifySlhDsaSha2128sWebCrypto(signature, message, publicKey);
      if (subtleResult !== undefined) {
        return subtleResult;
      }
      return slh_dsa_sha2_128s.verify(signature, message, publicKey);
    },
  };
}
