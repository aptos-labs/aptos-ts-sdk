// Copyright © Aptos Foundation
// SPDX-License-Identifier: Apache-2.0

import { describe, expect, it, vi } from "vitest";
import {
  bigIntToBytesBE32,
  bytesToBigIntBE,
  createNobleCrypto,
  createNodeCrypto,
  isCanonicalLowSSignature,
  nativeCrypto,
  SECP256K1_HALF_N,
  SECP256K1_N,
  SECP256R1_HALF_N,
  SECP256R1_N,
  tryGetNodeCrypto,
} from "../../../../src/core/crypto/nativeCrypto.js";
import { Secp256r1PublicKey, Secp256r1Signature } from "../../../../src/core/crypto/secp256r1.js";
import {
  createNodeSlhDsaBackend,
  type NodeSlhCryptoLike,
  type SlhDsaBackend,
} from "../../../../src/core/crypto/slhDsaBackend.js";

function expectPlainUint8Array(bytes: Uint8Array): void {
  expect(bytes).toBeInstanceOf(Uint8Array);
  expect(Object.getPrototypeOf(bytes)).toBe(Uint8Array.prototype);
}

function makeHighSSignature(sig: Uint8Array, curveN: bigint): Uint8Array {
  const highS = new Uint8Array(64);
  highS.set(sig.subarray(0, 32), 0);
  const s = bytesToBigIntBE(sig.subarray(32, 64));
  highS.set(bigIntToBytesBE32(curveN - s), 32);
  return highS;
}

describe("Native node:crypto vs Noble CryptoProvider parity", () => {
  const node = nativeCrypto;
  const noble = createNobleCrypto();

  it("uses native node:crypto on Node.js", () => {
    expect(node.name).toBe("node");
    expect(noble.name).toBe("noble");
  });

  it("matches hashing, HMAC, HKDF, PBKDF2, and AES-128-GCM byte-for-byte with plain Uint8Array outputs", () => {
    const data = new TextEncoder().encode("aptos native platform crypto parity payload");
    const chunks = [data.subarray(0, 10), data.subarray(10, 25), data.subarray(25)];
    const key16 = new Uint8Array(16).map((_, i) => i + 1);
    const key32 = new Uint8Array(32).map((_, i) => i + 1);
    const nonce12 = new Uint8Array(12).map((_, i) => 200 + i);
    const salt = new TextEncoder().encode("salt-value");
    const info = new TextEncoder().encode("info-value");

    const nSha3 = node.sha3_256(data);
    expectPlainUint8Array(nSha3);
    expect(nSha3).toEqual(noble.sha3_256(data));

    const nSha3Chunks = node.sha3_256Chunks(chunks);
    expectPlainUint8Array(nSha3Chunks);
    expect(nSha3Chunks).toEqual(noble.sha3_256Chunks(chunks));
    expect(nSha3Chunks).toEqual(nSha3);

    const nSha256 = node.sha256(data);
    expectPlainUint8Array(nSha256);
    expect(nSha256).toEqual(noble.sha256(data));

    const nSha512 = node.sha512(data);
    expectPlainUint8Array(nSha512);
    expect(nSha512).toEqual(noble.sha512(data));

    const nHmac = node.hmacSha512(key32, data);
    expectPlainUint8Array(nHmac);
    expect(nHmac).toEqual(noble.hmacSha512(key32, data));

    const nHkdf = node.hkdfSha256(key32, salt, info, 32);
    expectPlainUint8Array(nHkdf);
    expect(nHkdf).toEqual(noble.hkdfSha256(key32, salt, info, 32));

    const nPbkdf2 = node.pbkdf2Sha512("mnemonic phrase", "mnemonic", 2048, 64);
    expectPlainUint8Array(nPbkdf2);
    expect(nPbkdf2).toEqual(noble.pbkdf2Sha512("mnemonic phrase", "mnemonic", 2048, 64));

    const nAes = node.aes128GcmEncrypt(key16, nonce12, data);
    expectPlainUint8Array(nAes);
    expect(nAes).toEqual(noble.aes128GcmEncrypt(key16, nonce12, data));

    const nRand = node.randomBytes(32);
    expectPlainUint8Array(nRand);
    expect(nRand).toHaveLength(32);
  });

  it("falls back to noble AES-128-GCM when node:crypto lacks the cipher", () => {
    const nc = tryGetNodeCrypto();
    expect(nc).toBeDefined();
    const withoutAes = {
      ...nc!,
      createCipheriv: () => {
        throw new Error("Unknown cipher");
      },
    };
    const provider = createNodeCrypto(withoutAes, noble);
    const key = new Uint8Array(16).fill(7);
    const nonce = new Uint8Array(12).fill(9);
    const data = new Uint8Array([4, 5, 6]);
    expect(provider.aes128GcmEncrypt(key, nonce, data)).toEqual(noble.aes128GcmEncrypt(key, nonce, data));
  });

  it("cross-verifies Ed25519 between node and noble", () => {
    const seed = new Uint8Array(32).map((_, i) => (i * 7 + 3) & 0xff);
    const message = new TextEncoder().encode("ed25519 cross-backend test");

    const nodePub = node.ed25519.getPublicKey(seed);
    const noblePub = noble.ed25519.getPublicKey(seed);
    expectPlainUint8Array(nodePub);
    expect(nodePub).toEqual(noblePub);

    const nodeSig = node.ed25519.sign(message, seed);
    const nobleSig = noble.ed25519.sign(message, seed);
    expectPlainUint8Array(nodeSig);
    expect(nodeSig).toEqual(nobleSig);

    expect(noble.ed25519.verify(nodeSig, message, nodePub)).toBe(true);
    expect(node.ed25519.verify(nobleSig, message, noblePub)).toBe(true);
  });

  it("signs Secp256k1 deterministically (RFC 6979), byte-for-byte identical to noble", () => {
    const sk = noble.secp256k1.randomSecretKey();
    const msg = new Uint8Array([7, 7, 7]);
    const sig = node.secp256k1.signSha3(msg, sk);
    expect(node.secp256k1.signSha3(msg, sk)).toEqual(sig);
    expect(sig).toEqual(noble.secp256k1.signSha3(msg, sk));
  });

  it("cross-verifies Secp256k1 with canonical low-S enforcement and high-S rejection", () => {
    const priv = new Uint8Array(32).map((_, i) => (i * 11 + 5) & 0xff);
    const message = new TextEncoder().encode("secp256k1 cross-backend test");

    const nodePub = node.secp256k1.getPublicKey(priv);
    const noblePub = noble.secp256k1.getPublicKey(priv);
    expectPlainUint8Array(nodePub);
    expect(nodePub).toEqual(noblePub);

    const compressed = new Uint8Array(33);
    compressed[0] = (nodePub[64] & 1) === 0 ? 0x02 : 0x03;
    compressed.set(nodePub.subarray(1, 33), 1);
    expect(node.secp256k1.decompressPublicKey(compressed)).toEqual(nodePub);
    expect(noble.secp256k1.decompressPublicKey(compressed)).toEqual(nodePub);

    for (let i = 0; i < 32; i += 1) {
      const sig = node.secp256k1.signSha3(message, priv);
      expectPlainUint8Array(sig);
      expect(isCanonicalLowSSignature(sig, SECP256K1_N, SECP256K1_HALF_N)).toBe(true);
      expect(node.secp256k1.verifySha3(sig, message, nodePub)).toBe(true);
      expect(noble.secp256k1.verifySha3(sig, message, noblePub)).toBe(true);
    }

    const nobleSig = noble.secp256k1.signSha3(message, priv);
    const highSSig = makeHighSSignature(nobleSig, SECP256K1_N);
    expect(node.secp256k1.verifySha3(nobleSig, message, nodePub)).toBe(true);
    expect(node.secp256k1.verifySha3(highSSig, message, nodePub)).toBe(false);
    expect(noble.secp256k1.verifySha3(highSSig, message, noblePub)).toBe(false);
  });

  it("cross-verifies Secp256r1 with canonical low-S enforcement, high-S rejection, and range checks", () => {
    const priv = new Uint8Array(32).map((_, i) => (i * 13 + 7) & 0xff);
    const message = new TextEncoder().encode("secp256r1 cross-backend test");

    const nodePub = node.secp256r1.getPublicKey(priv);
    const noblePub = noble.secp256r1.getPublicKey(priv);
    expectPlainUint8Array(nodePub);
    expect(nodePub).toEqual(noblePub);

    const compressed = new Uint8Array(33);
    compressed[0] = (nodePub[64] & 1) === 0 ? 0x02 : 0x03;
    compressed.set(nodePub.subarray(1, 33), 1);
    expect(new Secp256r1PublicKey(compressed).toUint8Array()).toEqual(nodePub);

    for (let i = 0; i < 32; i += 1) {
      const sig = node.secp256r1.signSha3(message, priv);
      expectPlainUint8Array(sig);
      expect(isCanonicalLowSSignature(sig, SECP256R1_N, SECP256R1_HALF_N)).toBe(true);
      expect(node.secp256r1.verifySha3(sig, message, nodePub)).toBe(true);
      expect(noble.secp256r1.verifySha3(sig, message, noblePub)).toBe(true);
    }

    const nobleSig = noble.secp256r1.signSha3(message, priv);
    const highSSig = makeHighSSignature(nobleSig, SECP256R1_N);
    expect(node.secp256r1.verifySha3(nobleSig, message, nodePub)).toBe(true);
    expect(node.secp256r1.verifySha3(highSSig, message, nodePub)).toBe(false);
    expect(noble.secp256r1.verifySha3(highSSig, message, noblePub)).toBe(false);

    expect(() => new Secp256r1Signature(new Uint8Array(64))).toThrow("out of range");
    const rEqualsN = new Uint8Array(64);
    rEqualsN.set(bigIntToBytesBE32(SECP256R1_N), 0);
    rEqualsN[63] = 1;
    expect(() => new Secp256r1Signature(rEqualsN)).toThrow("out of range");
  });
});

describe("SLH-DSA native backend capability probing and dispatch", () => {
  function makeFakeSecretKey(seed: Uint8Array): Uint8Array {
    const sk = new Uint8Array(64);
    sk.set(seed.subarray(0, 48), 0);
    for (let i = 0; i < 16; i += 1) {
      sk[48 + i] = (seed[i] ^ seed[16 + i] ^ seed[32 + i] ^ 0xa5) & 0xff;
    }
    return sk;
  }

  function makeFakeSignature(tag: number, pk: Uint8Array, message: Uint8Array): Uint8Array {
    const sig = new Uint8Array(7856);
    sig[0] = tag;
    sig.set(pk.subarray(0, 32), 1);
    sig.set(message.subarray(0, Math.min(message.length, 64)), 33);
    return sig;
  }

  function verifyFakeSignature(sig: Uint8Array, message: Uint8Array, pk: Uint8Array): boolean {
    if (sig.length !== 7856 || pk.length !== 32) return false;
    for (let i = 0; i < 32; i += 1) {
      if (sig[1 + i] !== pk[i]) return false;
    }
    const len = Math.min(message.length, 64);
    for (let i = 0; i < len; i += 1) {
      if (sig[33 + i] !== message[i]) return false;
    }
    return true;
  }

  function createStubFallback(): SlhDsaBackend {
    return {
      name: "stub-noble",
      expandSeedToSecretKey: vi.fn((threeSeeds: Uint8Array) => makeFakeSecretKey(threeSeeds)),
      getPublicKey: vi.fn((secretKey: Uint8Array) => secretKey.slice(32, 64)),
      sign: vi.fn((message: Uint8Array, secretKey: Uint8Array) =>
        makeFakeSignature(0x22, secretKey.subarray(32, 64), message),
      ),
      verify: vi.fn((signature: Uint8Array, message: Uint8Array, publicKey: Uint8Array) =>
        verifyFakeSignature(signature, message, publicKey),
      ),
    };
  }

  function createMockSlhNodeCrypto(mode: "raw" | "der") {
    const signSpy = vi.fn((_alg: null, data: Uint8Array, key: { rawKey: Uint8Array }) =>
      Buffer.from(makeFakeSignature(0x11, key.rawKey.subarray(32, 64), data)),
    );
    const verifySpy = vi.fn((_alg: null, data: Uint8Array, key: { rawKey: Uint8Array }, signature: Uint8Array) =>
      verifyFakeSignature(signature, data, key.rawKey),
    );

    const mockMod = {
      generateKeyPairSync: vi.fn((type: string) => {
        if (type !== "slh-dsa-sha2-128s") throw new Error(`Unsupported type ${type}`);
        const sk = makeFakeSecretKey(new Uint8Array(48).fill(0x42));
        const pk = sk.slice(32, 64);
        return {
          publicKey: {
            rawKey: pk,
            export: ({ format }: { format: string }) => {
              if (format === "raw-public") {
                if (mode !== "raw") throw new Error("raw-public unsupported");
                return Buffer.from(pk);
              }
              return Buffer.concat([
                Buffer.from([
                  0x30, 0x2f, 0x30, 0x0b, 0x06, 0x09, 0x60, 0x86, 0x48, 0x01, 0x65, 0x03, 0x04, 0x03, 0x14, 0x03, 0x21,
                  0x00,
                ]),
                Buffer.from(pk),
              ]);
            },
          },
          privateKey: {
            rawKey: sk,
            export: ({ format }: { format: string }) => {
              if (format === "raw-private") {
                if (mode !== "raw") throw new Error("raw-private unsupported");
                return Buffer.from(sk);
              }
              return Buffer.concat([
                Buffer.from([
                  0x30, 0x54, 0x02, 0x01, 0x00, 0x30, 0x0b, 0x06, 0x09, 0x60, 0x86, 0x48, 0x01, 0x65, 0x03, 0x04, 0x03,
                  0x14, 0x04, 0x42, 0x04, 0x40,
                ]),
                Buffer.from(sk),
              ]);
            },
          },
        };
      }),
      createPrivateKey: vi.fn((input: { format: string; key: Uint8Array }) => {
        if (input.format === "raw-private") {
          if (mode !== "raw") throw new Error("raw-private unsupported");
          return { rawKey: new Uint8Array(input.key) };
        }
        return { rawKey: new Uint8Array(input.key.subarray(input.key.length - 64)) };
      }),
      createPublicKey: vi.fn((input: { format: string; key: Uint8Array }) => {
        if (input.format === "raw-public") {
          if (mode !== "raw") throw new Error("raw-public unsupported");
          return { rawKey: new Uint8Array(input.key) };
        }
        return { rawKey: new Uint8Array(input.key.subarray(input.key.length - 32)) };
      }),
      sign: signSpy,
      verify: verifySpy,
    } as unknown as NodeSlhCryptoLike;

    return { mockMod, signSpy, verifySpy };
  }

  it.each(["raw", "der"] as const)(
    "uses native node:crypto verify and hedged sign in %s mode while routing deterministic sign and seed expansion to fallback",
    (mode) => {
      const { mockMod, signSpy, verifySpy } = createMockSlhNodeCrypto(mode);
      const fallback = createStubFallback();
      const backend = createNodeSlhDsaBackend(mockMod, fallback);

      const seed = new Uint8Array(48).map((_, i) => i + 1);
      const secretKey = backend.expandSeedToSecretKey(seed);
      const publicKey = backend.getPublicKey(secretKey);
      expect(fallback.expandSeedToSecretKey).toHaveBeenCalledTimes(1);

      const message = new TextEncoder().encode("slh-dsa native dispatch test");
      // First call triggers one-time lazy probe.
      const warmupSig = backend.sign(message, secretKey);
      expectPlainUint8Array(warmupSig);
      expect(warmupSig[0]).toBe(0x11);
      expect(backend.verify(warmupSig, message, publicKey)).toBe(true);

      signSpy.mockClear();
      verifySpy.mockClear();
      vi.mocked(fallback.sign).mockClear();

      // Default sign() -> native hedged sign (cached probe & private key handle)
      const hedgedSig = backend.sign(message, secretKey);
      expect(signSpy).toHaveBeenCalledTimes(1);
      expect(hedgedSig[0]).toBe(0x11);
      expectPlainUint8Array(hedgedSig);
      expect(backend.verify(hedgedSig, message, publicKey)).toBe(true);
      expect(verifySpy).toHaveBeenCalledTimes(1);

      // Explicit { deterministic: true } -> fallback
      signSpy.mockClear();
      const detSig = backend.sign(message, secretKey, { deterministic: true });
      expect(signSpy).toHaveBeenCalledTimes(0);
      expect(fallback.sign).toHaveBeenCalledTimes(1);
      expect(detSig[0]).toBe(0x22);
      expect(backend.verify(detSig, message, publicKey)).toBe(true);
    },
  );
});
