// Copyright © Aptos Foundation
// SPDX-License-Identifier: Apache-2.0

import { slh_dsa_sha2_128s } from "@noble/post-quantum/slh-dsa.js";

export interface SlhDsaSignOptions {
  /**
   * When `true`, forces FIPS 205 deterministic signing (`opt_rand = PK.seed`),
   * matching the Aptos node and cross-SDK test vectors byte-for-byte.
   *
   * When omitted or `false`, runtimes with native `node:crypto` SLH-DSA support
   * (Node 24.8+ / OpenSSL 3.5+ / Bun) use native hedged FIPS 205 signing (~50x
   * faster and valid on-chain), while runtimes falling back to
   * `@noble/post-quantum` sign deterministically.
   */
  deterministic?: boolean;
}

export interface SlhDsaBackend {
  readonly name: string;
  expandSeedToSecretKey(threeSeeds: Uint8Array): Uint8Array;
  getPublicKey(secretKey: Uint8Array): Uint8Array;
  sign(message: Uint8Array, secretKey: Uint8Array, options?: SlhDsaSignOptions): Uint8Array;
  verify(signature: Uint8Array, message: Uint8Array, publicKey: Uint8Array): boolean;
  clearKeyHandle?(secretKey: Uint8Array): void;
}

interface NodeSlhKeyObject {
  export(options: { format: string; type?: string }): Uint8Array;
}

export interface NodeSlhCryptoLike {
  generateKeyPairSync?(type: string): { publicKey: NodeSlhKeyObject; privateKey: NodeSlhKeyObject };
  createPrivateKey(input: {
    key: Uint8Array;
    format: string;
    type?: string;
    asymmetricKeyType?: string;
  }): NodeSlhKeyObject;
  createPublicKey(input: {
    key: Uint8Array;
    format: string;
    type?: string;
    asymmetricKeyType?: string;
  }): NodeSlhKeyObject;
  sign(algorithm: null, data: Uint8Array, key: NodeSlhKeyObject): Uint8Array;
  verify(algorithm: null, data: Uint8Array, key: NodeSlhKeyObject, signature: Uint8Array): boolean;
}

const SLH_DSA_ALG = "slh-dsa-sha2-128s";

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

function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

type ProbeResult =
  | { supported: false }
  | { supported: true; rawFormat: true }
  | { supported: true; rawFormat: false; spkiPrefix: Uint8Array; pkcs8Prefix: Uint8Array };

function probeNodeSlhDsa(nc: NodeSlhCryptoLike): ProbeResult {
  if (typeof nc.generateKeyPairSync !== "function") return { supported: false };
  try {
    const { publicKey, privateKey } = nc.generateKeyPairSync(SLH_DSA_ALG);
    const probeMsg = new Uint8Array([1, 2, 3]);

    // Prefer raw key formats (Node 24.15+ / 26+ / BoringSSL).
    try {
      const rawPub = publicKey.export({ format: "raw-public" });
      const rawPriv = privateKey.export({ format: "raw-private" });
      if (rawPub.length === 32 && rawPriv.length === 64) {
        const pub = nc.createPublicKey({ key: rawPub, format: "raw-public", asymmetricKeyType: SLH_DSA_ALG });
        const priv = nc.createPrivateKey({ key: rawPriv, format: "raw-private", asymmetricKeyType: SLH_DSA_ALG });
        const sig = nc.sign(null, probeMsg, priv);
        if (sig.length === 7856 && nc.verify(null, probeMsg, pub, sig)) {
          return { supported: true, rawFormat: true };
        }
      }
    } catch {
      // Fall through to SPKI/PKCS#8 DER probe (Node 24.8 - 24.14).
    }

    // Derive the exact SPKI/PKCS#8 DER prefixes emitted by this runtime's OpenSSL build.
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
        const pub = nc.createPublicKey({ key: concatBytes(spkiPrefix, rawPub), format: "der", type: "spki" });
        const priv = nc.createPrivateKey({ key: concatBytes(pkcs8Prefix, rawPriv), format: "der", type: "pkcs8" });
        const sig = nc.sign(null, probeMsg, priv);
        if (sig.length === 7856 && nc.verify(null, probeMsg, pub, sig)) {
          return { supported: true, rawFormat: false, spkiPrefix, pkcs8Prefix };
        }
      }
    }
  } catch {
    // SLH-DSA unavailable in this runtime's node:crypto (e.g. Node 22 or Deno).
  }
  return { supported: false };
}

export function createNobleSlhDsaBackend(): SlhDsaBackend {
  return {
    name: "noble",
    expandSeedToSecretKey: (threeSeeds) => slh_dsa_sha2_128s.keygen(threeSeeds).secretKey,
    getPublicKey: (secretKey) => slh_dsa_sha2_128s.getPublicKey(secretKey),
    sign: (message, secretKey) => slh_dsa_sha2_128s.sign(message, secretKey, { extraEntropy: false }),
    verify: (signature, message, publicKey) => slh_dsa_sha2_128s.verify(signature, message, publicKey),
  };
}

export function createNodeSlhDsaBackend(nc: NodeSlhCryptoLike, fallback: SlhDsaBackend): SlhDsaBackend {
  let probeCache: ProbeResult | undefined;
  const privHandleCache = new WeakMap<Uint8Array, NodeSlhKeyObject>();

  const getProbe = (): ProbeResult => {
    probeCache ??= probeNodeSlhDsa(nc);
    return probeCache;
  };

  const importPublic = (publicKey: Uint8Array, probe: Exclude<ProbeResult, { supported: false }>): NodeSlhKeyObject =>
    probe.rawFormat
      ? nc.createPublicKey({ key: publicKey, format: "raw-public", asymmetricKeyType: SLH_DSA_ALG })
      : nc.createPublicKey({ key: concatBytes(probe.spkiPrefix, publicKey), format: "der", type: "spki" });

  const importPrivate = (
    secretKey: Uint8Array,
    probe: Exclude<ProbeResult, { supported: false }>,
  ): NodeSlhKeyObject => {
    let handle = privHandleCache.get(secretKey);
    if (!handle) {
      handle = probe.rawFormat
        ? nc.createPrivateKey({ key: secretKey, format: "raw-private", asymmetricKeyType: SLH_DSA_ALG })
        : nc.createPrivateKey({ key: concatBytes(probe.pkcs8Prefix, secretKey), format: "der", type: "pkcs8" });
      privHandleCache.set(secretKey, handle);
    }
    return handle;
  };

  return {
    name: "node",
    expandSeedToSecretKey: (threeSeeds) => fallback.expandSeedToSecretKey(threeSeeds),
    getPublicKey: (secretKey) => secretKey.slice(32, 64),
    clearKeyHandle(secretKey) {
      privHandleCache.delete(secretKey);
    },
    sign(message, secretKey, options) {
      if (options?.deterministic) return fallback.sign(message, secretKey, { deterministic: true });
      const probe = getProbe();
      if (!probe.supported) return fallback.sign(message, secretKey, options);
      return toPlainUint8Array(nc.sign(null, message, importPrivate(secretKey, probe)));
    },
    verify(signature, message, publicKey) {
      const probe = getProbe();
      if (!probe.supported) return fallback.verify(signature, message, publicKey);
      try {
        return nc.verify(null, message, importPublic(publicKey, probe), signature);
      } catch {
        return false;
      }
    },
  };
}

function tryGetNodeSlhCrypto(): NodeSlhCryptoLike | undefined {
  try {
    const proc = (globalThis as { process?: { getBuiltinModule?: (id: string) => unknown } }).process;
    if (typeof proc?.getBuiltinModule === "function") {
      const mod = proc.getBuiltinModule("node:crypto");
      if (mod && typeof mod === "object") return mod as NodeSlhCryptoLike;
    }
  } catch {
    // Non-Node runtime.
  }
  return undefined;
}

const nobleSlhDsa = createNobleSlhDsaBackend();
const nodeSlhCrypto = tryGetNodeSlhCrypto();

/**
 * Isolated SLH-DSA-SHA2-128s backend (imported only by `slhDsaSha2128s.ts` so
 * `@noble/post-quantum` stays out of the main SDK bundle).
 */
export const slhDsaBackend: SlhDsaBackend = nodeSlhCrypto
  ? createNodeSlhDsaBackend(nodeSlhCrypto, nobleSlhDsa)
  : nobleSlhDsa;
