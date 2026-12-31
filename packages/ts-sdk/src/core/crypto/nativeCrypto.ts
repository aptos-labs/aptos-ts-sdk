// Copyright © Aptos Foundation
// SPDX-License-Identifier: Apache-2.0

import { gcm } from "@noble/ciphers/aes.js";
import { ed25519 } from "@noble/curves/ed25519.js";
import { p256 } from "@noble/curves/nist.js";
import { secp256k1 } from "@noble/curves/secp256k1.js";
import { hkdf } from "@noble/hashes/hkdf.js";
import { hmac } from "@noble/hashes/hmac.js";
import { pbkdf2 } from "@noble/hashes/pbkdf2.js";
import { sha256, sha512 } from "@noble/hashes/sha2.js";
import { sha3_256 } from "@noble/hashes/sha3.js";
import { TEXT_ENCODER } from "../../utils/const.js";
import { type NodeHashLike, toPlainUint8Array, tryGetNodeCrypto } from "./nativeHash.js";

export { tryGetNodeCrypto };

/** Order `n` of secp256k1. */
export const SECP256K1_N = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n;
/** `floor(n / 2)` of secp256k1 — upper bound for canonical low-S signatures. */
export const SECP256K1_HALF_N = SECP256K1_N >> 1n;

/** Order `n` of secp256r1 (NIST P-256 / prime256v1). */
export const SECP256R1_N = 0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551n;
/** `floor(n / 2)` of secp256r1. */
export const SECP256R1_HALF_N = SECP256R1_N >> 1n;
/**
 * Largest canonical low-S value for secp256r1. aptos-core rejects `s >= floor(n / 2)`
 * (`check_s_lt_order_half` in `aptos-crypto/src/secp256r1_ecdsa/secp256r1_ecdsa_sigs.rs`),
 * so the bound is one below `SECP256R1_HALF_N`.
 */
export const SECP256R1_MAX_LOW_S = SECP256R1_HALF_N - 1n;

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

export function isValidEcdsaSignatureRange(signature: Uint8Array, n: bigint): boolean {
  if (signature.length !== 64) return false;
  const r = bytesToBigIntBE(signature.subarray(0, 32));
  const s = bytesToBigIntBE(signature.subarray(32, 64));
  return r >= 1n && r < n && s >= 1n && s < n;
}

export function isCanonicalLowSSignature(signature: Uint8Array, n: bigint, maxLowS: bigint): boolean {
  if (signature.length !== 64) return false;
  const r = bytesToBigIntBE(signature.subarray(0, 32));
  const s = bytesToBigIntBE(signature.subarray(32, 64));
  return r >= 1n && r < n && s >= 1n && s <= maxLowS;
}

function randomScalarInRange(n: bigint, randomBytes: (length: number) => Uint8Array): Uint8Array {
  for (;;) {
    const candidate = randomBytes(32);
    const scalar = bytesToBigIntBE(candidate);
    if (scalar >= 1n && scalar < n) return candidate;
  }
}

// ---------------------------------------------------------------------------
// Strict Ed25519 verification (matches ed25519-dalek `verify_strict`, which is
// what Aptos validators use). Applied identically by every provider so that
// `verifySignature` returns the same answer on Node.js, Bun, browsers
// and React Native:
//   - `S` must be canonical (`S < L`),
//   - `A` and `R` must be canonical point encodings (`y < p`, and no `x = 0`
//     point with the sign bit set),
//   - `A` and `R` must not be small-order points,
//   - the cofactorless equation `[S]B = R + [k]A` must hold.
// ---------------------------------------------------------------------------

/** Order `L` of the Ed25519 prime-order subgroup. */
const ED25519_L = 0x1000000000000000000000000000000014def9dea2f79cd65812631a5cf5d3edn;

/**
 * Canonical encodings of the eight small-order points of edwards25519 (the
 * curve's torsion subgroup). Once non-canonical encodings are rejected, these
 * are the only encodings of small-order points.
 */
export const ED25519_SMALL_ORDER_ENCODINGS: readonly string[] = [
  "0100000000000000000000000000000000000000000000000000000000000000", // identity (order 1)
  "ecffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff7f", // order 2
  "0000000000000000000000000000000000000000000000000000000000000000", // order 4
  "0000000000000000000000000000000000000000000000000000000000000080", // order 4
  "c7176a703d4dd84fba3c0b760d10670f2a2053fa2c39ccc64ec7fd7792ac037a", // order 8
  "c7176a703d4dd84fba3c0b760d10670f2a2053fa2c39ccc64ec7fd7792ac03fa", // order 8
  "26e8958fc2b227b045c3f489f2ef98f0d5dfac05d3c63339b13802886d53fc05", // order 8
  "26e8958fc2b227b045c3f489f2ef98f0d5dfac05d3c63339b13802886d53fc85", // order 8
];

const ED25519_SMALL_ORDER_SET = new Set(ED25519_SMALL_ORDER_ENCODINGS);

function toHex(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i += 1) out += bytes[i].toString(16).padStart(2, "0");
  return out;
}

function bytesToBigIntLE(bytes: Uint8Array): bigint {
  let result = 0n;
  for (let i = bytes.length - 1; i >= 0; i -= 1) {
    result = (result << 8n) | BigInt(bytes[i]);
  }
  return result;
}

/**
 * Returns `true` if `encoding` is the canonical encoding of an Ed25519 point
 * that is not of small order. Does not check that the point is on the curve
 * (verification fails for off-curve points anyway).
 */
export function isStrictEd25519PointEncoding(encoding: Uint8Array): boolean {
  if (encoding.length !== 32) return false;
  // y must be < p = 2^255 - 19, i.e. not in [p, 2^255).
  const last = encoding[31] & 0x7f;
  let yIsAtLeastP = last === 0x7f && encoding[0] >= 0xed;
  for (let i = 1; yIsAtLeastP && i < 31; i += 1) {
    if (encoding[i] !== 0xff) yIsAtLeastP = false;
  }
  if (yIsAtLeastP) return false;
  // x = 0 only for y = 1 and y = p - 1; with the sign bit set those are non-canonical.
  if ((encoding[31] & 0x80) !== 0) {
    const y = bytesToBigIntLE(encoding.subarray(0, 32)) & ((1n << 255n) - 1n);
    if (y === 1n || y === (1n << 255n) - 20n) return false;
  }
  return !ED25519_SMALL_ORDER_SET.has(toHex(encoding));
}

/**
 * Structural (encoding-level) checks shared by every Ed25519 provider before
 * the curve equation is evaluated. See the block comment above.
 */
export function passesStrictEd25519Checks(signature: Uint8Array, publicKey: Uint8Array): boolean {
  if (signature.length !== 64 || publicKey.length !== 32) return false;
  if (bytesToBigIntLE(signature.subarray(32, 64)) >= ED25519_L) return false;
  return isStrictEd25519PointEncoding(publicKey) && isStrictEd25519PointEncoding(signature.subarray(0, 32));
}

/**
 * Cofactorless Ed25519 verification with `@noble/curves` (noble's own
 * `ed25519.verify` always uses the cofactored equation, which accepts
 * mixed-order `R` / `A` that OpenSSL and the Aptos node reject).
 */
function verifyEd25519Noble(signature: Uint8Array, message: Uint8Array, publicKey: Uint8Array): boolean {
  if (!passesStrictEd25519Checks(signature, publicKey)) return false;
  try {
    const { Point } = ed25519;
    const rBytes = signature.subarray(0, 32);
    const A = Point.fromBytes(publicKey, false);
    const R = Point.fromBytes(rBytes, false);
    const S = bytesToBigIntLE(signature.subarray(32, 64));
    const k = bytesToBigIntLE(sha512(concatBytes(rBytes, publicKey, message))) % ED25519_L;
    // [S]B - [k]A == R  (exact point equality, no cofactor clearing)
    return Point.BASE.multiplyUnsafe(S).subtract(A.multiplyUnsafe(k)).equals(R);
  } catch {
    return false;
  }
}

/**
 * Input checks shared by every ECDSA provider so they agree on malformed input:
 * a 64-byte canonical low-S `r || s` signature and a 65-byte uncompressed
 * (`0x04 || X || Y`) public key. Anything else verifies as `false`.
 */
function isWellFormedEcdsaInput(signature: Uint8Array, publicKey: Uint8Array, n: bigint, maxLowS: bigint): boolean {
  return publicKey.length === 65 && publicKey[0] === 0x04 && isCanonicalLowSSignature(signature, n, maxLowS);
}

/** Runs a noble verification, mapping thrown errors (invalid points etc.) to `false`. */
function nobleVerifies(verify: () => boolean): boolean {
  try {
    return verify();
  } catch {
    return false;
  }
}

export interface Ed25519Provider {
  randomSecretKey(): Uint8Array;
  getPublicKey(privateKey: Uint8Array): Uint8Array;
  sign(message: Uint8Array, privateKey: Uint8Array): Uint8Array;
  verify(signature: Uint8Array, message: Uint8Array, publicKey: Uint8Array): boolean;
}

export interface EcdsaCurveProvider {
  randomSecretKey(): Uint8Array;
  getPublicKey(privateKey: Uint8Array): Uint8Array;
  decompressPublicKey(compressed: Uint8Array): Uint8Array;
  signSha3(message: Uint8Array, privateKey: Uint8Array): Uint8Array;
  verifySha3(signature: Uint8Array, message: Uint8Array, publicKey: Uint8Array): boolean;
  /** ECDSA verification over SHA-256 of `message` (used by WebAuthn assertions). Same low-S rules as `verifySha3`. */
  verifySha256(signature: Uint8Array, message: Uint8Array, publicKey: Uint8Array): boolean;
}

export interface CryptoProvider {
  readonly name: string;
  sha3_256(data: Uint8Array): Uint8Array;
  sha3_256Chunks(chunks: readonly Uint8Array[]): Uint8Array;
  sha256(data: Uint8Array): Uint8Array;
  sha512(data: Uint8Array): Uint8Array;
  hmacSha512(key: Uint8Array, data: Uint8Array): Uint8Array;
  hkdfSha256(ikm: Uint8Array, salt: Uint8Array, info: Uint8Array, length: number): Uint8Array;
  hkdfSha512(ikm: Uint8Array, salt: Uint8Array, info: Uint8Array, length: number): Uint8Array;
  pbkdf2Sha512(password: string, salt: string, iterations: number, keyLength: number): Uint8Array;
  aes128GcmEncrypt(key: Uint8Array, nonce: Uint8Array, plaintext: Uint8Array): Uint8Array;
  randomBytes(length: number): Uint8Array;
  clearKeyHandle?(keyBytes: Uint8Array): void;
  ed25519: Ed25519Provider;
  secp256k1: EcdsaCurveProvider;
  secp256r1: EcdsaCurveProvider;
}

// Minimal structural typing for `node:crypto` so this module never references
// `node:crypto` or global `Buffer` in imports or emitted `.d.ts` files.
interface NodeKeyObject {
  export(options: { format: string; type?: string }): Uint8Array;
}

export interface NodeCryptoLike {
  createHash(algorithm: string): NodeHashLike;
  createHmac(algorithm: string, key: Uint8Array): NodeHashLike;
  hkdfSync?(digest: string, ikm: Uint8Array, salt: Uint8Array, info: Uint8Array, keylen: number): ArrayBuffer;
  pbkdf2Sync?(password: string, salt: string, iterations: number, keylen: number, digest: string): Uint8Array;
  createCipheriv(
    algorithm: string,
    key: Uint8Array,
    iv: Uint8Array,
  ): { update(data: Uint8Array): Uint8Array; final(): Uint8Array; getAuthTag(): Uint8Array };
  randomBytes(size: number): Uint8Array;
  createPrivateKey(input: { key: Uint8Array; format: string; type?: string }): NodeKeyObject;
  createPublicKey(input: NodeKeyObject | { key: Uint8Array; format: string; type?: string }): NodeKeyObject;
  createECDH(curveName: string): {
    setPrivateKey(key: Uint8Array): void;
    getPublicKey(encoding?: undefined, format?: "compressed" | "uncompressed"): Uint8Array;
  };
  ECDH: {
    convertKey(
      key: Uint8Array,
      curve: string,
      inputEncoding?: undefined,
      outputEncoding?: undefined,
      format?: "compressed" | "uncompressed",
    ): Uint8Array;
  };
  sign(
    algorithm: string | null,
    data: Uint8Array,
    key: NodeKeyObject | { key: NodeKeyObject; dsaEncoding: string },
  ): Uint8Array;
  verify(
    algorithm: string | null,
    data: Uint8Array,
    key: NodeKeyObject | { key: NodeKeyObject; dsaEncoding: string },
    signature: Uint8Array,
  ): boolean;
}

// Static ASN.1 DER key prefixes (work across Node 22+ and Bun).
const ED25519_PKCS8_PREFIX = new Uint8Array([
  0x30, 0x2e, 0x02, 0x01, 0x00, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70, 0x04, 0x22, 0x04, 0x20,
]);
const ED25519_SPKI_PREFIX = new Uint8Array([0x30, 0x2a, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70, 0x03, 0x21, 0x00]);

const SECP256K1_SEC1_PREFIX = new Uint8Array([0x30, 0x2e, 0x02, 0x01, 0x01, 0x04, 0x20]);
const SECP256K1_SEC1_SUFFIX = new Uint8Array([0xa0, 0x07, 0x06, 0x05, 0x2b, 0x81, 0x04, 0x00, 0x0a]);
const SECP256K1_SPKI_PREFIX = new Uint8Array([
  0x30, 0x56, 0x30, 0x10, 0x06, 0x07, 0x2a, 0x86, 0x48, 0xce, 0x3d, 0x02, 0x01, 0x06, 0x05, 0x2b, 0x81, 0x04, 0x00,
  0x0a, 0x03, 0x42, 0x00,
]);

const P256_SEC1_PREFIX = new Uint8Array([0x30, 0x31, 0x02, 0x01, 0x01, 0x04, 0x20]);
const P256_SEC1_SUFFIX = new Uint8Array([0xa0, 0x0a, 0x06, 0x08, 0x2a, 0x86, 0x48, 0xce, 0x3d, 0x03, 0x01, 0x07]);
const P256_SPKI_PREFIX = new Uint8Array([
  0x30, 0x59, 0x30, 0x13, 0x06, 0x07, 0x2a, 0x86, 0x48, 0xce, 0x3d, 0x02, 0x01, 0x06, 0x08, 0x2a, 0x86, 0x48, 0xce,
  0x3d, 0x03, 0x01, 0x07, 0x03, 0x42, 0x00,
]);

function concatBytes(a: Uint8Array, b: Uint8Array, c?: Uint8Array): Uint8Array {
  const out = new Uint8Array(a.length + b.length + (c ? c.length : 0));
  out.set(a, 0);
  out.set(b, a.length);
  if (c) out.set(c, a.length + b.length);
  return out;
}

function importEd25519PrivateKey(nc: NodeCryptoLike, privateKey: Uint8Array): NodeKeyObject {
  const der = concatBytes(ED25519_PKCS8_PREFIX, privateKey);
  try {
    return nc.createPrivateKey({ key: der, format: "der", type: "pkcs8" });
  } finally {
    der.fill(0);
  }
}

/**
 * Deno is not a supported runtime, but this guard keeps the SDK from crashing it outright:
 * Deno < 2.9 (e.g. Deno 2.6.8 on Linux ARM64) panics in Rust during
 * `createECDH("secp256k1")`, terminating the process before a JS `try/catch`
 * can activate the noble fallback. Skip native secp256k1 probing on affected
 * Deno versions so they fall back directly to `@noble/curves`.
 */
export function isSecp256k1NativeUnsafeRuntime(denoVersion?: string): boolean {
  const version = denoVersion ?? (globalThis as { Deno?: { version?: { deno?: string } } }).Deno?.version?.deno;
  if (typeof version !== "string") return false;
  const match = /^(\d+)\.(\d+)/.exec(version);
  if (!match) return true;
  const major = Number(match[1]);
  const minor = Number(match[2]);
  return major < 2 || (major === 2 && minor < 9);
}

export function createNobleCrypto(): CryptoProvider {
  return {
    name: "noble",
    sha3_256: (data) => sha3_256(data),
    sha3_256Chunks(chunks) {
      const h = sha3_256.create();
      for (const chunk of chunks) h.update(chunk);
      return h.digest();
    },
    sha256: (data) => sha256(data),
    sha512: (data) => sha512(data),
    hmacSha512: (key, data) => hmac.create(sha512, key).update(data).digest(),
    hkdfSha256: (ikm, salt, info, length) => hkdf(sha256, ikm, salt, info, length),
    hkdfSha512: (ikm, salt, info, length) => hkdf(sha512, ikm, salt, info, length),
    pbkdf2Sha512: (password, salt, iterations, keyLength) =>
      pbkdf2(sha512, TEXT_ENCODER.encode(password), TEXT_ENCODER.encode(salt), { c: iterations, dkLen: keyLength }),
    aes128GcmEncrypt: (key, nonce, plaintext) => gcm(key, nonce).encrypt(plaintext),
    randomBytes(length) {
      const bytes = new Uint8Array(length);
      globalThis.crypto.getRandomValues(bytes);
      return bytes;
    },
    ed25519: {
      randomSecretKey: () => ed25519.utils.randomSecretKey(),
      getPublicKey: (privateKey) => ed25519.getPublicKey(privateKey),
      sign: (message, privateKey) => ed25519.sign(message, privateKey),
      verify: verifyEd25519Noble,
    },
    secp256k1: {
      randomSecretKey: () => secp256k1.utils.randomSecretKey(),
      getPublicKey: (privateKey) => secp256k1.getPublicKey(privateKey, false),
      decompressPublicKey: (compressed) => secp256k1.Point.fromBytes(compressed).toBytes(false),
      signSha3: (message, privateKey) => secp256k1.sign(sha3_256(message), privateKey, { lowS: true, prehash: false }),
      verifySha3: (signature, message, publicKey) =>
        isWellFormedEcdsaInput(signature, publicKey, SECP256K1_N, SECP256K1_HALF_N) &&
        nobleVerifies(() => secp256k1.verify(signature, sha3_256(message), publicKey, { lowS: true, prehash: false })),
      verifySha256: (signature, message, publicKey) =>
        isWellFormedEcdsaInput(signature, publicKey, SECP256K1_N, SECP256K1_HALF_N) &&
        nobleVerifies(() => secp256k1.verify(signature, sha256(message), publicKey, { lowS: true, prehash: false })),
    },
    secp256r1: {
      randomSecretKey: () => p256.utils.randomSecretKey(),
      getPublicKey: (privateKey) => p256.getPublicKey(privateKey, false),
      decompressPublicKey: (compressed) => p256.Point.fromBytes(compressed).toBytes(false),
      signSha3: (message, privateKey) => p256.sign(sha3_256(message), privateKey, { prehash: false }),
      verifySha3: (signature, message, publicKey) =>
        isWellFormedEcdsaInput(signature, publicKey, SECP256R1_N, SECP256R1_MAX_LOW_S) &&
        nobleVerifies(() => p256.verify(signature, sha3_256(message), publicKey, { prehash: false, lowS: true })),
      verifySha256: (signature, message, publicKey) =>
        isWellFormedEcdsaInput(signature, publicKey, SECP256R1_N, SECP256R1_MAX_LOW_S) &&
        nobleVerifies(() => p256.verify(signature, sha256(message), publicKey, { prehash: false, lowS: true })),
    },
  };
}

function probeHash(nc: NodeCryptoLike, algorithm: string, expectedLength: number): boolean {
  try {
    return (
      typeof nc.createHash === "function" &&
      nc.createHash(algorithm).update(new Uint8Array(0)).digest().length === expectedLength
    );
  } catch {
    return false;
  }
}

function probeHmacSha512(nc: NodeCryptoLike): boolean {
  try {
    return (
      typeof nc.createHmac === "function" &&
      nc.createHmac("sha512", new Uint8Array(1)).update(new Uint8Array(0)).digest().length === 64
    );
  } catch {
    return false;
  }
}

function probeHkdf(nc: NodeCryptoLike, digest: "sha256" | "sha512"): boolean {
  try {
    return (
      typeof nc.hkdfSync === "function" &&
      nc.hkdfSync(digest, new Uint8Array(1), new Uint8Array(0), new Uint8Array(0), 32).byteLength === 32
    );
  } catch {
    return false;
  }
}

function probePbkdf2Sha512(nc: NodeCryptoLike): boolean {
  try {
    return typeof nc.pbkdf2Sync === "function" && nc.pbkdf2Sync("a", "b", 1, 32, "sha512").length === 32;
  } catch {
    return false;
  }
}

function probeRandomBytes(nc: NodeCryptoLike): boolean {
  try {
    return typeof nc.randomBytes === "function" && nc.randomBytes(16).length === 16;
  } catch {
    return false;
  }
}

function nativeAes128GcmEncrypt(
  nc: NodeCryptoLike,
  key: Uint8Array,
  nonce: Uint8Array,
  plaintext: Uint8Array,
): Uint8Array {
  const cipher = nc.createCipheriv("aes-128-gcm", key, nonce);
  const part1 = cipher.update(plaintext);
  const part2 = cipher.final();
  const tag = cipher.getAuthTag();
  return concatBytes(part1, part2, tag);
}

function probeAes128Gcm(nc: NodeCryptoLike, fallback: CryptoProvider): boolean {
  try {
    const key = new Uint8Array(16).fill(1);
    const nonce = new Uint8Array(12).fill(2);
    const plaintext = new Uint8Array([1, 2, 3]);
    const actual = nativeAes128GcmEncrypt(nc, key, nonce, plaintext);
    const expected = fallback.aes128GcmEncrypt(key, nonce, plaintext);
    return actual.length === expected.length && actual.every((byte, i) => byte === expected[i]);
  } catch {
    return false;
  }
}

function probeEd25519(nc: NodeCryptoLike): boolean {
  try {
    const seed = new Uint8Array(32).fill(1);
    const priv = nc.createPrivateKey({ key: concatBytes(ED25519_PKCS8_PREFIX, seed), format: "der", type: "pkcs8" });
    const pubSpki = nc.createPublicKey(priv).export({ format: "der", type: "spki" });
    const pubRaw = pubSpki.subarray(ED25519_SPKI_PREFIX.length);
    const pub = nc.createPublicKey({ key: concatBytes(ED25519_SPKI_PREFIX, pubRaw), format: "der", type: "spki" });
    const sig = nc.sign(null, seed, priv);
    return pubRaw.length === 32 && sig.length === 64 && nc.verify(null, seed, pub, sig);
  } catch {
    return false;
  }
}

function probeEcdsaSha3(
  nc: NodeCryptoLike,
  curveName: "secp256k1" | "prime256v1",
  sec1Prefix: Uint8Array,
  sec1Suffix: Uint8Array,
  spkiPrefix: Uint8Array,
): boolean {
  try {
    const key = new Uint8Array(32);
    key[31] = 1;
    const ecdh = nc.createECDH(curveName);
    ecdh.setPrivateKey(key);
    const pubRaw = ecdh.getPublicKey();
    const priv = nc.createPrivateKey({ key: concatBytes(sec1Prefix, key, sec1Suffix), format: "der", type: "sec1" });
    const pub = nc.createPublicKey({ key: concatBytes(spkiPrefix, pubRaw), format: "der", type: "spki" });
    const sigSha3 = nc.sign("sha3-256", key, { key: priv, dsaEncoding: "ieee-p1363" });
    const sigSha256 = nc.sign("sha256", key, { key: priv, dsaEncoding: "ieee-p1363" });
    return (
      pubRaw.length === 65 &&
      sigSha3.length === 64 &&
      sigSha256.length === 64 &&
      nc.verify("sha3-256", key, { key: pub, dsaEncoding: "ieee-p1363" }, sigSha3) &&
      nc.verify("sha256", key, { key: pub, dsaEncoding: "ieee-p1363" }, sigSha256)
    );
  } catch {
    return false;
  }
}

/** Uncompressed generator points `0x04 || X || Y` (SEC 2 / FIPS 186-5). */
export const GENERATOR_UNCOMPRESSED_HEX = {
  secp256k1:
    "0479be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798" +
    "483ada7726a3c4655da4fbfc0e1108a8fd17b448a68554199c47d08ffb10d4b8",
  prime256v1:
    "046b17d1f2e12c4247f8bce6e563a440f277037d812deb33a0f4a13945d898c296" +
    "4fe342e2fe1a7f9b8ee7eb4a7c0f9e162bce33576b315ececbb6406837bf51f5",
} as const;

function hexToBytes(hex: string): Uint8Array {
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i += 1) out[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
}

/**
 * Probes `ECDH.convertKey` by actually decompressing the curve's generator `G`
 * and comparing with the known uncompressed point, so shims that expose
 * `convertKey` but throw "not implemented" (or return the wrong point) fall
 * back to noble instead of failing at use.
 */
function probeConvertKey(nc: NodeCryptoLike, curveName: "secp256k1" | "prime256v1"): boolean {
  try {
    if (typeof nc.ECDH?.convertKey !== "function") return false;
    const uncompressed = hexToBytes(GENERATOR_UNCOMPRESSED_HEX[curveName]);
    const compressed = new Uint8Array(33);
    compressed[0] = (uncompressed[64] & 1) === 0 ? 0x02 : 0x03;
    compressed.set(uncompressed.subarray(1, 33), 1);
    const actual = nc.ECDH.convertKey(compressed, curveName, undefined, undefined, "uncompressed");
    return actual.length === 65 && actual.every((byte, i) => byte === uncompressed[i]);
  } catch {
    return false;
  }
}

export function createNodeCrypto(nc: NodeCryptoLike, fallback: CryptoProvider): CryptoProvider {
  let sha3Supported: boolean | undefined;
  let sha256Supported: boolean | undefined;
  let sha512Supported: boolean | undefined;
  let hmacSha512Supported: boolean | undefined;
  let hkdfSha256Supported: boolean | undefined;
  let hkdfSha512Supported: boolean | undefined;
  let pbkdf2Supported: boolean | undefined;
  let aes128GcmSupported: boolean | undefined;
  let randomBytesSupported: boolean | undefined;
  const privHandleCache = new WeakMap<Uint8Array, NodeKeyObject>();

  let ed25519Supported: boolean | undefined;
  let secp256k1Supported: boolean | undefined;
  let secp256r1Supported: boolean | undefined;

  const getCachedPrivateKey = (bytes: Uint8Array, create: () => NodeKeyObject): NodeKeyObject => {
    let handle = privHandleCache.get(bytes);
    if (!handle) {
      handle = create();
      privHandleCache.set(bytes, handle);
    }
    return handle;
  };

  const randomBytes = (length: number): Uint8Array => {
    randomBytesSupported ??= probeRandomBytes(nc);
    if (!randomBytesSupported) return fallback.randomBytes(length);
    return toPlainUint8Array(nc.randomBytes(length));
  };

  function makeEcdsaCurve(
    curveName: "secp256k1" | "prime256v1",
    curveN: bigint,
    curveMaxLowS: bigint,
    spkiPrefix: Uint8Array,
    fallbackCurve: EcdsaCurveProvider,
    isSupported: () => boolean,
  ): EcdsaCurveProvider {
    let convertKeySupported: boolean | undefined;
    return {
      randomSecretKey: () => randomScalarInRange(curveN, randomBytes),
      getPublicKey(privateKey) {
        if (!isSupported()) return fallbackCurve.getPublicKey(privateKey);
        const ecdh = nc.createECDH(curveName);
        ecdh.setPrivateKey(privateKey);
        return toPlainUint8Array(ecdh.getPublicKey());
      },
      decompressPublicKey(compressed) {
        // isSupported() first: it gates runtimes where touching native ECDH is unsafe (Deno < 2.9).
        if (!isSupported()) return fallbackCurve.decompressPublicKey(compressed);
        convertKeySupported ??= probeConvertKey(nc, curveName);
        if (!convertKeySupported) return fallbackCurve.decompressPublicKey(compressed);
        return toPlainUint8Array(nc.ECDH.convertKey(compressed, curveName, undefined, undefined, "uncompressed"));
      },
      // Signing stays on @noble/curves: node:crypto ECDSA always uses a random
      // nonce, while the SDK guarantees deterministic RFC 6979 signatures on
      // every runtime. Key derivation and verification are native.
      signSha3: (message, privateKey) => fallbackCurve.signSha3(message, privateKey),
      verifySha3(signature, message, publicKey) {
        if (!isSupported()) return fallbackCurve.verifySha3(signature, message, publicKey);
        return nativeVerify("sha3-256", signature, message, publicKey);
      },
      verifySha256(signature, message, publicKey) {
        if (!isSupported()) return fallbackCurve.verifySha256(signature, message, publicKey);
        return nativeVerify("sha256", signature, message, publicKey);
      },
    };

    function nativeVerify(
      digest: "sha3-256" | "sha256",
      signature: Uint8Array,
      message: Uint8Array,
      publicKey: Uint8Array,
    ): boolean {
      // OpenSSL accepts high-S signatures; enforce Aptos canonical low-S first.
      if (!isWellFormedEcdsaInput(signature, publicKey, curveN, curveMaxLowS)) return false;
      try {
        const pub = nc.createPublicKey({ key: concatBytes(spkiPrefix, publicKey), format: "der", type: "spki" });
        return nc.verify(digest, message, { key: pub, dsaEncoding: "ieee-p1363" }, signature);
      } catch {
        return false;
      }
    }
  }

  return {
    name: "node",
    sha3_256(data) {
      sha3Supported ??= probeHash(nc, "sha3-256", 32);
      if (!sha3Supported) return fallback.sha3_256(data);
      return toPlainUint8Array(nc.createHash("sha3-256").update(data).digest());
    },
    sha3_256Chunks(chunks) {
      sha3Supported ??= probeHash(nc, "sha3-256", 32);
      if (!sha3Supported) return fallback.sha3_256Chunks(chunks);
      const h = nc.createHash("sha3-256");
      for (const chunk of chunks) h.update(chunk);
      return toPlainUint8Array(h.digest());
    },
    sha256(data) {
      sha256Supported ??= probeHash(nc, "sha256", 32);
      if (!sha256Supported) return fallback.sha256(data);
      return toPlainUint8Array(nc.createHash("sha256").update(data).digest());
    },
    sha512(data) {
      sha512Supported ??= probeHash(nc, "sha512", 64);
      if (!sha512Supported) return fallback.sha512(data);
      return toPlainUint8Array(nc.createHash("sha512").update(data).digest());
    },
    hmacSha512(key, data) {
      hmacSha512Supported ??= probeHmacSha512(nc);
      if (!hmacSha512Supported) return fallback.hmacSha512(key, data);
      return toPlainUint8Array(nc.createHmac("sha512", key).update(data).digest());
    },
    hkdfSha256(ikm, salt, info, length) {
      hkdfSha256Supported ??= probeHkdf(nc, "sha256");
      if (!hkdfSha256Supported || !nc.hkdfSync) return fallback.hkdfSha256(ikm, salt, info, length);
      return toPlainUint8Array(nc.hkdfSync("sha256", ikm, salt, info, length));
    },
    hkdfSha512(ikm, salt, info, length) {
      hkdfSha512Supported ??= probeHkdf(nc, "sha512");
      if (!hkdfSha512Supported || !nc.hkdfSync) return fallback.hkdfSha512(ikm, salt, info, length);
      return toPlainUint8Array(nc.hkdfSync("sha512", ikm, salt, info, length));
    },
    pbkdf2Sha512(password, salt, iterations, keyLength) {
      pbkdf2Supported ??= probePbkdf2Sha512(nc);
      if (!pbkdf2Supported || !nc.pbkdf2Sync) return fallback.pbkdf2Sha512(password, salt, iterations, keyLength);
      return toPlainUint8Array(nc.pbkdf2Sync(password, salt, iterations, keyLength, "sha512"));
    },
    aes128GcmEncrypt(key, nonce, plaintext) {
      // Probed like every other primitive: partial node:crypto implementations
      // (e.g. edge runtimes with Node compatibility shims) may lack AES-GCM.
      aes128GcmSupported ??= probeAes128Gcm(nc, fallback);
      if (!aes128GcmSupported) return fallback.aes128GcmEncrypt(key, nonce, plaintext);
      return nativeAes128GcmEncrypt(nc, key, nonce, plaintext);
    },
    randomBytes,
    clearKeyHandle(keyBytes) {
      privHandleCache.delete(keyBytes);
    },
    ed25519: {
      randomSecretKey: () => randomBytes(32),
      getPublicKey(privateKey) {
        ed25519Supported ??= probeEd25519(nc);
        if (!ed25519Supported) return fallback.ed25519.getPublicKey(privateKey);
        const priv = getCachedPrivateKey(privateKey, () => importEd25519PrivateKey(nc, privateKey));
        const spki = nc.createPublicKey(priv).export({ format: "der", type: "spki" });
        return toPlainUint8Array(spki.subarray(ED25519_SPKI_PREFIX.length));
      },
      sign(message, privateKey) {
        ed25519Supported ??= probeEd25519(nc);
        if (!ed25519Supported) return fallback.ed25519.sign(message, privateKey);
        const priv = getCachedPrivateKey(privateKey, () => importEd25519PrivateKey(nc, privateKey));
        return toPlainUint8Array(nc.sign(null, message, priv));
      },
      verify(signature, message, publicKey) {
        ed25519Supported ??= probeEd25519(nc);
        if (!ed25519Supported) return fallback.ed25519.verify(signature, message, publicKey);
        // OpenSSL is cofactorless and rejects S >= L, but accepts small-order A / R.
        if (!passesStrictEd25519Checks(signature, publicKey)) return false;
        try {
          const pub = nc.createPublicKey({
            key: concatBytes(ED25519_SPKI_PREFIX, publicKey),
            format: "der",
            type: "spki",
          });
          return nc.verify(null, message, pub, signature);
        } catch {
          return false;
        }
      },
    },
    secp256k1: makeEcdsaCurve(
      "secp256k1",
      SECP256K1_N,
      SECP256K1_HALF_N,
      SECP256K1_SPKI_PREFIX,
      fallback.secp256k1,
      () => {
        secp256k1Supported ??=
          !isSecp256k1NativeUnsafeRuntime() &&
          probeEcdsaSha3(nc, "secp256k1", SECP256K1_SEC1_PREFIX, SECP256K1_SEC1_SUFFIX, SECP256K1_SPKI_PREFIX);
        return secp256k1Supported;
      },
    ),
    secp256r1: makeEcdsaCurve(
      "prime256v1",
      SECP256R1_N,
      SECP256R1_MAX_LOW_S,
      P256_SPKI_PREFIX,
      fallback.secp256r1,
      () => {
        secp256r1Supported ??= probeEcdsaSha3(nc, "prime256v1", P256_SEC1_PREFIX, P256_SEC1_SUFFIX, P256_SPKI_PREFIX);
        return secp256r1Supported;
      },
    ),
  };
}

const nobleCrypto = createNobleCrypto();
const nodeCryptoModule = tryGetNodeCrypto<NodeCryptoLike>();

/**
 * Active core cryptography provider: native `node:crypto` (with per-primitive
 * fallback to `@noble/*`) on Node.js >= 22 and Bun, or `@noble/*` in
 * browsers and React Native.
 */
export const nativeCrypto: CryptoProvider = nodeCryptoModule
  ? createNodeCrypto(nodeCryptoModule, nobleCrypto)
  : nobleCrypto;
