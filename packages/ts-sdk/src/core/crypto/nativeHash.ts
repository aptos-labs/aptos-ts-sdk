// Copyright © Aptos Foundation
// SPDX-License-Identifier: Apache-2.0

import { sha3_256 as nobleSha3_256 } from "@noble/hashes/sha3.js";

/** Minimal structural typing for a `node:crypto` Hash / Hmac object. */
export interface NodeHashLike {
  update(data: Uint8Array): NodeHashLike;
  digest(): Uint8Array;
}

interface NodeHashCryptoLike {
  createHash(algorithm: string): NodeHashLike;
  randomBytes(size: number): Uint8Array;
}

export function toPlainUint8Array(buf: Uint8Array | ArrayBuffer): Uint8Array {
  const view = buf instanceof ArrayBuffer ? new Uint8Array(buf) : buf;
  const copy = new Uint8Array(view.byteLength);
  copy.set(view);
  return copy;
}

export function tryGetNodeCrypto<T = NodeHashCryptoLike>(): T | undefined {
  try {
    const proc = (globalThis as { process?: { getBuiltinModule?: (id: string) => unknown } }).process;
    if (typeof proc?.getBuiltinModule === "function") {
      const mod = proc.getBuiltinModule("node:crypto");
      if (mod && typeof mod === "object") {
        return mod as T;
      }
    }
  } catch {
    // Non-Node runtime (browser, React Native, edge worker without node:crypto).
  }
  return undefined;
}

const nodeHashCrypto = tryGetNodeCrypto<NodeHashCryptoLike>();
let sha3Supported: boolean | undefined;
let randomBytesSupported: boolean | undefined;

function hasNativeSha3(): boolean {
  if (!nodeHashCrypto) return false;
  if (sha3Supported === undefined) {
    try {
      sha3Supported =
        typeof nodeHashCrypto.createHash === "function" &&
        nodeHashCrypto.createHash("sha3-256").update(new Uint8Array(0)).digest().length === 32;
    } catch {
      sha3Supported = false;
    }
  }
  return sha3Supported;
}

/**
 * Computes SHA3-256 using native `node:crypto` where available, falling back
 * to `@noble/hashes/sha3.js`. Lives in its own module so hash-only consumers
 * (such as `generateSigningMessage`) do not pull in elliptic curves or ciphers.
 */
export function nativeSha3_256(data: Uint8Array): Uint8Array {
  if (hasNativeSha3() && nodeHashCrypto) {
    return toPlainUint8Array(nodeHashCrypto.createHash("sha3-256").update(data).digest());
  }
  return nobleSha3_256(data);
}

/** Multi-chunk SHA3-256 using native `node:crypto` with `@noble/hashes/sha3.js` fallback. */
export function nativeSha3_256Chunks(chunks: readonly Uint8Array[]): Uint8Array {
  if (hasNativeSha3() && nodeHashCrypto) {
    const h = nodeHashCrypto.createHash("sha3-256");
    for (const chunk of chunks) h.update(chunk);
    return toPlainUint8Array(h.digest());
  }
  const h = nobleSha3_256.create();
  for (const chunk of chunks) h.update(chunk);
  return h.digest();
}

/** CSPRNG bytes using native `node:crypto` with `globalThis.crypto.getRandomValues` fallback. */
export function nativeRandomBytes(length: number): Uint8Array {
  if (nodeHashCrypto) {
    if (randomBytesSupported === undefined) {
      try {
        randomBytesSupported =
          typeof nodeHashCrypto.randomBytes === "function" && nodeHashCrypto.randomBytes(16).length === 16;
      } catch {
        randomBytesSupported = false;
      }
    }
    if (randomBytesSupported) {
      return toPlainUint8Array(nodeHashCrypto.randomBytes(length));
    }
  }
  const bytes = new Uint8Array(length);
  globalThis.crypto.getRandomValues(bytes);
  return bytes;
}
