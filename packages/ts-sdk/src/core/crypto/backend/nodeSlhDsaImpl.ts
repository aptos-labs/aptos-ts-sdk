// Copyright © Aptos Foundation
// SPDX-License-Identifier: Apache-2.0

import type * as NodeCrypto from "node:crypto";
import type { NodeCryptoModule } from "./nodeCoreImpl.js";
import type { SlhDsaBackend, SlhDsaSignOptions } from "./types.js";
import { verifySlhDsaSha2128sWebCrypto } from "./webcrypto.js";

const SLH_DSA_ALG = "slh-dsa-sha2-128s";

// RFC 9909 §3 & §7 ASN.1 DER prefixes for OID 2.16.840.1.101.3.4.3.20 (id-slh-dsa-sha2-128s).
// SPKI: 18-byte prefix + 32-byte public key (PK.seed || PK.root) = 50 bytes.
export const SLH_DSA_SHA2_128S_SPKI_PREFIX = new Uint8Array([
  0x30, 0x30, 0x30, 0x0b, 0x06, 0x09, 0x60, 0x86, 0x48, 0x01, 0x65, 0x03, 0x04, 0x03, 0x14, 0x03, 0x21, 0x00,
]);

// PKCS#8 OneAsymmetricKey: 20-byte prefix + 64-byte raw secret key (SK.seed || SK.prf || PK.seed || PK.root) = 84 bytes.
export const SLH_DSA_SHA2_128S_PKCS8_PREFIX = new Uint8Array([
  0x30, 0x52, 0x02, 0x01, 0x00, 0x30, 0x0b, 0x06, 0x09, 0x60, 0x86, 0x48, 0x01, 0x65, 0x03, 0x04, 0x03, 0x14, 0x04,
  0x40,
]);

function concatBytes(a: Uint8Array, b: Uint8Array): Uint8Array {
  const out = new Uint8Array(a.length + b.length);
  out.set(a, 0);
  out.set(b, a.length);
  return out;
}

function toPlainUint8Array(buf: Uint8Array): Uint8Array {
  const copy = new Uint8Array(buf.byteLength);
  copy.set(buf);
  return copy;
}

type SlhDsaProbeResult = {
  supported: boolean;
  rawFormat: boolean;
  spkiPrefix: Uint8Array;
  pkcs8Prefix: Uint8Array;
};

function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function probeSlhDsa(nodeCrypto: NodeCryptoModule): SlhDsaProbeResult {
  try {
    const generate = nodeCrypto.generateKeyPairSync as unknown as (type: string) => {
      publicKey: NodeCrypto.KeyObject;
      privateKey: NodeCrypto.KeyObject;
    };
    const { publicKey, privateKey } = generate(SLH_DSA_ALG);
    const probeMsg = new Uint8Array([1, 2, 3]);

    // Prefer Node 24.15+ / 26+ raw key formats (also works on BoringSSL builds).
    try {
      const rawPub = (publicKey.export as unknown as (opts: { format: string }) => Buffer)({ format: "raw-public" });
      const rawPriv = (privateKey.export as unknown as (opts: { format: string }) => Buffer)({ format: "raw-private" });
      if (rawPub.length === 32 && rawPriv.length === 64) {
        const pubObj = nodeCrypto.createPublicKey({
          key: rawPub,
          format: "raw-public" as unknown as "der",
          asymmetricKeyType: SLH_DSA_ALG,
        } as unknown as NodeCrypto.PublicKeyInput);
        const privObj = nodeCrypto.createPrivateKey({
          key: rawPriv,
          format: "raw-private" as unknown as "der",
          asymmetricKeyType: SLH_DSA_ALG,
        } as unknown as NodeCrypto.PrivateKeyInput);
        const sig = nodeCrypto.sign(null, probeMsg, privObj);
        if (sig.length === 7856 && nodeCrypto.verify(null, probeMsg, pubObj, sig)) {
          return {
            supported: true,
            rawFormat: true,
            spkiPrefix: SLH_DSA_SHA2_128S_SPKI_PREFIX,
            pkcs8Prefix: SLH_DSA_SHA2_128S_PKCS8_PREFIX,
          };
        }
      }
    } catch {
      // Fall through to SPKI/PKCS#8 DER probe (Node 24.8 - 24.14).
    }

    // Derive the exact SPKI and PKCS#8 DER prefixes emitted by this runtime's OpenSSL build
    // (handles both RFC 9909 direct 64-byte OCTET STRING and nested OCTET STRING variants).
    // In FIPS 205, SK = SK.seed(16) || SK.prf(16) || PK.seed(16) || PK.root(16), so the
    // trailing 32 bytes of PKCS#8 always match the trailing 32 bytes of SPKI (PK).
    const spki = publicKey.export({ format: "der", type: "spki" });
    const pkcs8 = privateKey.export({ format: "der", type: "pkcs8" });
    if (spki.length > 32 && pkcs8.length > 64) {
      const rawPub = spki.subarray(spki.length - 32);
      const rawPriv = pkcs8.subarray(pkcs8.length - 64);
      if (bytesEqual(rawPub, rawPriv.subarray(32, 64))) {
        const spkiPrefix = toPlainUint8Array(spki.subarray(0, spki.length - 32));
        const pkcs8Prefix = toPlainUint8Array(pkcs8.subarray(0, pkcs8.length - 64));
        const pubObj = nodeCrypto.createPublicKey({
          key: Buffer.from(concatBytes(spkiPrefix, rawPub)),
          format: "der",
          type: "spki",
        });
        const privObj = nodeCrypto.createPrivateKey({
          key: Buffer.from(concatBytes(pkcs8Prefix, rawPriv)),
          format: "der",
          type: "pkcs8",
        });
        const sig = nodeCrypto.sign(null, probeMsg, privObj);
        if (sig.length === 7856 && nodeCrypto.verify(null, probeMsg, pubObj, sig)) {
          return { supported: true, rawFormat: false, spkiPrefix, pkcs8Prefix };
        }
      }
    }
  } catch {
    // SLH-DSA is unavailable in this runtime's node:crypto (e.g. Node 22 or Deno).
  }
  return {
    supported: false,
    rawFormat: false,
    spkiPrefix: SLH_DSA_SHA2_128S_SPKI_PREFIX,
    pkcs8Prefix: SLH_DSA_SHA2_128S_PKCS8_PREFIX,
  };
}

/**
 * Builds an `SlhDsaBackend` that uses `node:crypto` SLH-DSA-SHA2-128s natively
 * when supported (Node 24.8+ / OpenSSL 3.5+ / supporting Bun), falling back to
 * `@noble/post-quantum` for:
 * - runtimes without native `node:crypto` SLH-DSA (e.g. Node 22, Deno),
 * - 48-byte AIP-137 seed → 64-byte secret key expansion (`PK.root` derivation),
 *   since `node:crypto` only imports 64-byte expanded SLH-DSA private keys, and
 * - explicit `{ deterministic: true }` signing, since `node:crypto` currently
 *   produces hedged FIPS 205 signatures and does not expose OpenSSL's
 *   `OSSL_SIGNATURE_PARAM_DETERMINISTIC` parameter.
 */
export function createNodeSlhDsaBackend(nodeCrypto: NodeCryptoModule, fallback: SlhDsaBackend): SlhDsaBackend {
  let probeCache: SlhDsaProbeResult | undefined;
  const getProbe = (): SlhDsaProbeResult => {
    probeCache ??= probeSlhDsa(nodeCrypto);
    return probeCache;
  };

  function importPublicKey(publicKey: Uint8Array, probe: SlhDsaProbeResult): NodeCrypto.KeyObject {
    if (probe.rawFormat) {
      return nodeCrypto.createPublicKey({
        key: publicKey as unknown as Buffer,
        format: "raw-public" as unknown as "der",
        asymmetricKeyType: SLH_DSA_ALG,
      } as unknown as NodeCrypto.PublicKeyInput);
    }
    return nodeCrypto.createPublicKey({
      key: Buffer.from(concatBytes(probe.spkiPrefix, publicKey)),
      format: "der",
      type: "spki",
    });
  }

  function importPrivateKey(secretKey: Uint8Array, probe: SlhDsaProbeResult): NodeCrypto.KeyObject {
    if (probe.rawFormat) {
      return nodeCrypto.createPrivateKey({
        key: secretKey as unknown as Buffer,
        format: "raw-private" as unknown as "der",
        asymmetricKeyType: SLH_DSA_ALG,
      } as unknown as NodeCrypto.PrivateKeyInput);
    }
    return nodeCrypto.createPrivateKey({
      key: Buffer.from(concatBytes(probe.pkcs8Prefix, secretKey)),
      format: "der",
      type: "pkcs8",
    });
  }

  const backend: SlhDsaBackend = {
    name: "node",

    expandSeedToSecretKey(threeSeeds: Uint8Array): Uint8Array {
      return fallback.expandSeedToSecretKey(threeSeeds);
    },

    getPublicKey(secretKey: Uint8Array): Uint8Array {
      // FIPS 205 SK = SK.seed(16) || SK.prf(16) || PK.seed(16) || PK.root(16);
      // PK = PK.seed || PK.root is always the trailing 32 bytes.
      return secretKey.slice(32, 64);
    },

    createPrivateKeyHandle(secretKey: Uint8Array): unknown {
      const probe = getProbe();
      if (!probe.supported) return undefined;
      return importPrivateKey(secretKey, probe);
    },

    createPublicKeyHandle(publicKey: Uint8Array): unknown {
      const probe = getProbe();
      if (!probe.supported) return undefined;
      return importPublicKey(publicKey, probe);
    },

    sign(message: Uint8Array, secretKey: Uint8Array, options?: SlhDsaSignOptions, keyHandle?: unknown): Uint8Array {
      if (options?.deterministic) {
        return fallback.sign(message, secretKey, { deterministic: true });
      }
      const probe = getProbe();
      if (!probe.supported) {
        return fallback.sign(message, secretKey, options);
      }
      const privObj = (keyHandle as NodeCrypto.KeyObject | undefined) ?? importPrivateKey(secretKey, probe);
      return toPlainUint8Array(nodeCrypto.sign(null, message, privObj));
    },

    verify(signature: Uint8Array, message: Uint8Array, publicKey: Uint8Array, keyHandle?: unknown): boolean {
      const probe = getProbe();
      if (!probe.supported) {
        return fallback.verify(signature, message, publicKey);
      }
      try {
        const pubObj = (keyHandle as NodeCrypto.KeyObject | undefined) ?? importPublicKey(publicKey, probe);
        return nodeCrypto.verify(null, message, pubObj, signature);
      } catch {
        return false;
      }
    },

    async verifyAsync(signature: Uint8Array, message: Uint8Array, publicKey: Uint8Array): Promise<boolean> {
      const probe = getProbe();
      if (probe.supported) {
        return backend.verify(signature, message, publicKey);
      }
      const subtleResult = await verifySlhDsaSha2128sWebCrypto(signature, message, publicKey);
      if (subtleResult !== undefined) {
        return subtleResult;
      }
      return fallback.verify(signature, message, publicKey);
    },
  };

  return backend;
}
