// Copyright © Aptos Foundation
// SPDX-License-Identifier: Apache-2.0

/**
 * Cryptographic backend interface for core SDK primitives.
 *
 * Node.js, Bun, and Deno use `node:crypto` (OpenSSL / BoringSSL / Rust-backed
 * native implementations) with per-primitive capability probing, while browsers
 * and other environments fall back to `@noble/*` for synchronous paths and
 * `globalThis.crypto.subtle` for asynchronous paths.
 *
 * Custom runtimes (for example React Native with `react-native-quick-crypto`)
 * can override any subset of primitives via {@link setCryptoProvider}.
 */
export interface Ed25519Backend {
  randomSecretKey(): Uint8Array;
  getPublicKey(privateKey: Uint8Array, keyHandle?: unknown): Uint8Array;
  sign(message: Uint8Array, privateKey: Uint8Array, keyHandle?: unknown): Uint8Array;
  verify(signature: Uint8Array, message: Uint8Array, publicKey: Uint8Array, keyHandle?: unknown): boolean;
  /** Optional per-instance native key handle constructors (dropped on `clear()`). */
  createPrivateKeyHandle?(privateKey: Uint8Array): unknown;
  createPublicKeyHandle?(publicKey: Uint8Array): unknown;
  /** Optional native async verification (e.g. browser `crypto.subtle`). */
  verifyAsync?(signature: Uint8Array, message: Uint8Array, publicKey: Uint8Array): Promise<boolean>;
  /** Optional native async ephemeral Ed25519 signer (e.g. browser `crypto.subtle`). */
  createEphemeralSignerAsync?(): Promise<{ publicKey: Uint8Array; sign(message: Uint8Array): Promise<Uint8Array> }>;
}

export interface EcdsaCurveBackend {
  randomSecretKey(): Uint8Array;
  /** Returns 65-byte uncompressed public key (`0x04 || X || Y`). */
  getPublicKey(privateKey: Uint8Array, keyHandle?: unknown): Uint8Array;
  /** Converts a 33-byte compressed SEC1 point to a 65-byte uncompressed point. */
  decompressPublicKey(compressed: Uint8Array): Uint8Array;
  /**
   * Hashes `message` with SHA3-256 and produces a canonical low-S 64-byte
   * IEEE-P1363 (`r || s`) ECDSA signature.
   */
  signSha3(message: Uint8Array, privateKey: Uint8Array, keyHandle?: unknown): Uint8Array;
  /**
   * Hashes `message` with SHA3-256 and verifies a canonical low-S 64-byte
   * IEEE-P1363 (`r || s`) ECDSA signature. High-S signatures MUST be rejected.
   */
  verifySha3(signature: Uint8Array, message: Uint8Array, publicKey: Uint8Array, keyHandle?: unknown): boolean;
  createPrivateKeyHandle?(privateKey: Uint8Array): unknown;
  createPublicKeyHandle?(publicKey: Uint8Array): unknown;
}

export interface Secp256k1Backend extends EcdsaCurveBackend {
  /** Derives a 32-byte private key along a BIP-32/BIP-44 path from a master seed. */
  deriveBip32PrivateKey(path: string, seed: Uint8Array): Uint8Array;
}

export interface CoreCryptoBackend {
  readonly name: string;

  sha3_256(data: Uint8Array): Uint8Array;
  sha3_256Chunks(chunks: readonly Uint8Array[]): Uint8Array;
  sha256(data: Uint8Array): Uint8Array;
  sha512(data: Uint8Array): Uint8Array;
  hmacSha512(key: Uint8Array, data: Uint8Array): Uint8Array;
  hkdfSha256(ikm: Uint8Array, salt: Uint8Array, info: Uint8Array, length: number): Uint8Array;
  pbkdf2Sha512(password: string, salt: string, iterations: number, keyLength: number): Uint8Array;

  /**
   * Encrypts `plaintext` with AES-128-GCM using a 16-byte key and 12-byte nonce,
   * returning `ciphertext || 16-byte authTag`.
   */
  aes128GcmEncrypt(key: Uint8Array, nonce: Uint8Array, plaintext: Uint8Array): Uint8Array;

  randomBytes(length: number): Uint8Array;
  bytesToHex(bytes: Uint8Array): string;
  hexToBytes(hex: string): Uint8Array;

  ed25519: Ed25519Backend;
  secp256k1: Secp256k1Backend;
  secp256r1: EcdsaCurveBackend;

  /** Optional native async helpers (used on already-async paths like `encryptPayload`). */
  hkdfSha256Async?(ikm: Uint8Array, salt: Uint8Array, info: Uint8Array, length: number): Promise<Uint8Array>;
  aes128GcmEncryptAsync?(key: Uint8Array, nonce: Uint8Array, plaintext: Uint8Array): Promise<Uint8Array>;
}

export interface SlhDsaSignOptions {
  /**
   * When `true`, forces FIPS 205 deterministic signing (`opt_rand = PK.seed`),
   * matching the Aptos node and cross-SDK test vectors byte-for-byte.
   *
   * When omitted or `false`, native runtimes with SLH-DSA support (Node 24.8+ /
   * OpenSSL 3.5+ / Bun) use native hedged FIPS 205 signing (~50x faster and
   * valid on-chain), while runtimes falling back to `@noble/post-quantum` sign
   * deterministically.
   */
  deterministic?: boolean;
}

export interface SlhDsaBackend {
  readonly name: string;
  /** Expands 48-byte three-seeds (`SK.seed || SK.prf || PK.seed`) into 64-byte FIPS 205 secret key. */
  expandSeedToSecretKey(threeSeeds: Uint8Array): Uint8Array;
  /** Extracts the 32-byte public key (`PK.seed || PK.root`) from the 64-byte secret key. */
  getPublicKey(secretKey: Uint8Array): Uint8Array;
  /** Signs `message` with the 64-byte secret key, producing a 7,856-byte pure FIPS 205 signature. */
  sign(message: Uint8Array, secretKey: Uint8Array, options?: SlhDsaSignOptions, keyHandle?: unknown): Uint8Array;
  /** Verifies a 7,856-byte pure FIPS 205 signature against the 32-byte public key. */
  verify(signature: Uint8Array, message: Uint8Array, publicKey: Uint8Array, keyHandle?: unknown): boolean;
  /** Optional native key handle constructors (dropped on `clear()`). */
  createPrivateKeyHandle?(secretKey: Uint8Array): unknown;
  createPublicKeyHandle?(publicKey: Uint8Array): unknown;
  /** Optional native async verification (e.g. Deno / future browser `crypto.subtle`). */
  verifyAsync?(signature: Uint8Array, message: Uint8Array, publicKey: Uint8Array): Promise<boolean>;
}
