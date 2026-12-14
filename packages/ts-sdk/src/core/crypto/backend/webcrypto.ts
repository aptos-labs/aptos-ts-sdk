// Copyright © Aptos Foundation
// SPDX-License-Identifier: Apache-2.0

/**
 * Native `globalThis.crypto.subtle` helpers with lazy per-algorithm capability
 * probing. Used on already-async SDK paths (`verifySignatureAsync`,
 * `encryptPayload`) so browsers, Deno, and edge runtimes execute natively when
 * possible and fall back cleanly to synchronous backends otherwise.
 */

// Minimal structural WebCrypto types so this module compiles under `lib: ["ES2022"]`
// without requiring DOM lib or leaking Node-specific types into emitted `.d.ts`.
interface MinimalCryptoKey {
  readonly type: string;
}

interface MinimalCryptoKeyPair {
  readonly publicKey: MinimalCryptoKey;
  readonly privateKey: MinimalCryptoKey;
}

interface MinimalSubtleCrypto {
  supports?: (operation: string, algorithm: string | { name: string }) => boolean;
  generateKey(
    algorithm: string | Record<string, unknown>,
    extractable: boolean,
    keyUsages: readonly string[],
  ): Promise<MinimalCryptoKeyPair | MinimalCryptoKey>;
  importKey(
    format: string,
    keyData: ArrayBuffer,
    algorithm: string | Record<string, unknown>,
    extractable: boolean,
    keyUsages: readonly string[],
  ): Promise<MinimalCryptoKey>;
  exportKey(format: string, key: MinimalCryptoKey): Promise<ArrayBuffer>;
  sign(algorithm: string | Record<string, unknown>, key: MinimalCryptoKey, data: ArrayBuffer): Promise<ArrayBuffer>;
  verify(
    algorithm: string | Record<string, unknown>,
    key: MinimalCryptoKey,
    signature: ArrayBuffer,
    data: ArrayBuffer,
  ): Promise<boolean>;
  encrypt(algorithm: Record<string, unknown>, key: MinimalCryptoKey, data: ArrayBuffer): Promise<ArrayBuffer>;
  deriveBits(algorithm: Record<string, unknown>, baseKey: MinimalCryptoKey, length: number): Promise<ArrayBuffer>;
}

function getSubtle(): MinimalSubtleCrypto | undefined {
  const g = globalThis as unknown as { crypto?: { subtle?: MinimalSubtleCrypto } };
  return g.crypto?.subtle;
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  if (bytes.buffer instanceof ArrayBuffer && bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength) {
    return bytes.buffer;
  }
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
}

let ed25519SubtleSupported: boolean | undefined;
let slhDsaSubtleSupported: boolean | undefined;
let aesGcmSubtleSupported: boolean | undefined;
let hkdfSubtleSupported: boolean | undefined;

async function probeEd25519Subtle(): Promise<boolean> {
  if (ed25519SubtleSupported !== undefined) return ed25519SubtleSupported;
  const subtle = getSubtle();
  if (!subtle) {
    ed25519SubtleSupported = false;
    return false;
  }
  try {
    if (typeof subtle.supports === "function") {
      ed25519SubtleSupported = Boolean(subtle.supports("verify", "Ed25519") && subtle.supports("sign", "Ed25519"));
      return ed25519SubtleSupported;
    }
    const pair = (await subtle.generateKey("Ed25519", true, ["sign", "verify"])) as MinimalCryptoKeyPair;
    const raw = await subtle.exportKey("raw", pair.publicKey);
    ed25519SubtleSupported = raw.byteLength === 32;
  } catch {
    ed25519SubtleSupported = false;
  }
  return ed25519SubtleSupported;
}

async function probeSlhDsaSubtle(): Promise<boolean> {
  if (slhDsaSubtleSupported !== undefined) return slhDsaSubtleSupported;
  const subtle = getSubtle();
  if (!subtle) {
    slhDsaSubtleSupported = false;
    return false;
  }
  try {
    if (typeof subtle.supports === "function") {
      slhDsaSubtleSupported = Boolean(subtle.supports("verify", "SLH-DSA-SHA2-128s"));
      return slhDsaSubtleSupported;
    }
    await subtle.importKey("raw", new Uint8Array(32).buffer, { name: "SLH-DSA-SHA2-128s" }, false, ["verify"]);
    slhDsaSubtleSupported = true;
  } catch {
    slhDsaSubtleSupported = false;
  }
  return slhDsaSubtleSupported;
}

/**
 * Verifies an Ed25519 signature via `crypto.subtle` if supported by the runtime.
 * Returns `undefined` when `crypto.subtle` Ed25519 is unavailable so callers can
 * fall back to their synchronous backend.
 */
export async function verifyEd25519WebCrypto(
  signature: Uint8Array,
  message: Uint8Array,
  publicKey: Uint8Array,
): Promise<boolean | undefined> {
  if (!(await probeEd25519Subtle())) return undefined;
  const subtle = getSubtle();
  if (!subtle) return undefined;
  try {
    const key = await subtle.importKey("raw", toArrayBuffer(publicKey), "Ed25519", false, ["verify"]);
    return await subtle.verify("Ed25519", key, toArrayBuffer(signature), toArrayBuffer(message));
  } catch {
    return false;
  }
}

/**
 * Generates an ephemeral Ed25519 key pair via `crypto.subtle` and returns its
 * raw 32-byte public key plus an async `sign` function backed by the private key.
 * Returns `undefined` when `crypto.subtle` Ed25519 is unavailable.
 */
export async function createEd25519EphemeralSignerWebCrypto(): Promise<
  { publicKey: Uint8Array; sign(message: Uint8Array): Promise<Uint8Array> } | undefined
> {
  if (!(await probeEd25519Subtle())) return undefined;
  const subtle = getSubtle();
  if (!subtle) return undefined;
  try {
    const pair = (await subtle.generateKey("Ed25519", true, ["sign", "verify"])) as MinimalCryptoKeyPair;
    const pubRaw = await subtle.exportKey("raw", pair.publicKey);
    return {
      publicKey: new Uint8Array(pubRaw),
      async sign(message: Uint8Array): Promise<Uint8Array> {
        const sigRaw = await subtle.sign("Ed25519", pair.privateKey, toArrayBuffer(message));
        return new Uint8Array(sigRaw);
      },
    };
  } catch {
    return undefined;
  }
}

/**
 * Verifies a pure FIPS 205 SLH-DSA-SHA2-128s signature via `crypto.subtle` when
 * the runtime supports the WICG Modern Algorithms SLH-DSA extension (e.g. Deno
 * or future browsers). Returns `undefined` when unsupported.
 */
export async function verifySlhDsaSha2128sWebCrypto(
  signature: Uint8Array,
  message: Uint8Array,
  publicKey: Uint8Array,
): Promise<boolean | undefined> {
  if (!(await probeSlhDsaSubtle())) return undefined;
  const subtle = getSubtle();
  if (!subtle) return undefined;
  try {
    const key = await subtle.importKey("raw", toArrayBuffer(publicKey), { name: "SLH-DSA-SHA2-128s" }, false, [
      "verify",
    ]);
    return await subtle.verify({ name: "SLH-DSA-SHA2-128s" }, key, toArrayBuffer(signature), toArrayBuffer(message));
  } catch {
    return false;
  }
}

/**
 * Encrypts with AES-128-GCM via `crypto.subtle` (`ciphertext || 16-byte tag`).
 * Returns `undefined` when `crypto.subtle` is unavailable.
 */
export async function aes128GcmEncryptWebCrypto(
  key: Uint8Array,
  nonce: Uint8Array,
  plaintext: Uint8Array,
): Promise<Uint8Array | undefined> {
  if (aesGcmSubtleSupported === false) return undefined;
  const subtle = getSubtle();
  if (!subtle) {
    aesGcmSubtleSupported = false;
    return undefined;
  }
  try {
    const cryptoKey = await subtle.importKey("raw", toArrayBuffer(key), { name: "AES-GCM" }, false, ["encrypt"]);
    const encrypted = await subtle.encrypt(
      { name: "AES-GCM", iv: toArrayBuffer(nonce), tagLength: 128 },
      cryptoKey,
      toArrayBuffer(plaintext),
    );
    aesGcmSubtleSupported = true;
    return new Uint8Array(encrypted);
  } catch {
    aesGcmSubtleSupported = false;
    return undefined;
  }
}

/**
 * Derives key bytes using HKDF-SHA256 via `crypto.subtle`.
 * Returns `undefined` when `crypto.subtle` is unavailable.
 */
export async function hkdfSha256WebCrypto(
  ikm: Uint8Array,
  salt: Uint8Array,
  info: Uint8Array,
  length: number,
): Promise<Uint8Array | undefined> {
  if (hkdfSubtleSupported === false) return undefined;
  const subtle = getSubtle();
  if (!subtle) {
    hkdfSubtleSupported = false;
    return undefined;
  }
  try {
    const baseKey = await subtle.importKey("raw", toArrayBuffer(ikm), "HKDF", false, ["deriveBits"]);
    const bits = await subtle.deriveBits(
      { name: "HKDF", hash: "SHA-256", salt: toArrayBuffer(salt), info: toArrayBuffer(info) },
      baseKey,
      length * 8,
    );
    hkdfSubtleSupported = true;
    return new Uint8Array(bits);
  } catch {
    hkdfSubtleSupported = false;
    return undefined;
  }
}
