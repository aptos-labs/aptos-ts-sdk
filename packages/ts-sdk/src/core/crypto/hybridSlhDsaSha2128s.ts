// Copyright © Aptos Foundation
// SPDX-License-Identifier: Apache-2.0

/**
 * Hybrid accounts: a 2-of-2 MultiKey of an Ed25519 key and an SLH-DSA-SHA2-128s key derived from
 * the Ed25519 private key, so that the Ed25519 private key (or the recovery phrase it comes from)
 * is the account's only secret. Both keys sign every transaction.
 *
 * [Read about the derivation](https://alinush.github.io/post-quantum-aptos#derive-slh-dsa-from-ed25519)
 */

import { SigningScheme } from "../../types/index.js";
import { AccountAddress } from "../accountAddress.js";
import { AuthenticationKey } from "../authenticationKey.js";
import { Ed25519PrivateKey, Ed25519PublicKey } from "./ed25519.js";
import { MultiKey } from "./multiKey.js";
import { nativeCrypto } from "./nativeCrypto.js";
import { AnyPublicKey } from "./singleKey.js";
import { SlhDsaSha2128sPrivateKey, SlhDsaSha2128sPublicKey } from "./slhDsaSha2128s.js";
import { TEXT_ENCODER } from "../../utils/const.js";

/**
 * The ID of the derivation in {@link deriveHybridSlhDsaPrivateKey}. Wallets and the Aptos CLI store it
 * next to the Ed25519 private key, so that a later scheme can never be mistaken for this one.
 * @group Implementation
 * @category Serialization
 */
export const HYBRID_DERIVATION_SCHEME = "ed25519-hkdf-sha512-v1";

const HKDF_SALT = TEXT_ENCODER.encode("aptos-slh-dsa-sha2-128s-v1");
const HKDF_INFO = TEXT_ENCODER.encode("SLH-DSA-SHA2-128s private key from Ed25519 private key");

/**
 * Derives the SLH-DSA-SHA2-128s private key of a hybrid account from its Ed25519 private key: 48 bytes
 * (SK.seed, SK.prf and PK.seed) of HKDF-SHA512 of the 32-byte Ed25519 private key, with salt
 * `aptos-slh-dsa-sha2-128s-v1` and info `SLH-DSA-SHA2-128s private key from Ed25519 private key`.
 *
 * Runs no SLH-DSA key generation: call `publicKey()` on the result for that (~100 ms in JavaScript).
 *
 * @param ed25519PrivateKey - The Ed25519 private key: its 32-byte RFC 8032 seed, not the expanded key.
 * @returns The derived SLH-DSA-SHA2-128s private key.
 * @group Implementation
 * @category Serialization
 */
export function deriveHybridSlhDsaPrivateKey(ed25519PrivateKey: Ed25519PrivateKey): SlhDsaSha2128sPrivateKey {
  // Copy the bytes before wiping them: before ts-sdk 8.1.0, `toUint8Array()` returned the key's own
  // buffer, and a key from another installed version of the SDK may still do so.
  const ikm = new Uint8Array(ed25519PrivateKey.toUint8Array());
  try {
    const threeSeeds = nativeCrypto.hkdfSha512(ikm, HKDF_SALT, HKDF_INFO, SlhDsaSha2128sPrivateKey.LENGTH);
    return new SlhDsaSha2128sPrivateKey(threeSeeds, false);
  } finally {
    ikm.fill(0);
  }
}

/**
 * The public keys of a hybrid account: its Ed25519 key, and the SLH-DSA-SHA2-128s key derived from the
 * Ed25519 private key.
 * @group Implementation
 * @category Serialization
 */
export type HybridPublicKeys = {
  ed25519PublicKey: Ed25519PublicKey;
  slhDsaPublicKey: SlhDsaSha2128sPublicKey;
};

/**
 * Creates the MultiKey of a hybrid account: the Ed25519 key, then the SLH-DSA-SHA2-128s key, with both
 * signatures required. This order is canonical: the MultiKey's auth key, which is the address of an
 * account created as a hybrid, depends on it.
 *
 * @param keys - The account's public keys.
 * @returns The 2-of-2 MultiKey.
 * @throws Error if the keys are not this SDK's `Ed25519PublicKey` and `SlhDsaSha2128sPublicKey`, as
 * when JavaScript callers pass them the other way round or from another installed version of the SDK.
 * @group Implementation
 * @category Serialization
 */
export function createHybridMultiKey(keys: HybridPublicKeys): MultiKey {
  const { ed25519PublicKey, slhDsaPublicKey } = keys;
  if (!(ed25519PublicKey instanceof Ed25519PublicKey) || !(slhDsaPublicKey instanceof SlhDsaSha2128sPublicKey)) {
    throw new Error(
      "A hybrid MultiKey takes an Ed25519PublicKey, then an SlhDsaSha2128sPublicKey, both from this version of the SDK",
    );
  }
  return new MultiKey({ publicKeys: [ed25519PublicKey, slhDsaPublicKey], signaturesRequired: 2 });
}

/**
 * Whether `multiKey` is a hybrid account's MultiKey, byte for byte: an Ed25519 key, then an
 * SLH-DSA-SHA2-128s key, with both signatures required.
 *
 * It checks the encoding only, not that the SLH-DSA-SHA2-128s key is derived from the Ed25519 key:
 * only the Ed25519 private key can show that, so any Ed25519 key with any SLH-DSA-SHA2-128s key
 * passes.
 *
 * Move checks neither the key order nor the threshold of a MultiKey an account rotates to, so check
 * a MultiKey before rotating to it. To rotate an account to its own hybrid, build the MultiKey from
 * the account's Ed25519 private key with `deriveHybridAccount`.
 *
 * @param multiKey - The MultiKey to check.
 * @returns Whether it is a canonical hybrid MultiKey.
 * @group Implementation
 * @category Serialization
 */
export function isHybridMultiKey(multiKey: MultiKey): boolean {
  return readHybridPublicKeys(multiKey) !== undefined;
}

/**
 * The public keys of `multiKey`, if it is the MultiKey that {@link createHybridMultiKey} creates from
 * them, byte for byte. Comparing the bytes, which the chain hashes into the auth key, checks the key
 * variants too: `AnyPublicKey` takes its variant from the caller, not from the key's class.
 */
function readHybridPublicKeys(multiKey: MultiKey): HybridPublicKeys | undefined {
  if (multiKey.publicKeys.length !== 2) return undefined;
  const [ed25519, slhDsa] = multiKey.publicKeys.map(({ publicKey }) => publicKey.toUint8Array());
  if (ed25519.length !== Ed25519PublicKey.LENGTH || slhDsa.length !== SlhDsaSha2128sPublicKey.LENGTH) {
    return undefined;
  }
  const keys = {
    ed25519PublicKey: new Ed25519PublicKey(ed25519),
    slhDsaPublicKey: new SlhDsaSha2128sPublicKey(slhDsa),
  };
  return createHybridMultiKey(keys).bcsToHex().equals(multiKey.bcsToHex()) ? keys : undefined;
}

/**
 * An address where the hybrid account of an Ed25519 key may live:
 *
 * - `created`: the MultiKey's own address. An account created there that has not sent a transaction
 *   yet may not exist on chain, and then holds the MultiKey's auth key implicitly.
 * - `rotated`: the address of the Ed25519 key's classic account, legacy (`SigningScheme.Ed25519`) or
 *   SingleKey (`SigningScheme.SingleKey`), which keeps its address when it rotates its auth key to the
 *   MultiKey.
 * @group Implementation
 * @category Account (On-Chain Model)
 */
export type HybridAccountCandidate =
  | { origin: "created"; address: AccountAddress }
  | { origin: "rotated"; previousScheme: SigningScheme.Ed25519 | SigningScheme.SingleKey; address: AccountAddress };

/**
 * Lists the addresses where the hybrid account of `multiKey` may live: the MultiKey's own address, then
 * the legacy and the SingleKey addresses of its Ed25519 key. At each of them, the hybrid holds the
 * MultiKey's auth key: compare it with the auth key the network reports for the address.
 *
 * It reads nothing from the network. An account rotated to the MultiKey at any other address is only
 * found through the indexer:
 * `getAccountsForPublicKey({ publicKey: multiKey, options: { includeUnverified: true } })`. Without
 * `includeUnverified`, the indexer leaves out an account that has not signed with the MultiKey since
 * it rotated to it. Anyone can rotate an account to someone else's MultiKey, since a rotation needs
 * no signature from the new keys, so check such an account before trusting it.
 *
 * @param multiKey - A hybrid MultiKey, as {@link createHybridMultiKey} creates.
 * @returns The auth key the hybrid holds, and the candidates in that order.
 * @throws Error if `multiKey` is not a hybrid MultiKey (see {@link isHybridMultiKey}).
 * @group Implementation
 * @category Account (On-Chain Model)
 */
export function getHybridAccountCandidates(multiKey: MultiKey): {
  authenticationKey: AuthenticationKey;
  candidates: HybridAccountCandidate[];
} {
  const keys = readHybridPublicKeys(multiKey);
  if (keys === undefined) {
    throw new Error("The MultiKey is not a hybrid MultiKey of Ed25519 then SLH-DSA-SHA2-128s");
  }
  const { ed25519PublicKey } = keys;
  const authenticationKey = multiKey.authKey();
  return {
    authenticationKey,
    candidates: [
      { origin: "created", address: authenticationKey.derivedAddress() },
      {
        origin: "rotated",
        previousScheme: SigningScheme.Ed25519,
        address: ed25519PublicKey.authKey().derivedAddress(),
      },
      {
        origin: "rotated",
        previousScheme: SigningScheme.SingleKey,
        address: new AnyPublicKey(ed25519PublicKey).authKey().derivedAddress(),
      },
    ],
  };
}
