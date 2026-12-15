// Copyright © Aptos Foundation
// SPDX-License-Identifier: Apache-2.0

import { slh_dsa_sha2_128s } from "@noble/post-quantum/slh-dsa.js";
import { tryGetNodeCrypto } from "./nativeCrypto.js";

/**
 * SLH-DSA-SHA2-128s primitives used by `SlhDsaSha2128sPrivateKey` /
 * `SlhDsaSha2128sPublicKey`.
 *
 * Signing is always deterministic FIPS 205 (`opt_rand = PK.seed`) via
 * `@noble/post-quantum`, matching the Aptos node and the other Aptos SDKs
 * byte-for-byte: `node:crypto` only offers hedged (randomized) SLH-DSA signing.
 * Verification uses native `node:crypto` where available (Node.js 24.8+ /
 * OpenSSL 3.5+) and `@noble/post-quantum` elsewhere.
 */
export interface SlhDsaBackend {
  readonly name: string;
  expandSeedToSecretKey(threeSeeds: Uint8Array): Uint8Array;
  getPublicKey(secretKey: Uint8Array): Uint8Array;
  sign(message: Uint8Array, secretKey: Uint8Array): Uint8Array;
  verify(signature: Uint8Array, message: Uint8Array, publicKey: Uint8Array): boolean;
}

interface NodeSlhKeyObject {
  /** `"slh-dsa-sha2-128s"` for a real SLH-DSA key; `undefined` for keys OpenSSL cannot type. */
  readonly asymmetricKeyType?: string;
}

/** Minimal structural typing for the parts of `node:crypto` used here. */
export interface NodeSlhCryptoLike {
  createPublicKey(input: {
    key: Uint8Array;
    format: string;
    type?: string;
    asymmetricKeyType?: string;
  }): NodeSlhKeyObject;
  verify(algorithm: null, data: Uint8Array, key: NodeSlhKeyObject, signature: Uint8Array): boolean;
}

const SLH_DSA_ALG = "slh-dsa-sha2-128s";
const SLH_DSA_PUBLIC_KEY_LENGTH = 32;
const SLH_DSA_SIGNATURE_LENGTH = 7856;

/**
 * RFC 9909 SubjectPublicKeyInfo prefix for id-slh-dsa-sha2-128s
 * (OID 2.16.840.1.101.3.4.3.20): 18-byte prefix + 32-byte `PK.seed || PK.root`.
 */
export const SLH_DSA_SHA2_128S_SPKI_PREFIX = new Uint8Array([
  0x30, 0x30, 0x30, 0x0b, 0x06, 0x09, 0x60, 0x86, 0x48, 0x01, 0x65, 0x03, 0x04, 0x03, 0x14, 0x03, 0x21, 0x00,
]);

function hasSlhDsaLengths(signature: Uint8Array, publicKey: Uint8Array): boolean {
  return signature.length === SLH_DSA_SIGNATURE_LENGTH && publicKey.length === SLH_DSA_PUBLIC_KEY_LENGTH;
}

function concatBytes(a: Uint8Array, b: Uint8Array): Uint8Array {
  const out = new Uint8Array(a.length + b.length);
  out.set(a, 0);
  out.set(b, a.length);
  return out;
}

/** How this runtime's `node:crypto` imports SLH-DSA public keys, if at all. */
export type SlhDsaPublicKeyImport = "raw" | "der" | "unsupported";

function importPublicKey(nc: NodeSlhCryptoLike, publicKey: Uint8Array, mode: "raw" | "der"): NodeSlhKeyObject {
  return mode === "raw"
    ? nc.createPublicKey({ key: publicKey, format: "raw-public", asymmetricKeyType: SLH_DSA_ALG })
    : nc.createPublicKey({ key: concatBytes(SLH_DSA_SHA2_128S_SPKI_PREFIX, publicKey), format: "der", type: "spki" });
}

/**
 * Cheap capability probe (no key generation or signing): imports a dummy
 * public key and checks that verifying a dummy signature returns `false`
 * rather than throwing. Raw key import needs Node.js 24.15+ / 26+; the SPKI
 * DER form works from Node.js 24.8.
 */
export function probeNodeSlhDsa(nc: NodeSlhCryptoLike): SlhDsaPublicKeyImport {
  const dummyKey = new Uint8Array(SLH_DSA_PUBLIC_KEY_LENGTH).fill(1);
  const dummySig = new Uint8Array(SLH_DSA_SIGNATURE_LENGTH);
  const probeMsg = new Uint8Array([1, 2, 3]);
  for (const mode of ["raw", "der"] as const) {
    try {
      const key = importPublicKey(nc, dummyKey, mode);
      // Older OpenSSL builds (e.g. Node.js 22) import an SPKI with an unknown OID as an
      // untyped key whose verify() just returns false: require a real SLH-DSA key.
      if (key.asymmetricKeyType !== SLH_DSA_ALG) continue;
      if (nc.verify(null, probeMsg, key, dummySig) === false) return mode;
    } catch {
      // Try the next import form.
    }
  }
  return "unsupported";
}

export function createNobleSlhDsaBackend(): SlhDsaBackend {
  return {
    name: "noble",
    expandSeedToSecretKey: (threeSeeds) => slh_dsa_sha2_128s.keygen(threeSeeds).secretKey,
    getPublicKey: (secretKey) => slh_dsa_sha2_128s.getPublicKey(secretKey),
    // extraEntropy: false selects deterministic signing (opt_rand = PK.seed, FIPS 205 Alg. 19).
    sign: (message, secretKey) => slh_dsa_sha2_128s.sign(message, secretKey, { extraEntropy: false }),
    verify(signature, message, publicKey) {
      // Same contract as the native backend: malformed input verifies as false, never throws.
      if (!hasSlhDsaLengths(signature, publicKey)) return false;
      try {
        return slh_dsa_sha2_128s.verify(signature, message, publicKey);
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
export function createNodeSlhDsaBackend(nc: NodeSlhCryptoLike, fallback: SlhDsaBackend): SlhDsaBackend {
  let mode: SlhDsaPublicKeyImport | undefined;
  return {
    name: "node",
    expandSeedToSecretKey: (threeSeeds) => fallback.expandSeedToSecretKey(threeSeeds),
    getPublicKey: (secretKey) => fallback.getPublicKey(secretKey),
    sign: (message, secretKey) => fallback.sign(message, secretKey),
    verify(signature, message, publicKey) {
      mode ??= probeNodeSlhDsa(nc);
      if (mode === "unsupported") return fallback.verify(signature, message, publicKey);
      if (!hasSlhDsaLengths(signature, publicKey)) return false;
      try {
        return nc.verify(null, message, importPublicKey(nc, publicKey, mode), signature);
      } catch {
        return false;
      }
    },
  };
}

const nobleSlhDsa = createNobleSlhDsaBackend();
const nodeSlhCrypto = tryGetNodeCrypto() as unknown as NodeSlhCryptoLike | undefined;

/**
 * Isolated SLH-DSA-SHA2-128s backend (imported only by `slhDsaSha2128s.ts` so
 * `@noble/post-quantum` stays out of the main SDK bundle).
 */
export const slhDsaBackend: SlhDsaBackend = nodeSlhCrypto
  ? createNodeSlhDsaBackend(nodeSlhCrypto, nobleSlhDsa)
  : nobleSlhDsa;
