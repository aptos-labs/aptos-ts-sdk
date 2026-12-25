// Copyright © Aptos Foundation
// SPDX-License-Identifier: Apache-2.0

import { ml_dsa44 } from "@noble/post-quantum/ml-dsa.js";
import { tryGetNodeCrypto } from "./nativeHash.js";

/**
 * FIPS 204 ML-DSA-44 primitives used by `MlDsa44PrivateKey` / `MlDsa44PublicKey`.
 *
 * Signing uses hedged (randomized) FIPS 204 pure ML-DSA-44 with an empty context via
 * `@noble/post-quantum`, matching `aptos-core`. Verification uses native `node:crypto`
 * where available (Node.js 24.8+ / OpenSSL 3.5+) and `@noble/post-quantum` elsewhere.
 */
export interface MlDsa44Backend {
  readonly name: string;
  keygen(seed: Uint8Array): { secretKey: Uint8Array; publicKey: Uint8Array };
  getPublicKey(secretKey: Uint8Array): Uint8Array;
  sign(message: Uint8Array, secretKey: Uint8Array): Uint8Array;
  verify(signature: Uint8Array, message: Uint8Array, publicKey: Uint8Array): boolean;
}

interface NodeMlDsa44KeyObject {
  /** `"ml-dsa-44"` for a real ML-DSA-44 key; `undefined` for keys OpenSSL cannot type. */
  readonly asymmetricKeyType?: string;
}

/** Minimal structural typing for the parts of `node:crypto` used here. */
export interface NodeMlDsa44CryptoLike {
  createPublicKey(input: {
    key: Uint8Array;
    format: string;
    type?: string;
    asymmetricKeyType?: string;
  }): NodeMlDsa44KeyObject;
  verify(algorithm: null, data: Uint8Array, key: NodeMlDsa44KeyObject, signature: Uint8Array): boolean;
}

const ML_DSA_44_ALG = "ml-dsa-44";
const ML_DSA_44_PUBLIC_KEY_LENGTH = 1312;
const ML_DSA_44_SIGNATURE_LENGTH = 2420;

/**
 * RFC 9881 SubjectPublicKeyInfo prefix for id-ml-dsa-44
 * (OID 2.16.840.1.101.3.4.3.17): 22-byte prefix + 1,312-byte FIPS 204 public key = 1,334 bytes.
 */
export const ML_DSA_44_SPKI_PREFIX = new Uint8Array([
  0x30, 0x82, 0x05, 0x32, 0x30, 0x0b, 0x06, 0x09, 0x60, 0x86, 0x48, 0x01, 0x65, 0x03, 0x04, 0x03, 0x11, 0x03, 0x82,
  0x05, 0x21, 0x00,
]);

function hasMlDsa44Lengths(signature: Uint8Array, publicKey: Uint8Array): boolean {
  return signature.length === ML_DSA_44_SIGNATURE_LENGTH && publicKey.length === ML_DSA_44_PUBLIC_KEY_LENGTH;
}

function concatBytes(a: Uint8Array, b: Uint8Array): Uint8Array {
  const out = new Uint8Array(a.length + b.length);
  out.set(a, 0);
  out.set(b, a.length);
  return out;
}

/** How this runtime's `node:crypto` imports ML-DSA-44 public keys, if at all. */
export type MlDsa44PublicKeyImport = "raw" | "der" | "unsupported";

function importPublicKey(nc: NodeMlDsa44CryptoLike, publicKey: Uint8Array, mode: "raw" | "der"): NodeMlDsa44KeyObject {
  return mode === "raw"
    ? nc.createPublicKey({ key: publicKey, format: "raw-public", asymmetricKeyType: ML_DSA_44_ALG })
    : nc.createPublicKey({ key: concatBytes(ML_DSA_44_SPKI_PREFIX, publicKey), format: "der", type: "spki" });
}

/**
 * Cheap capability probe (no key generation or signing): imports a dummy
 * public key and checks that verifying a dummy signature returns `false`
 * rather than throwing. Raw key import needs Node.js 24.15+ / 26+; the SPKI
 * DER form works from Node.js 24.8.
 */
export function probeNodeMlDsa44(nc: NodeMlDsa44CryptoLike): MlDsa44PublicKeyImport {
  const dummyKey = new Uint8Array(ML_DSA_44_PUBLIC_KEY_LENGTH).fill(1);
  const dummySig = new Uint8Array(ML_DSA_44_SIGNATURE_LENGTH);
  const probeMsg = new Uint8Array([1, 2, 3]);
  for (const mode of ["raw", "der"] as const) {
    try {
      const key = importPublicKey(nc, dummyKey, mode);
      // Older OpenSSL builds (e.g. Node.js 22) import an SPKI with an unknown OID as an
      // untyped key whose verify() just returns false: require a real ML-DSA-44 key.
      if (key.asymmetricKeyType !== ML_DSA_44_ALG) continue;
      if (nc.verify(null, probeMsg, key, dummySig) === false) return mode;
    } catch {
      // Try the next import form.
    }
  }
  return "unsupported";
}

export function createNobleMlDsa44Backend(): MlDsa44Backend {
  return {
    name: "noble",
    keygen: (seed) => ml_dsa44.keygen(seed),
    getPublicKey: (secretKey) => ml_dsa44.getPublicKey(secretKey),
    // Default FIPS 204 hedged (randomized) signing with fresh 32-byte entropy and empty context.
    sign: (message, secretKey) => ml_dsa44.sign(message, secretKey),
    verify(signature, message, publicKey) {
      // Same contract as the native backend: malformed input verifies as false, never throws.
      if (!hasMlDsa44Lengths(signature, publicKey)) return false;
      try {
        return ml_dsa44.verify(signature, message, publicKey);
      } catch {
        return false;
      }
    },
  };
}

/**
 * Builds a backend that verifies with native `node:crypto` (when the lazy
 * probe succeeds) and delegates everything else to `fallback`.
 */
export function createNodeMlDsa44Backend(nc: NodeMlDsa44CryptoLike, fallback: MlDsa44Backend): MlDsa44Backend {
  let mode: MlDsa44PublicKeyImport | undefined;
  return {
    name: "node",
    keygen: (seed) => fallback.keygen(seed),
    getPublicKey: (secretKey) => fallback.getPublicKey(secretKey),
    sign: (message, secretKey) => fallback.sign(message, secretKey),
    verify(signature, message, publicKey) {
      mode ??= probeNodeMlDsa44(nc);
      if (mode === "unsupported") return fallback.verify(signature, message, publicKey);
      if (!hasMlDsa44Lengths(signature, publicKey)) return false;
      try {
        return nc.verify(null, message, importPublicKey(nc, publicKey, mode), signature);
      } catch {
        return false;
      }
    },
  };
}

const nobleMlDsa44 = createNobleMlDsa44Backend();
const nodeMlDsa44Crypto = tryGetNodeCrypto() as unknown as NodeMlDsa44CryptoLike | undefined;

/**
 * Isolated ML-DSA-44 backend (imported only by `mlDsa44.ts` so
 * `@noble/post-quantum` stays out of the main SDK bundle).
 */
export const mlDsa44Backend: MlDsa44Backend = nodeMlDsa44Crypto
  ? createNodeMlDsa44Backend(nodeMlDsa44Crypto, nobleMlDsa44)
  : nobleMlDsa44;
