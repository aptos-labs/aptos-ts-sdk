// Copyright © Aptos Foundation
// SPDX-License-Identifier: Apache-2.0

import type * as NodeCrypto from "node:crypto";
import {
  deriveBip32Secp256k1,
  isCanonicalLowSSignature,
  normalizeLowS,
  randomScalarInRange,
  SECP256K1_HALF_N,
  SECP256K1_N,
  SECP256R1_HALF_N,
  SECP256R1_N,
} from "./ecHelpers.js";
import { nativeBytesToHex, nativeHexToBytes, throwInvalidHexChar } from "./hex.js";
import type { CoreCryptoBackend, EcdsaCurveBackend, Ed25519Backend, Secp256k1Backend } from "./types.js";

export type NodeCryptoModule = typeof NodeCrypto;

// Static ASN.1 DER templates for raw key import on Node 22+ (no base64url JWK overhead).
// Ed25519 PKCS#8 (16-byte prefix + 32-byte seed = 48 bytes)
const ED25519_PKCS8_PREFIX = new Uint8Array([
  0x30, 0x2e, 0x02, 0x01, 0x00, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70, 0x04, 0x22, 0x04, 0x20,
]);
// Ed25519 SPKI (12-byte prefix + 32-byte public key = 44 bytes)
const ED25519_SPKI_PREFIX = new Uint8Array([0x30, 0x2a, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70, 0x03, 0x21, 0x00]);

// secp256k1 (OID 1.3.132.0.10) SEC1 private key: prefix + 32-byte d + suffix
const SECP256K1_SEC1_PREFIX = new Uint8Array([0x30, 0x2e, 0x02, 0x01, 0x01, 0x04, 0x20]);
const SECP256K1_SEC1_SUFFIX = new Uint8Array([0xa0, 0x07, 0x06, 0x05, 0x2b, 0x81, 0x04, 0x00, 0x0a]);
// secp256k1 SPKI public key: 23-byte prefix + 65-byte uncompressed 0x04||X||Y
const SECP256K1_SPKI_PREFIX = new Uint8Array([
  0x30, 0x56, 0x30, 0x10, 0x06, 0x07, 0x2a, 0x86, 0x48, 0xce, 0x3d, 0x02, 0x01, 0x06, 0x05, 0x2b, 0x81, 0x04, 0x00,
  0x0a, 0x03, 0x42, 0x00,
]);

// prime256v1 / secp256r1 (OID 1.2.840.10045.3.1.7) SEC1 private key: prefix + 32-byte d + suffix
const P256_SEC1_PREFIX = new Uint8Array([0x30, 0x31, 0x02, 0x01, 0x01, 0x04, 0x20]);
const P256_SEC1_SUFFIX = new Uint8Array([0xa0, 0x0a, 0x06, 0x08, 0x2a, 0x86, 0x48, 0xce, 0x3d, 0x03, 0x01, 0x07]);
// prime256v1 SPKI public key: 26-byte prefix + 65-byte uncompressed 0x04||X||Y
const P256_SPKI_PREFIX = new Uint8Array([
  0x30, 0x59, 0x30, 0x13, 0x06, 0x07, 0x2a, 0x86, 0x48, 0xce, 0x3d, 0x02, 0x01, 0x06, 0x08, 0x2a, 0x86, 0x48, 0xce,
  0x3d, 0x03, 0x01, 0x07, 0x03, 0x42, 0x00,
]);

const HEX_REGEX = /^[0-9a-fA-F]*$/;

function concatBytes(a: Uint8Array, b: Uint8Array, c?: Uint8Array): Uint8Array {
  const out = new Uint8Array(a.length + b.length + (c ? c.length : 0));
  out.set(a, 0);
  out.set(b, a.length);
  if (c) out.set(c, a.length + b.length);
  return out;
}

/**
 * Converts a Node `Buffer` (which subclasses `Uint8Array` and shares a pooled
 * slab `ArrayBuffer`) into a fresh, unpooled plain `Uint8Array` so callers and
 * strict prototype equality checks (`Vitest.toEqual`) never observe `Buffer`.
 */
function toPlainUint8Array(buf: Uint8Array | ArrayBuffer): Uint8Array {
  if (buf instanceof ArrayBuffer) {
    return new Uint8Array(buf);
  }
  const copy = new Uint8Array(buf.byteLength);
  copy.set(buf);
  return copy;
}

function createHashHelper(nodeCrypto: NodeCryptoModule, algorithm: string): (data: Uint8Array) => Uint8Array {
  const hasOneShotHash = typeof (nodeCrypto as { hash?: unknown }).hash === "function";
  if (hasOneShotHash) {
    return (data: Uint8Array): Uint8Array =>
      toPlainUint8Array(
        (nodeCrypto as unknown as { hash: (alg: string, input: Uint8Array, enc: "buffer") => Uint8Array }).hash(
          algorithm,
          data,
          "buffer",
        ),
      );
  }
  return (data: Uint8Array): Uint8Array => toPlainUint8Array(nodeCrypto.createHash(algorithm).update(data).digest());
}

function probeHash(nodeCrypto: NodeCryptoModule, algorithm: string): boolean {
  try {
    const out = nodeCrypto.createHash(algorithm).update(new Uint8Array(0)).digest();
    return out.length > 0;
  } catch {
    return false;
  }
}

function probeEd25519(nodeCrypto: NodeCryptoModule): { supported: boolean; rawFormat: boolean } {
  try {
    const testSeed = new Uint8Array(32);
    testSeed[31] = 1;
    // Check Node 24.15+ / 26+ raw key format first.
    try {
      const priv = nodeCrypto.createPrivateKey({
        key: testSeed as unknown as Buffer,
        format: "raw-private" as unknown as "der",
        asymmetricKeyType: "ed25519",
      } as unknown as NodeCrypto.PrivateKeyInput);
      const pub = nodeCrypto.createPublicKey(priv);
      const pubRaw = (pub.export as unknown as (opts: { format: string }) => Buffer)({ format: "raw-public" });
      const pubObj = nodeCrypto.createPublicKey({
        key: pubRaw,
        format: "raw-public" as unknown as "der",
        asymmetricKeyType: "ed25519",
      } as unknown as NodeCrypto.PublicKeyInput);
      const sig = nodeCrypto.sign(null, testSeed, priv);
      if (pubRaw.length === 32 && sig.length === 64 && nodeCrypto.verify(null, testSeed, pubObj, sig)) {
        return { supported: true, rawFormat: true };
      }
    } catch {
      // Fall through to DER probe (Node 22 - 24.14).
    }

    const priv = nodeCrypto.createPrivateKey({
      key: Buffer.from(concatBytes(ED25519_PKCS8_PREFIX, testSeed)),
      format: "der",
      type: "pkcs8",
    });
    const pubSpki = nodeCrypto.createPublicKey(priv).export({ format: "der", type: "spki" });
    const pubRaw = pubSpki.subarray(ED25519_SPKI_PREFIX.length);
    const pubObj = nodeCrypto.createPublicKey({
      key: Buffer.from(concatBytes(ED25519_SPKI_PREFIX, pubRaw)),
      format: "der",
      type: "spki",
    });
    const sig = nodeCrypto.sign(null, testSeed, priv);
    const ok = pubRaw.length === 32 && sig.length === 64 && nodeCrypto.verify(null, testSeed, pubObj, sig);
    return { supported: ok, rawFormat: false };
  } catch {
    return { supported: false, rawFormat: false };
  }
}

function probeEcdsaSha3Curve(
  nodeCrypto: NodeCryptoModule,
  curveName: "secp256k1" | "prime256v1",
  sec1Prefix: Uint8Array,
  sec1Suffix: Uint8Array,
  spkiPrefix: Uint8Array,
): { supported: boolean; rawFormat: boolean } {
  try {
    const testKey = new Uint8Array(32);
    testKey[31] = 1;
    const ecdh = nodeCrypto.createECDH(curveName);
    ecdh.setPrivateKey(testKey);
    const uncompressed = ecdh.getPublicKey();
    const compressed = nodeCrypto.ECDH.convertKey(uncompressed, curveName, undefined, undefined, "compressed");
    const roundTripped = nodeCrypto.ECDH.convertKey(compressed, curveName, undefined, undefined, "uncompressed");
    if (uncompressed.length !== 65 || roundTripped.length !== 65) {
      return { supported: false, rawFormat: false };
    }

    const msg = new Uint8Array([1, 2, 3]);

    // Check Node 24.15+ / 26+ raw EC key format first.
    try {
      const priv = nodeCrypto.createPrivateKey({
        key: testKey as unknown as Buffer,
        format: "raw-private" as unknown as "der",
        asymmetricKeyType: "ec",
        namedCurve: curveName,
      } as unknown as NodeCrypto.PrivateKeyInput);
      const pub = nodeCrypto.createPublicKey({
        key: uncompressed,
        format: "raw-public" as unknown as "der",
        asymmetricKeyType: "ec",
        namedCurve: curveName,
      } as unknown as NodeCrypto.PublicKeyInput);
      const sig = nodeCrypto.sign("sha3-256", msg, { key: priv, dsaEncoding: "ieee-p1363" });
      if (sig.length === 64 && nodeCrypto.verify("sha3-256", msg, { key: pub, dsaEncoding: "ieee-p1363" }, sig)) {
        return { supported: true, rawFormat: true };
      }
    } catch {
      // Fall through to DER probe (Node 22 - 24.14).
    }

    const priv = nodeCrypto.createPrivateKey({
      key: Buffer.from(concatBytes(sec1Prefix, testKey, sec1Suffix)),
      format: "der",
      type: "sec1",
    });
    const pub = nodeCrypto.createPublicKey({
      key: Buffer.from(concatBytes(spkiPrefix, uncompressed)),
      format: "der",
      type: "spki",
    });
    const sig = nodeCrypto.sign("sha3-256", msg, { key: priv, dsaEncoding: "ieee-p1363" });
    const ok = sig.length === 64 && nodeCrypto.verify("sha3-256", msg, { key: pub, dsaEncoding: "ieee-p1363" }, sig);
    return { supported: ok, rawFormat: false };
  } catch {
    return { supported: false, rawFormat: false };
  }
}

/**
 * Builds a `CoreCryptoBackend` backed by `node:crypto` with per-primitive
 * capability probing. Any primitive unsupported by the host's `node:crypto`
 * implementation (e.g. `secp256k1` or ECDSA+SHA3-256 on Bun's BoringSSL, or
 * FIPS-disabled curves) transparently delegates only that primitive to
 * `getFallback()`.
 */
export function createNodeCoreCrypto(
  nodeCrypto: NodeCryptoModule,
  getFallback: () => CoreCryptoBackend,
): CoreCryptoBackend {
  const randomBytes = (length: number): Uint8Array => toPlainUint8Array(nodeCrypto.randomBytes(length));

  const hasSha3 = probeHash(nodeCrypto, "sha3-256");
  const nativeSha3 = hasSha3 ? createHashHelper(nodeCrypto, "sha3-256") : undefined;
  const nativeSha256 = createHashHelper(nodeCrypto, "sha256");
  const nativeSha512 = createHashHelper(nodeCrypto, "sha512");

  const hmacSha512 = (key: Uint8Array, data: Uint8Array): Uint8Array =>
    toPlainUint8Array(nodeCrypto.createHmac("sha512", key).update(data).digest());

  const hasHkdf = typeof nodeCrypto.hkdfSync === "function";
  const hasPbkdf2 = typeof nodeCrypto.pbkdf2Sync === "function";
  const hasBuffer = typeof Buffer !== "undefined";
  const hasNativeUint8Hex =
    typeof (Uint8Array as unknown as { fromHex?: unknown }).fromHex === "function" &&
    typeof (Uint8Array.prototype as unknown as { toHex?: unknown }).toHex === "function";

  // Lazy per-curve probes so startup only pays for curves that are actually used.
  let ed25519Probe: { supported: boolean; rawFormat: boolean } | undefined;
  let secp256k1Probe: { supported: boolean; rawFormat: boolean } | undefined;
  let secp256r1Probe: { supported: boolean; rawFormat: boolean } | undefined;

  const getEd25519Probe = () => {
    ed25519Probe ??= probeEd25519(nodeCrypto);
    return ed25519Probe;
  };
  const getSecp256k1Probe = () => {
    secp256k1Probe ??= probeEcdsaSha3Curve(
      nodeCrypto,
      "secp256k1",
      SECP256K1_SEC1_PREFIX,
      SECP256K1_SEC1_SUFFIX,
      SECP256K1_SPKI_PREFIX,
    );
    return secp256k1Probe;
  };
  const getSecp256r1Probe = () => {
    secp256r1Probe ??= probeEcdsaSha3Curve(
      nodeCrypto,
      "prime256v1",
      P256_SEC1_PREFIX,
      P256_SEC1_SUFFIX,
      P256_SPKI_PREFIX,
    );
    return secp256r1Probe;
  };

  function importEd25519Private(privateKey: Uint8Array, rawFormat: boolean): NodeCrypto.KeyObject {
    if (rawFormat) {
      return nodeCrypto.createPrivateKey({
        key: privateKey as unknown as Buffer,
        format: "raw-private" as unknown as "der",
        asymmetricKeyType: "ed25519",
      } as unknown as NodeCrypto.PrivateKeyInput);
    }
    return nodeCrypto.createPrivateKey({
      key: Buffer.from(concatBytes(ED25519_PKCS8_PREFIX, privateKey)),
      format: "der",
      type: "pkcs8",
    });
  }

  function importEd25519Public(publicKey: Uint8Array, rawFormat: boolean): NodeCrypto.KeyObject {
    if (rawFormat) {
      return nodeCrypto.createPublicKey({
        key: publicKey as unknown as Buffer,
        format: "raw-public" as unknown as "der",
        asymmetricKeyType: "ed25519",
      } as unknown as NodeCrypto.PublicKeyInput);
    }
    return nodeCrypto.createPublicKey({
      key: Buffer.from(concatBytes(ED25519_SPKI_PREFIX, publicKey)),
      format: "der",
      type: "spki",
    });
  }

  const ed25519Backend: Ed25519Backend = {
    randomSecretKey(): Uint8Array {
      return randomBytes(32);
    },
    createPrivateKeyHandle(privateKey: Uint8Array): unknown {
      const probe = getEd25519Probe();
      if (!probe.supported) return undefined;
      return importEd25519Private(privateKey, probe.rawFormat);
    },
    createPublicKeyHandle(publicKey: Uint8Array): unknown {
      const probe = getEd25519Probe();
      if (!probe.supported) return undefined;
      return importEd25519Public(publicKey, probe.rawFormat);
    },
    getPublicKey(privateKey: Uint8Array, keyHandle?: unknown): Uint8Array {
      const probe = getEd25519Probe();
      if (!probe.supported) {
        return getFallback().ed25519.getPublicKey(privateKey);
      }
      const privKeyObj =
        (keyHandle as NodeCrypto.KeyObject | undefined) ?? importEd25519Private(privateKey, probe.rawFormat);
      const pubKeyObj = nodeCrypto.createPublicKey(privKeyObj);
      if (probe.rawFormat) {
        const raw = (pubKeyObj.export as unknown as (opts: { format: string }) => Buffer)({ format: "raw-public" });
        return toPlainUint8Array(raw);
      }
      const spki = pubKeyObj.export({ format: "der", type: "spki" });
      return toPlainUint8Array(spki.subarray(ED25519_SPKI_PREFIX.length));
    },
    sign(message: Uint8Array, privateKey: Uint8Array, keyHandle?: unknown): Uint8Array {
      const probe = getEd25519Probe();
      if (!probe.supported) {
        return getFallback().ed25519.sign(message, privateKey);
      }
      const privKeyObj =
        (keyHandle as NodeCrypto.KeyObject | undefined) ?? importEd25519Private(privateKey, probe.rawFormat);
      return toPlainUint8Array(nodeCrypto.sign(null, message, privKeyObj));
    },
    verify(signature: Uint8Array, message: Uint8Array, publicKey: Uint8Array, keyHandle?: unknown): boolean {
      const probe = getEd25519Probe();
      if (!probe.supported) {
        return getFallback().ed25519.verify(signature, message, publicKey);
      }
      try {
        const pubKeyObj =
          (keyHandle as NodeCrypto.KeyObject | undefined) ?? importEd25519Public(publicKey, probe.rawFormat);
        return nodeCrypto.verify(null, message, pubKeyObj, signature);
      } catch {
        return false;
      }
    },
  };

  function buildEcdsaCurveBackend(
    curveName: "secp256k1" | "prime256v1",
    n: bigint,
    halfN: bigint,
    sec1Prefix: Uint8Array,
    sec1Suffix: Uint8Array,
    spkiPrefix: Uint8Array,
    getProbe: () => { supported: boolean; rawFormat: boolean },
    getCurveFallback: () => EcdsaCurveBackend,
  ): EcdsaCurveBackend {
    function importPriv(privateKey: Uint8Array, rawFormat: boolean): NodeCrypto.KeyObject {
      if (rawFormat) {
        return nodeCrypto.createPrivateKey({
          key: privateKey as unknown as Buffer,
          format: "raw-private" as unknown as "der",
          asymmetricKeyType: "ec",
          namedCurve: curveName,
        } as unknown as NodeCrypto.PrivateKeyInput);
      }
      return nodeCrypto.createPrivateKey({
        key: Buffer.from(concatBytes(sec1Prefix, privateKey, sec1Suffix)),
        format: "der",
        type: "sec1",
      });
    }

    function importPub(publicKey: Uint8Array, rawFormat: boolean): NodeCrypto.KeyObject {
      if (rawFormat) {
        return nodeCrypto.createPublicKey({
          key: publicKey as unknown as Buffer,
          format: "raw-public" as unknown as "der",
          asymmetricKeyType: "ec",
          namedCurve: curveName,
        } as unknown as NodeCrypto.PublicKeyInput);
      }
      return nodeCrypto.createPublicKey({
        key: Buffer.from(concatBytes(spkiPrefix, publicKey)),
        format: "der",
        type: "spki",
      });
    }

    return {
      randomSecretKey(): Uint8Array {
        return randomScalarInRange(n, randomBytes);
      },
      createPrivateKeyHandle(privateKey: Uint8Array): unknown {
        const probe = getProbe();
        if (!probe.supported) return undefined;
        return importPriv(privateKey, probe.rawFormat);
      },
      createPublicKeyHandle(publicKey: Uint8Array): unknown {
        const probe = getProbe();
        if (!probe.supported) return undefined;
        return importPub(publicKey, probe.rawFormat);
      },
      getPublicKey(privateKey: Uint8Array): Uint8Array {
        const probe = getProbe();
        if (!probe.supported) {
          return getCurveFallback().getPublicKey(privateKey);
        }
        const ecdh = nodeCrypto.createECDH(curveName);
        ecdh.setPrivateKey(privateKey);
        return toPlainUint8Array(ecdh.getPublicKey());
      },
      decompressPublicKey(compressed: Uint8Array): Uint8Array {
        const probe = getProbe();
        if (!probe.supported) {
          return getCurveFallback().decompressPublicKey(compressed);
        }
        const uncompressed = nodeCrypto.ECDH.convertKey(
          compressed,
          curveName,
          undefined,
          undefined,
          "uncompressed",
        ) as Buffer;
        return toPlainUint8Array(uncompressed);
      },
      signSha3(message: Uint8Array, privateKey: Uint8Array, keyHandle?: unknown): Uint8Array {
        const probe = getProbe();
        if (!probe.supported) {
          return getCurveFallback().signSha3(message, privateKey);
        }
        const privKeyObj = (keyHandle as NodeCrypto.KeyObject | undefined) ?? importPriv(privateKey, probe.rawFormat);
        const rawSig = nodeCrypto.sign("sha3-256", message, { key: privKeyObj, dsaEncoding: "ieee-p1363" });
        return normalizeLowS(rawSig, n, halfN);
      },
      verifySha3(signature: Uint8Array, message: Uint8Array, publicKey: Uint8Array, keyHandle?: unknown): boolean {
        const probe = getProbe();
        if (!probe.supported) {
          return getCurveFallback().verifySha3(signature, message, publicKey);
        }
        // OpenSSL accepts high-S signatures; enforce Aptos canonical low-S first.
        if (!isCanonicalLowSSignature(signature, n, halfN)) {
          return false;
        }
        try {
          const pubKeyObj = (keyHandle as NodeCrypto.KeyObject | undefined) ?? importPub(publicKey, probe.rawFormat);
          return nodeCrypto.verify("sha3-256", message, { key: pubKeyObj, dsaEncoding: "ieee-p1363" }, signature);
        } catch {
          return false;
        }
      },
    };
  }

  const secp256k1Base = buildEcdsaCurveBackend(
    "secp256k1",
    SECP256K1_N,
    SECP256K1_HALF_N,
    SECP256K1_SEC1_PREFIX,
    SECP256K1_SEC1_SUFFIX,
    SECP256K1_SPKI_PREFIX,
    getSecp256k1Probe,
    () => getFallback().secp256k1,
  );

  const secp256k1Backend: Secp256k1Backend = {
    ...secp256k1Base,
    deriveBip32PrivateKey(path: string, seed: Uint8Array): Uint8Array {
      const probe = getSecp256k1Probe();
      if (!probe.supported) {
        return getFallback().secp256k1.deriveBip32PrivateKey(path, seed);
      }
      return deriveBip32Secp256k1(path, seed, hmacSha512, (priv) => {
        const ecdh = nodeCrypto.createECDH("secp256k1");
        ecdh.setPrivateKey(priv);
        return toPlainUint8Array(ecdh.getPublicKey(undefined, "compressed"));
      });
    },
  };

  const secp256r1Backend = buildEcdsaCurveBackend(
    "prime256v1",
    SECP256R1_N,
    SECP256R1_HALF_N,
    P256_SEC1_PREFIX,
    P256_SEC1_SUFFIX,
    P256_SPKI_PREFIX,
    getSecp256r1Probe,
    () => getFallback().secp256r1,
  );

  return {
    name: "node",

    sha3_256(data: Uint8Array): Uint8Array {
      if (nativeSha3) return nativeSha3(data);
      return getFallback().sha3_256(data);
    },

    sha3_256Chunks(chunks: readonly Uint8Array[]): Uint8Array {
      if (!hasSha3) return getFallback().sha3_256Chunks(chunks);
      const hash = nodeCrypto.createHash("sha3-256");
      for (const chunk of chunks) {
        hash.update(chunk);
      }
      return toPlainUint8Array(hash.digest());
    },

    sha256: nativeSha256,
    sha512: nativeSha512,
    hmacSha512,

    hkdfSha256(ikm: Uint8Array, salt: Uint8Array, info: Uint8Array, length: number): Uint8Array {
      if (!hasHkdf) return getFallback().hkdfSha256(ikm, salt, info, length);
      return toPlainUint8Array(nodeCrypto.hkdfSync("sha256", ikm, salt, info, length));
    },

    pbkdf2Sha512(password: string, salt: string, iterations: number, keyLength: number): Uint8Array {
      if (!hasPbkdf2) return getFallback().pbkdf2Sha512(password, salt, iterations, keyLength);
      return toPlainUint8Array(nodeCrypto.pbkdf2Sync(password, salt, iterations, keyLength, "sha512"));
    },

    aes128GcmEncrypt(key: Uint8Array, nonce: Uint8Array, plaintext: Uint8Array): Uint8Array {
      const cipher = nodeCrypto.createCipheriv("aes-128-gcm", key, nonce);
      const part1 = cipher.update(plaintext);
      const part2 = cipher.final();
      const tag = cipher.getAuthTag();
      const out = new Uint8Array(part1.length + part2.length + tag.length);
      out.set(part1, 0);
      out.set(part2, part1.length);
      out.set(tag, part1.length + part2.length);
      return out;
    },

    randomBytes,

    bytesToHex(bytes: Uint8Array): string {
      if (hasNativeUint8Hex || !hasBuffer) {
        return nativeBytesToHex(bytes);
      }
      return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString("hex");
    },

    hexToBytes(hex: string): Uint8Array {
      if (hasNativeUint8Hex || !hasBuffer) {
        return nativeHexToBytes(hex);
      }
      if (typeof hex !== "string") {
        throw new Error(`hex string expected, got ${typeof hex}`);
      }
      if (hex.length % 2 !== 0) {
        throw new Error("hex string must have an even number of characters");
      }
      // Buffer.from(str, "hex") silently stops at invalid characters instead of throwing.
      if (!HEX_REGEX.test(hex)) {
        throwInvalidHexChar(hex);
      }
      return toPlainUint8Array(Buffer.from(hex, "hex"));
    },

    ed25519: ed25519Backend,
    secp256k1: secp256k1Backend,
    secp256r1: secp256r1Backend,
  };
}
