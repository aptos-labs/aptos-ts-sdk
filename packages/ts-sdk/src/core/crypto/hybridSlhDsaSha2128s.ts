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
import { Hex } from "../hex.js";
import { Ed25519PrivateKey, Ed25519PublicKey } from "./ed25519.js";
import { MultiKey } from "./multiKey.js";
import { nativeCrypto } from "./nativeCrypto.js";
import { AnyPublicKey } from "./singleKey.js";
import { SlhDsaSha2128sPrivateKey, SlhDsaSha2128sPublicKey } from "./slhDsaSha2128s.js";

/**
 * The ID of the derivation in {@link deriveHybridSlhDsaPrivateKey}. Wallets and the Aptos CLI store it
 * next to the Ed25519 private key, so that a later scheme can never be mistaken for this one.
 * @group Implementation
 * @category Serialization
 */
export const HYBRID_DERIVATION_SCHEME = "ed25519-hkdf-sha512-v1";

const TEXT_ENCODER = new TextEncoder();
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
  const ikm = ed25519PrivateKey.toUint8Array();
  try {
    const threeSeeds = nativeCrypto.hkdfSha512(ikm, HKDF_SALT, HKDF_INFO, SlhDsaSha2128sPrivateKey.LENGTH);
    return new SlhDsaSha2128sPrivateKey(threeSeeds, false);
  } finally {
    // `toUint8Array()` returns a copy, so this wipes only the copy.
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
 * @group Implementation
 * @category Serialization
 */
export function createHybridMultiKey(keys: HybridPublicKeys): MultiKey {
  return new MultiKey({ publicKeys: [keys.ed25519PublicKey, keys.slhDsaPublicKey], signaturesRequired: 2 });
}

/**
 * Whether `multiKey` is a hybrid account's MultiKey, byte for byte: an Ed25519 key, then an
 * SLH-DSA-SHA2-128s key, with both signatures required.
 *
 * Move checks neither the key order nor the threshold of a MultiKey an account rotates to, so check
 * a MultiKey before rotating to it.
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
  const canonical = Hex.fromHexInput(createHybridMultiKey(keys).bcsToBytes());
  return canonical.equals(Hex.fromHexInput(multiKey.bcsToBytes())) ? keys : undefined;
}

/**
 * An address where the hybrid account of an Ed25519 key may live, and the auth key that the account
 * holds there once it is that hybrid: the hybrid MultiKey's auth key.
 *
 * - `created`: the MultiKey's own address. An account created there that has not sent a transaction
 *   yet may not exist on chain, and then holds this auth key implicitly.
 * - `rotated`: the address of the Ed25519 key's classic account, legacy (`SigningScheme.Ed25519`) or
 *   SingleKey (`SigningScheme.SingleKey`), which keeps its address when it rotates its auth key to the
 *   MultiKey.
 * @group Implementation
 * @category Serialization
 */
export type HybridAccountCandidate = {
  address: AccountAddress;
  authenticationKey: AuthenticationKey;
} & ({ origin: "created" } | { origin: "rotated"; previousScheme: SigningScheme.Ed25519 | SigningScheme.SingleKey });

/**
 * Lists the addresses where the hybrid account of `multiKey` may live: the MultiKey's own address, then
 * the legacy and the SingleKey addresses of its Ed25519 key. Each holds the MultiKey's auth key once it
 * is the hybrid; compare it with the auth key the network reports for the address.
 *
 * It reads nothing from the network. An account rotated to the MultiKey at any other address is only
 * found through the indexer (`getAccountsForPublicKey`). Anyone can rotate an account to someone
 * else's MultiKey, since a rotation needs no signature from the new keys, so check such an account
 * before trusting it.
 *
 * @param multiKey - A hybrid MultiKey, as {@link createHybridMultiKey} creates.
 * @returns The candidates: created, then rotated from a legacy Ed25519 account, then rotated from a
 * SingleKey Ed25519 account.
 * @throws Error if `multiKey` is not a hybrid MultiKey (see {@link isHybridMultiKey}).
 * @group Implementation
 * @category Serialization
 */
export function getHybridAccountCandidates(multiKey: MultiKey): HybridAccountCandidate[] {
  if (!isHybridMultiKey(multiKey)) {
    throw new Error("The MultiKey is not a hybrid MultiKey of Ed25519 then SLH-DSA-SHA2-128s");
  }
  const authenticationKey = multiKey.authKey();
  // Rebuilt from its bytes: `isHybridMultiKey` checks the bytes, not the key classes.
  const ed25519PublicKey = new Ed25519PublicKey(multiKey.publicKeys[0].publicKey.toUint8Array());
  return [
    { origin: "created", address: authenticationKey.derivedAddress(), authenticationKey },
    {
      origin: "rotated",
      previousScheme: SigningScheme.Ed25519,
      address: ed25519PublicKey.authKey().derivedAddress(),
      authenticationKey,
    },
    {
      origin: "rotated",
      previousScheme: SigningScheme.SingleKey,
      address: new AnyPublicKey(ed25519PublicKey).authKey().derivedAddress(),
      authenticationKey,
    },
  ];
}
