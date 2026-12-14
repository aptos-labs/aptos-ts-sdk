// Copyright © Aptos Foundation
// SPDX-License-Identifier: Apache-2.0

import { bls12_381 } from "@noble/curves/bls12-381.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AptosConfig } from "../../../../src/api/aptosConfig.js";
import { Serializer } from "../../../../src/bcs/serializer.js";
import { createNobleCoreCrypto } from "../../../../src/core/crypto/backend/core.noble.js";
import {
  bigIntToBytesBE32,
  bytesToBigIntBE,
  isCanonicalLowSSignature,
  SECP256K1_HALF_N,
  SECP256K1_N,
  SECP256R1_HALF_N,
  SECP256R1_N,
} from "../../../../src/core/crypto/backend/ecHelpers.js";
import type { NodeCryptoModule } from "../../../../src/core/crypto/backend/nodeCoreImpl.js";
import { createNodeSlhDsaBackend } from "../../../../src/core/crypto/backend/nodeSlhDsaImpl.js";
import { getCoreCrypto, resetCryptoProvider, setCryptoProvider } from "../../../../src/core/crypto/backend/registry.js";
import {
  getSlhDsaBackend,
  resetSlhDsaProvider,
  setSlhDsaProvider,
} from "../../../../src/core/crypto/backend/slhDsaRegistry.js";
import type { SlhDsaBackend } from "../../../../src/core/crypto/backend/types.js";
import { Ed25519PrivateKey, Ed25519PublicKey, Ed25519Signature } from "../../../../src/core/crypto/ed25519.js";
import { EncryptionKey } from "../../../../src/core/crypto/encryption/ciphertext.js";
import { Secp256k1PrivateKey, Secp256k1Signature } from "../../../../src/core/crypto/secp256k1.js";
import { Secp256r1PrivateKey, Secp256r1PublicKey, Secp256r1Signature } from "../../../../src/core/crypto/secp256r1.js";
import { SlhDsaSha2128sPrivateKey, SlhDsaSha2128sSignature } from "../../../../src/core/crypto/slhDsaSha2128s.js";
import { Hex } from "../../../../src/core/hex.js";
import { MoveString } from "../../../../src/bcs/serializable/moveStructs.js";
import { Network } from "../../../../src/utils/apiEndpoints.js";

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

describe("Native vs Noble CoreCryptoBackend parity", () => {
  const nodeBackend = getCoreCrypto();
  const nobleBackend = createNobleCoreCrypto();
  const testConfig = new AptosConfig({ network: Network.LOCAL });

  afterEach(() => {
    resetCryptoProvider();
    resetSlhDsaProvider();
  });

  it("defaults to native node:crypto backend on Node.js", () => {
    expect(nodeBackend.name).toBe("node");
    expect(nobleBackend.name).toBe("noble");
  });

  it("matches hashing, HMAC, HKDF, PBKDF2, AES-128-GCM, and hex byte-for-byte with plain Uint8Array outputs", () => {
    const data = new TextEncoder().encode("aptos native platform crypto parity payload");
    const chunks = [data.subarray(0, 10), data.subarray(10, 25), data.subarray(25)];
    const key16 = new Uint8Array(16).map((_, i) => i + 1);
    const key32 = new Uint8Array(32).map((_, i) => i + 1);
    const nonce12 = new Uint8Array(12).map((_, i) => 200 + i);
    const salt = new TextEncoder().encode("salt-value");
    const info = new TextEncoder().encode("info-value");

    const nSha3 = nodeBackend.sha3_256(data);
    expectPlainUint8Array(nSha3);
    expect(nSha3).toEqual(nobleBackend.sha3_256(data));

    const nSha3Chunks = nodeBackend.sha3_256Chunks(chunks);
    expectPlainUint8Array(nSha3Chunks);
    expect(nSha3Chunks).toEqual(nobleBackend.sha3_256Chunks(chunks));
    expect(nSha3Chunks).toEqual(nSha3);

    const nSha256 = nodeBackend.sha256(data);
    expectPlainUint8Array(nSha256);
    expect(nSha256).toEqual(nobleBackend.sha256(data));

    const nSha512 = nodeBackend.sha512(data);
    expectPlainUint8Array(nSha512);
    expect(nSha512).toEqual(nobleBackend.sha512(data));

    const nHmac = nodeBackend.hmacSha512(key32, data);
    expectPlainUint8Array(nHmac);
    expect(nHmac).toEqual(nobleBackend.hmacSha512(key32, data));

    const nHkdf = nodeBackend.hkdfSha256(key32, salt, info, 32);
    expectPlainUint8Array(nHkdf);
    expect(nHkdf).toEqual(nobleBackend.hkdfSha256(key32, salt, info, 32));

    const nPbkdf2 = nodeBackend.pbkdf2Sha512("mnemonic phrase", "mnemonic", 2048, 64);
    expectPlainUint8Array(nPbkdf2);
    expect(nPbkdf2).toEqual(nobleBackend.pbkdf2Sha512("mnemonic phrase", "mnemonic", 2048, 64));

    const nAes = nodeBackend.aes128GcmEncrypt(key16, nonce12, data);
    expectPlainUint8Array(nAes);
    expect(nAes).toEqual(nobleBackend.aes128GcmEncrypt(key16, nonce12, data));

    const nRand = nodeBackend.randomBytes(32);
    expectPlainUint8Array(nRand);
    expect(nRand).toHaveLength(32);

    const hexStr = nodeBackend.bytesToHex(nSha3);
    expect(hexStr).toBe(nobleBackend.bytesToHex(nSha3));
    const decoded = nodeBackend.hexToBytes(hexStr);
    expectPlainUint8Array(decoded);
    expect(decoded).toEqual(nSha3);
  });

  it("rejects invalid hex strings on both node and noble backends (never silently truncating)", () => {
    for (const backend of [nodeBackend, nobleBackend]) {
      expect(() => backend.hexToBytes("00zz")).toThrow('non-hex character "zz" at index 2');
      expect(() => backend.hexToBytes("abc")).toThrow("even number");
    }
  });

  it("cross-verifies Ed25519 across node, noble, and WebCrypto async paths and rejects non-canonical S", async () => {
    const seed = new Uint8Array(32).map((_, i) => (i * 7 + 3) & 0xff);
    const message = new TextEncoder().encode("ed25519 cross-backend test");

    setCryptoProvider(nodeBackend);
    const nodePriv = new Ed25519PrivateKey(seed, false);
    const nodePub = nodePriv.publicKey();
    const nodeSig = nodePriv.signBytes(message);
    expectPlainUint8Array(nodeSig.toUint8Array());

    setCryptoProvider(nobleBackend);
    const noblePriv = new Ed25519PrivateKey(seed, false);
    const noblePub = noblePriv.publicKey();
    const nobleSig = noblePriv.signBytes(message);

    // Ed25519 is deterministic: public keys and signatures must match byte-for-byte.
    expect(nodePub.toUint8Array()).toEqual(noblePub.toUint8Array());
    expect(nodeSig.toUint8Array()).toEqual(nobleSig.toUint8Array());

    // Cross-verify sync and async (WebCrypto on noble)
    expect(noblePub.verifyBytes({ message, signature: nodeSig })).toBe(true);
    expect(await noblePub.verifySignatureAsync({ aptosConfig: testConfig, message, signature: nodeSig })).toBe(true);

    setCryptoProvider(nodeBackend);
    expect(nodePub.verifyBytes({ message, signature: nobleSig })).toBe(true);
    expect(await nodePub.verifySignatureAsync({ aptosConfig: testConfig, message, signature: nobleSig })).toBe(true);

    // Non-canonical signature (S >= L) must be rejected on both backends (sync and async).
    const nonCanonicalBytes = new Uint8Array(nodeSig.toUint8Array());
    nonCanonicalBytes.fill(0xff, 32, 64);
    const nonCanonicalSig = new Ed25519Signature(nonCanonicalBytes);
    expect(nodePub.verifyBytes({ message, signature: nonCanonicalSig })).toBe(false);
    expect(await nodePub.verifySignatureAsync({ aptosConfig: testConfig, message, signature: nonCanonicalSig })).toBe(
      false,
    );

    setCryptoProvider(nobleBackend);
    expect(noblePub.verifyBytes({ message, signature: nonCanonicalSig })).toBe(false);
    expect(await noblePub.verifySignatureAsync({ aptosConfig: testConfig, message, signature: nonCanonicalSig })).toBe(
      false,
    );
  });

  it("cross-verifies Secp256k1 with canonical low-S enforcement, high-S rejection, and BIP-32 derivation parity", () => {
    const privBytes = new Uint8Array(32).map((_, i) => (i * 11 + 5) & 0xff);
    const message = new TextEncoder().encode("secp256k1 cross-backend test");

    setCryptoProvider(nodeBackend);
    const nodePriv = new Secp256k1PrivateKey(privBytes, false);
    const nodePub = nodePriv.publicKey();

    setCryptoProvider(nobleBackend);
    const noblePriv = new Secp256k1PrivateKey(privBytes, false);
    const noblePub = noblePriv.publicKey();
    const nobleSig = noblePriv.signBytes(message);

    expect(nodePub.toUint8Array()).toEqual(noblePub.toUint8Array());

    // Compressed public key decompression parity
    const compressed = new Uint8Array(33);
    compressed[0] = (nodePub.toUint8Array()[64] & 1) === 0 ? 0x02 : 0x03;
    compressed.set(nodePub.toUint8Array().subarray(1, 33), 1);
    expect(nodeBackend.secp256k1.decompressPublicKey(compressed)).toEqual(nodePub.toUint8Array());
    expect(nobleBackend.secp256k1.decompressPublicKey(compressed)).toEqual(nodePub.toUint8Array());

    // 32 consecutive native signatures must all be low-S and verify on BOTH backends.
    for (let i = 0; i < 32; i += 1) {
      setCryptoProvider(nodeBackend);
      const sig = nodePriv.signBytes(message);
      const sigBytes = sig.toUint8Array();
      expectPlainUint8Array(sigBytes);
      expect(isCanonicalLowSSignature(sigBytes, SECP256K1_N, SECP256K1_HALF_N)).toBe(true);
      expect(nodePub.verifyBytes({ message, signature: sig })).toBe(true);

      setCryptoProvider(nobleBackend);
      expect(noblePub.verifyBytes({ message, signature: sig })).toBe(true);
    }

    // Noble signature verifies on node; high-S malleable counterpart rejected on BOTH.
    const highSSig = new Secp256k1Signature(makeHighSSignature(nobleSig.toUint8Array(), SECP256K1_N));
    setCryptoProvider(nodeBackend);
    expect(nodePub.verifyBytes({ message, signature: nobleSig })).toBe(true);
    expect(nodePub.verifyBytes({ message, signature: highSSig })).toBe(false);

    setCryptoProvider(nobleBackend);
    expect(noblePub.verifyBytes({ message, signature: highSSig })).toBe(false);

    // BIP-32/BIP-44 derivation parity across hardened and non-hardened paths.
    const seed = nodeBackend.pbkdf2Sha512(
      "shoot island position soft burden budget tooth cruel issue economy destroy above",
      "mnemonic",
      2048,
      64,
    );
    for (const path of ["m/44'/637'/0'/0'/0'", "m/44'/637'/0'/0/0", "m/44'/60'/0'/0/5", "m/0/1'/2/3'"]) {
      const nodeDerived = nodeBackend.secp256k1.deriveBip32PrivateKey(path, seed);
      const nobleDerived = nobleBackend.secp256k1.deriveBip32PrivateKey(path, seed);
      expectPlainUint8Array(nodeDerived);
      expect(nodeDerived).toEqual(nobleDerived);
    }
  });

  it("cross-verifies Secp256r1 with canonical low-S enforcement, high-S rejection, and signature range checks", () => {
    const privBytes = new Uint8Array(32).map((_, i) => (i * 13 + 7) & 0xff);
    const message = new TextEncoder().encode("secp256r1 cross-backend test");

    setCryptoProvider(nodeBackend);
    const nodePriv = new Secp256r1PrivateKey(privBytes, false);
    const nodePub = nodePriv.publicKey();

    setCryptoProvider(nobleBackend);
    const noblePriv = new Secp256r1PrivateKey(privBytes, false);
    const noblePub = noblePriv.publicKey();
    const nobleSig = noblePriv.signBytes(message);

    expect(nodePub.toUint8Array()).toEqual(noblePub.toUint8Array());

    // Compressed public key decompression parity
    const compressed = new Uint8Array(33);
    compressed[0] = (nodePub.toUint8Array()[64] & 1) === 0 ? 0x02 : 0x03;
    compressed.set(nodePub.toUint8Array().subarray(1, 33), 1);
    expect(new Secp256r1PublicKey(compressed).toUint8Array()).toEqual(nodePub.toUint8Array());

    for (let i = 0; i < 32; i += 1) {
      setCryptoProvider(nodeBackend);
      const sig = nodePriv.signBytes(message);
      const sigBytes = sig.toUint8Array();
      expectPlainUint8Array(sigBytes);
      expect(isCanonicalLowSSignature(sigBytes, SECP256R1_N, SECP256R1_HALF_N)).toBe(true);
      expect(nodePub.verifyBytes({ message, signature: sig })).toBe(true);

      setCryptoProvider(nobleBackend);
      expect(noblePub.verifyBytes({ message, signature: sig })).toBe(true);
    }

    // High-S malleable counterpart rejected on BOTH backends.
    const highSSig = new Secp256r1Signature(makeHighSSignature(nobleSig.toUint8Array(), SECP256R1_N));
    setCryptoProvider(nodeBackend);
    expect(nodePub.verifyBytes({ message, signature: nobleSig })).toBe(true);
    expect(nodePub.verifyBytes({ message, signature: highSSig })).toBe(false);

    setCryptoProvider(nobleBackend);
    expect(noblePub.verifyBytes({ message, signature: highSSig })).toBe(false);

    // Out-of-range Secp256r1Signature values rejected
    expect(() => new Secp256r1Signature(new Uint8Array(64))).toThrow("out of range");
    const rEqualsN = new Uint8Array(64);
    rEqualsN.set(bigIntToBytesBE32(SECP256R1_N), 0);
    rEqualsN[63] = 1;
    expect(() => new Secp256r1Signature(rEqualsN)).toThrow("out of range");
  });

  it("supports partial setCryptoProvider overrides and invalidates cached key handles on provider change", () => {
    const customSha3 = vi.fn((data: Uint8Array) => nodeBackend.sha3_256(data));
    setCryptoProvider({ sha3_256: customSha3 });

    const digest = getCoreCrypto().sha3_256(new Uint8Array([1, 2, 3]));
    expect(customSha3).toHaveBeenCalledTimes(1);
    expect(digest).toEqual(nobleBackend.sha3_256(new Uint8Array([1, 2, 3])));

    // Reusing an existing key instance after swapping provider must not pass stale handles.
    resetCryptoProvider();
    const priv = Ed25519PrivateKey.generate();
    const pub = priv.publicKey();
    const msg = new Uint8Array([9, 8, 7]);
    const sig1 = priv.signBytes(msg);
    expect(pub.verifyBytes({ message: msg, signature: sig1 })).toBe(true);

    setCryptoProvider(nobleBackend);
    const sig2 = priv.signBytes(msg);
    expect(sig2.toUint8Array()).toEqual(sig1.toUint8Array());
    expect(pub.verifyBytes({ message: msg, signature: sig2 })).toBe(true);
  });

  it("encrypts batch-encrypted ciphertexts via encryptAsync with valid Ed25519 signatures on both node and noble/WebCrypto", async () => {
    const G2 = bls12_381.G2.Point;
    const encKey = new EncryptionKey(G2.BASE.multiply(3n), G2.BASE.multiply(5n));
    const plaintext = new MoveString("hello encrypted aptos");
    const associatedData = new MoveString("aad-context");

    for (const backend of [nodeBackend, nobleBackend]) {
      setCryptoProvider(backend);
      const ct = await encKey.encryptAsync(plaintext, associatedData);
      const toSignSerializer = new Serializer();
      ct.bibeCt.serialize(toSignSerializer);
      toSignSerializer.serializeBytes(ct.associatedDataBytes);
      const toSign = toSignSerializer.toUint8Array();

      const vk = new Ed25519PublicKey(ct.vk);
      const sig = new Ed25519Signature(ct.signature);
      expect(vk.verifyBytes({ message: toSign, signature: sig })).toBe(true);
    }
  });
});

describe("SLH-DSA native backend capability probing and dispatch", () => {
  afterEach(() => {
    resetSlhDsaProvider();
  });

  function makeFakeSecretKey(seed: Uint8Array): Uint8Array {
    // FIPS 205 layout: SK = SK.seed(16) || SK.prf(16) || PK.seed(16) || PK.root(16)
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
      createPrivateKey: vi.fn((input: unknown) => {
        const inp = input as { format: string; key: Uint8Array };
        if (inp.format === "raw-private") {
          if (mode !== "raw") throw new Error("raw-private unsupported");
          return { rawKey: new Uint8Array(inp.key) };
        }
        return { rawKey: new Uint8Array(inp.key.subarray(inp.key.length - 64)) };
      }),
      createPublicKey: vi.fn((input: unknown) => {
        const inp = input as { format: string; key: Uint8Array };
        if (inp.format === "raw-public") {
          if (mode !== "raw") throw new Error("raw-public unsupported");
          return { rawKey: new Uint8Array(inp.key) };
        }
        return { rawKey: new Uint8Array(inp.key.subarray(inp.key.length - 32)) };
      }),
      sign: signSpy,
      verify: verifySpy,
    } as unknown as NodeCryptoModule;

    return { mockMod, signSpy, verifySpy };
  }

  it.each(["raw", "der"] as const)(
    "uses native node:crypto verify and hedged sign in %s mode while routing deterministic sign and seed expansion to fallback",
    async (mode) => {
      const { mockMod, signSpy, verifySpy } = createMockSlhNodeCrypto(mode);
      const fallback = createStubFallback();

      const backend = createNodeSlhDsaBackend(mockMod, fallback);
      setSlhDsaProvider(backend);
      expect(getSlhDsaBackend().name).toBe("node");

      const seed = new Uint8Array(48).map((_, i) => i + 1);
      const priv = new SlhDsaSha2128sPrivateKey(seed, false);
      const pub = priv.publicKey();
      expect(fallback.expandSeedToSecretKey).toHaveBeenCalledTimes(1);

      const message = new TextEncoder().encode("slh-dsa native dispatch test");
      signSpy.mockClear();
      verifySpy.mockClear();
      vi.mocked(fallback.sign).mockClear();

      // First sign() triggers the one-time lazy probe, then subsequent sign()/verify() calls reuse the cached probe & handle.
      const firstSig = priv.sign(message);
      expectPlainUint8Array(firstSig.toUint8Array());
      expect(firstSig.toUint8Array()[0]).toBe(0x11);
      expect(pub.verifySignature({ message, signature: firstSig })).toBe(true);

      signSpy.mockClear();
      verifySpy.mockClear();
      vi.mocked(fallback.sign).mockClear();

      // Default sign() -> native node:crypto hedged sign (1 native call, cached probe & handle)
      const hedgedSig = priv.sign(message);
      expect(signSpy).toHaveBeenCalledTimes(1);
      expect(hedgedSig.toUint8Array()[0]).toBe(0x11);
      expectPlainUint8Array(hedgedSig.toUint8Array());
      expect(pub.verifySignature({ message, signature: hedgedSig })).toBe(true);
      expect(verifySpy).toHaveBeenCalledTimes(1);

      // Explicit { deterministic: true } -> fallback (does NOT call native hedged signSpy)
      signSpy.mockClear();
      vi.mocked(fallback.sign).mockClear();
      const detSig1 = priv.sign(message, { deterministic: true });
      const detSig2 = priv.sign(message, { deterministic: true });
      expect(signSpy).toHaveBeenCalledTimes(0);
      expect(fallback.sign).toHaveBeenCalledTimes(2);
      expect(detSig1.toUint8Array()[0]).toBe(0x22);
      expect(Hex.fromHexInput(detSig1.toUint8Array()).toString()).toBe(
        Hex.fromHexInput(detSig2.toUint8Array()).toString(),
      );
      expect(pub.verifySignature({ message, signature: detSig1 })).toBe(true);

      // Async verify delegates cleanly
      expect(
        await pub.verifySignatureAsync({
          aptosConfig: new AptosConfig({ network: Network.LOCAL }),
          message,
          signature: new SlhDsaSha2128sSignature(detSig1.toUint8Array()),
        }),
      ).toBe(true);
    },
  );
});
