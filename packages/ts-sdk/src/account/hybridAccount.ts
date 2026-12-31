// Copyright © Aptos Foundation
// SPDX-License-Identifier: Apache-2.0

import { AccountAddressInput } from "../core/accountAddress.js";
import { Ed25519PrivateKey } from "../core/crypto/ed25519.js";
import { createHybridMultiKey, deriveHybridSlhDsaPrivateKey } from "../core/crypto/hybridSlhDsaSha2128s.js";
import { MultiKeyAccount } from "./MultiKeyAccount.js";
import { SingleKeyAccount } from "./SingleKeyAccount.js";

/**
 * Derives the hybrid account of an Ed25519 private key: a 2-of-2 MultiKey account of the Ed25519 key
 * and the SLH-DSA-SHA2-128s key derived from it (see {@link deriveHybridSlhDsaPrivateKey}), in the
 * canonical order of {@link createHybridMultiKey}. It signs with both keys.
 *
 * PERFORMANCE: runs one SLH-DSA key generation (~100 ms in JavaScript), and each signature takes the
 * time of an SLH-DSA signature (~0.8 s in JavaScript).
 *
 * @example
 * ```typescript
 * import { Ed25519PrivateKey } from "@aptos-labs/ts-sdk";
 * import { deriveHybridAccount } from "@aptos-labs/ts-sdk/slh-dsa-sha2-128s";
 *
 * const ed25519PrivateKey = Ed25519PrivateKey.fromDerivationPath("m/44'/637'/0'/0'/0'", mnemonic);
 * // An account created as a hybrid, at its MultiKey's address.
 * const created = deriveHybridAccount({ ed25519PrivateKey });
 * // An account that rotated its auth key to the MultiKey keeps its own address.
 * const rotated = deriveHybridAccount({ ed25519PrivateKey, address: rotatedAddress });
 * ```
 *
 * @param args.ed25519PrivateKey - The account's Ed25519 private key, its only secret.
 * @param args.address - The account's address, for an account that rotated its auth key to the
 * MultiKey. Defaults to the MultiKey's auth key: the address of an account created as a hybrid.
 * @returns The hybrid account.
 * @group Implementation
 * @category Account (On-Chain Model)
 */
export function deriveHybridAccount(args: {
  ed25519PrivateKey: Ed25519PrivateKey;
  address?: AccountAddressInput;
}): MultiKeyAccount {
  const { ed25519PrivateKey, address } = args;
  const slhDsaPrivateKey = deriveHybridSlhDsaPrivateKey(ed25519PrivateKey);
  const multiKey = createHybridMultiKey({
    ed25519PublicKey: ed25519PrivateKey.publicKey(),
    slhDsaPublicKey: slhDsaPrivateKey.publicKey(),
  });
  return new MultiKeyAccount({
    multiKey,
    signers: [
      new SingleKeyAccount({ privateKey: ed25519PrivateKey }),
      new SingleKeyAccount({ privateKey: slhDsaPrivateKey }),
    ],
    address,
  });
}
