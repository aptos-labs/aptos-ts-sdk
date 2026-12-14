// Copyright © Aptos Foundation
// SPDX-License-Identifier: Apache-2.0

import { TEXT_ENCODER } from "../../../utils/const.js";

/** Order `n` of secp256k1. */
export const SECP256K1_N = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n;
/** `floor(n / 2)` of secp256k1 — upper bound for canonical low-S signatures. */
export const SECP256K1_HALF_N = SECP256K1_N >> 1n;

/** Order `n` of secp256r1 (NIST P-256 / prime256v1). */
export const SECP256R1_N = 0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551n;
/** `floor(n / 2)` of secp256r1 — upper bound for canonical low-S signatures. */
export const SECP256R1_HALF_N = SECP256R1_N >> 1n;

const BIP32_MASTER_KEY = TEXT_ENCODER.encode("Bitcoin seed");
const BIP32_HARDENED_OFFSET = 0x80000000;

export function bytesToBigIntBE(bytes: Uint8Array): bigint {
  let result = 0n;
  for (let i = 0; i < bytes.length; i += 1) {
    result = (result << 8n) | BigInt(bytes[i]);
  }
  return result;
}

export function bigIntToBytesBE32(value: bigint): Uint8Array {
  const out = new Uint8Array(32);
  let remaining = value;
  for (let i = 31; i >= 0; i -= 1) {
    out[i] = Number(remaining & 0xffn);
    remaining >>= 8n;
  }
  return out;
}

/**
 * Generates a uniformly distributed 32-byte private scalar in `[1, n - 1]`.
 * Avoids OpenSSL `ECDH.getPrivateKey()`'s leading-zero stripping.
 */
export function randomScalarInRange(n: bigint, randomBytes: (length: number) => Uint8Array): Uint8Array {
  for (;;) {
    const candidate = randomBytes(32);
    const scalar = bytesToBigIntBE(candidate);
    if (scalar >= 1n && scalar < n) {
      return candidate;
    }
  }
}

/**
 * Validates that a 64-byte IEEE-P1363 ECDSA signature `(r || s)` has
 * `1 <= r < n` and `1 <= s < n`.
 */
export function isValidEcdsaSignatureRange(signature: Uint8Array, n: bigint): boolean {
  if (signature.length !== 64) {
    return false;
  }
  const r = bytesToBigIntBE(signature.subarray(0, 32));
  const s = bytesToBigIntBE(signature.subarray(32, 64));
  return r >= 1n && r < n && s >= 1n && s < n;
}

/**
 * Validates that a 64-byte IEEE-P1363 ECDSA signature `(r || s)` is in
 * canonical low-S form (`1 <= r < n` and `1 <= s <= floor(n / 2)`).
 */
export function isCanonicalLowSSignature(signature: Uint8Array, n: bigint, halfN: bigint): boolean {
  if (signature.length !== 64) {
    return false;
  }
  const r = bytesToBigIntBE(signature.subarray(0, 32));
  const s = bytesToBigIntBE(signature.subarray(32, 64));
  return r >= 1n && r < n && s >= 1n && s <= halfN;
}

/**
 * Normalizes a 64-byte IEEE-P1363 ECDSA signature `(r || s)` to canonical low-S
 * form (`s <= floor(n / 2)`). Returns a fresh plain `Uint8Array`.
 */
export function normalizeLowS(signature: Uint8Array, n: bigint, halfN: bigint): Uint8Array {
  if (signature.length !== 64) {
    throw new Error(`Expected 64-byte ECDSA signature, got ${signature.length}`);
  }
  const out = new Uint8Array(64);
  out.set(signature);
  const s = bytesToBigIntBE(out.subarray(32, 64));
  if (s > halfN) {
    out.set(bigIntToBytesBE32(n - s), 32);
  }
  return out;
}

/**
 * Derives a 32-byte secp256k1 private key along a BIP-32/BIP-44 path (e.g.
 * `m/44'/637'/0'/0/0`) using the provided native HMAC-SHA512 and compressed
 * public-key functions.
 */
export function deriveBip32Secp256k1(
  path: string,
  seed: Uint8Array,
  hmacSha512: (key: Uint8Array, data: Uint8Array) => Uint8Array,
  getCompressedPublicKey: (privateKey: Uint8Array) => Uint8Array,
): Uint8Array {
  if (!path.startsWith("m")) {
    throw new Error(`Invalid BIP-32 derivation path: ${path}`);
  }
  if (seed.length < 16 || seed.length > 64) {
    throw new Error(`Invalid BIP-32 seed length: ${seed.length}`);
  }

  const master = hmacSha512(BIP32_MASTER_KEY, seed);
  let privKey: Uint8Array = master.slice(0, 32);
  let chainCode: Uint8Array = master.slice(32, 64);

  const masterScalar = bytesToBigIntBE(privKey);
  if (masterScalar === 0n || masterScalar >= SECP256K1_N) {
    throw new Error("Invalid BIP-32 master key");
  }

  const segments = path === "m" ? [] : path.slice(2).split("/");
  for (const segment of segments) {
    const hardened = segment.endsWith("'");
    const rawIndex = Number(hardened ? segment.slice(0, -1) : segment);
    if (!Number.isInteger(rawIndex) || rawIndex < 0 || rawIndex >= BIP32_HARDENED_OFFSET) {
      throw new Error(`Invalid BIP-32 path segment: ${segment}`);
    }
    const index = hardened ? rawIndex + BIP32_HARDENED_OFFSET : rawIndex;

    const data = new Uint8Array(37);
    if (hardened) {
      data[0] = 0x00;
      data.set(privKey, 1);
    } else {
      const compressedPub = getCompressedPublicKey(privKey);
      data.set(compressedPub, 0);
    }
    new DataView(data.buffer, data.byteOffset, data.byteLength).setUint32(33, index, false);

    const derived = hmacSha512(chainCode, data);
    const il = bytesToBigIntBE(derived.subarray(0, 32));
    if (il >= SECP256K1_N) {
      throw new Error("Invalid derived BIP-32 child key");
    }
    const childScalar = (il + bytesToBigIntBE(privKey)) % SECP256K1_N;
    if (childScalar === 0n) {
      throw new Error("Invalid derived BIP-32 child key");
    }

    privKey = bigIntToBytesBE32(childScalar);
    chainCode = derived.slice(32, 64);
  }

  return privKey;
}
