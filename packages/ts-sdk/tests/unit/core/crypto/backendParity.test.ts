// Copyright © Aptos Foundation
// SPDX-License-Identifier: Apache-2.0

/**
 * Differential tests between the native `node:crypto` provider and the pure-JS
 * `@noble/*` provider.
 *
 * The native provider under test is built with a fallback that THROWS for every
 * primitive the native provider is expected to implement itself, so a silent
 * fallback to noble (which would make parity trivially true) fails the test.
 * The only delegations allowed are the ones that are noble by design:
 * deterministic RFC 6979 ECDSA signing, and SLH-DSA key expansion / signing.
 *
 * `node:crypto` is imported directly (not via `process.getBuiltinModule`) so this
 * file also runs under `pnpm unit-test:noble`, where the SDK itself uses noble.
 */

import * as nodeCryptoModule from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ed25519 } from "@noble/curves/ed25519.js";
import { p256 } from "@noble/curves/nist.js";
import { secp256k1 } from "@noble/curves/secp256k1.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { describe, expect, it } from "vitest";
import {
  bigIntToBytesBE32,
  bytesToBigIntBE,
  createNobleCrypto,
  createNodeCrypto,
  type CryptoProvider,
  ED25519_SMALL_ORDER_ENCODINGS,
  GENERATOR_UNCOMPRESSED_HEX,
  type EcdsaCurveProvider,
  isCanonicalLowSSignature,
  isSecp256k1NativeUnsafeRuntime,
  nativeCrypto,
  type NodeCryptoLike,
  SECP256K1_HALF_N,
  SECP256K1_N,
  SECP256R1_HALF_N,
  SECP256R1_N,
} from "../../../../src/core/crypto/nativeCrypto.js";
import { Secp256r1Signature } from "../../../../src/core/crypto/secp256r1.js";
import {
  createNobleMlDsa44Backend,
  createNodeMlDsa44Backend,
  mlDsa44Backend,
  type MlDsa44Backend,
  type NodeMlDsaCryptoLike,
  probeNodeMlDsa44,
} from "../../../../src/core/crypto/mlDsa44Backend.js";
import {
  createNobleSlhDsaBackend,
  createNodeSlhDsaBackend,
  type NodeSlhCryptoLike,
  probeNodeSlhDsa,
  slhDsaBackend,
  type SlhDsaBackend,
} from "../../../../src/core/crypto/slhDsaBackend.js";

const nc = nodeCryptoModule as unknown as NodeCryptoLike;
const noble = createNobleCrypto();

function forbidden(path: string): never {
  throw new Error(`native provider fell back to noble for ${path}`);
}

/** Fallback that only allows the delegations that are noble by design. */
function strictFallback(): CryptoProvider {
  const curve = (name: "secp256k1" | "secp256r1"): EcdsaCurveProvider => ({
    randomSecretKey: () => forbidden(`${name}.randomSecretKey`),
    getPublicKey: () => forbidden(`${name}.getPublicKey`),
    decompressPublicKey: () => forbidden(`${name}.decompressPublicKey`),
    signSha3: (message, privateKey) => noble[name].signSha3(message, privateKey),
    verifySha3: () => forbidden(`${name}.verifySha3`),
    verifySha256: () => forbidden(`${name}.verifySha256`),
  });
  return {
    name: "strict-fallback",
    sha3_256: () => forbidden("sha3_256"),
    sha3_256Chunks: () => forbidden("sha3_256Chunks"),
    sha256: () => forbidden("sha256"),
    sha512: () => forbidden("sha512"),
    hmacSha512: () => forbidden("hmacSha512"),
    hkdfSha256: () => forbidden("hkdfSha256"),
    hkdfSha512: () => forbidden("hkdfSha512"),
    pbkdf2Sha512: () => forbidden("pbkdf2Sha512"),
    // The AES-GCM capability probe compares against the fallback once.
    aes128GcmEncrypt: (key, nonce, plaintext) => noble.aes128GcmEncrypt(key, nonce, plaintext),
    randomBytes: () => forbidden("randomBytes"),
    ed25519: {
      randomSecretKey: () => forbidden("ed25519.randomSecretKey"),
      getPublicKey: () => forbidden("ed25519.getPublicKey"),
      sign: () => forbidden("ed25519.sign"),
      verify: () => forbidden("ed25519.verify"),
    },
    secp256k1: curve("secp256k1"),
    secp256r1: curve("secp256r1"),
  };
}

const native = createNodeCrypto(nc, strictFallback());

const rand = (n: number) => noble.randomBytes(n);
const LENGTHS = [0, 1, 31, 32, 33, 55, 56, 63, 64, 65, 127, 128, 129, 135, 136, 137, 1000, 4096];

function concat(...parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let offset = 0;
  for (const p of parts) {
    out.set(p, offset);
    offset += p.length;
  }
  return out;
}

function flipBit(bytes: Uint8Array, index: number): Uint8Array {
  const out = bytes.slice();
  out[index] ^= 0x01;
  return out;
}

function expectPlainUint8Array(bytes: Uint8Array): void {
  expect(Object.getPrototypeOf(bytes)).toBe(Uint8Array.prototype);
}

/** Asserts identical bytes from both providers, and that native returns a plain Uint8Array. */
function expectSameBytes(label: string, nativeOut: Uint8Array, nobleOut: Uint8Array): void {
  expectPlainUint8Array(nativeOut);
  expect({ label, bytes: Buffer.from(nativeOut).toString("hex") }).toEqual({
    label,
    bytes: Buffer.from(nobleOut).toString("hex"),
  });
}

type VerifyCase = { label: string; expected: boolean; run: (p: CryptoProvider) => boolean };

/** Every case must produce `expected` on BOTH providers. */
function expectVerifyParity(cases: VerifyCase[]): void {
  const results = cases.map((c) => ({ label: c.label, native: c.run(native), noble: c.run(noble) }));
  expect(results).toEqual(cases.map((c) => ({ label: c.label, native: c.expected, noble: c.expected })));
}

describe("active provider selection", () => {
  it("uses native node:crypto by default and noble under unit-test:noble", () => {
    const expected = process.env.APTOS_SDK_TEST_CRYPTO === "noble" ? "noble" : "node";
    expect(nativeCrypto.name).toBe(expected);
    expect(slhDsaBackend.name).toBe(expected);
    expect(mlDsa44Backend.name).toBe(expected);
  });
});

describe("hashes, MACs, KDFs, and AES-GCM: native vs noble byte-for-byte", () => {
  it.each(LENGTHS)("SHA3-256, SHA-256, SHA-512 for %i-byte input", (len) => {
    const data = rand(len);
    expectSameBytes("sha3_256", native.sha3_256(data), noble.sha3_256(data));
    expectSameBytes("sha256", native.sha256(data), noble.sha256(data));
    expectSameBytes("sha512", native.sha512(data), noble.sha512(data));
  });

  it("SHA3-256 over chunked input matches one-shot hashing for random splits", () => {
    for (let i = 0; i < 25; i += 1) {
      const data = rand(i * 37);
      const chunks: Uint8Array[] = [];
      let offset = 0;
      while (offset < data.length) {
        const size = 1 + (rand(1)[0] % 50);
        chunks.push(data.subarray(offset, offset + size));
        offset += size;
      }
      const oneShot = noble.sha3_256(data);
      expectSameBytes(`chunks#${i}`, native.sha3_256Chunks(chunks), oneShot);
      expectSameBytes(`chunks#${i} noble`, noble.sha3_256Chunks(chunks), oneShot);
    }
  });

  it.each([0, 1, 32, 64, 127, 128, 129, 200])("HMAC-SHA512 with a %i-byte key", (keyLen) => {
    for (const len of [0, 1, 37, 128, 1000]) {
      const key = rand(keyLen);
      const data = rand(len);
      expectSameBytes(`hmac k${keyLen} d${len}`, native.hmacSha512(key, data), noble.hmacSha512(key, data));
    }
  });

  it("HKDF-SHA256 across salt, info, and output lengths", () => {
    for (const saltLen of [0, 16, 32, 100]) {
      for (const infoLen of [0, 10, 255]) {
        for (const outLen of [1, 16, 32, 42, 64, 255]) {
          const ikm = rand(32);
          const salt = rand(saltLen);
          const info = rand(infoLen);
          expectSameBytes(
            `hkdf s${saltLen} i${infoLen} o${outLen}`,
            native.hkdfSha256(ikm, salt, info, outLen),
            noble.hkdfSha256(ikm, salt, info, outLen),
          );
        }
      }
    }
  });

  it("HKDF-SHA512 across salt, info, and output lengths", () => {
    for (const saltLen of [0, 16, 26, 64, 200]) {
      for (const infoLen of [0, 10, 54, 255]) {
        for (const outLen of [1, 32, 48, 64, 65, 128, 255]) {
          const ikm = rand(32);
          const salt = rand(saltLen);
          const info = rand(infoLen);
          expectSameBytes(
            `hkdf-sha512 s${saltLen} i${infoLen} o${outLen}`,
            native.hkdfSha512(ikm, salt, info, outLen),
            noble.hkdfSha512(ikm, salt, info, outLen),
          );
        }
      }
    }
  });

  it("PBKDF2-SHA512 (BIP-39 seed derivation) including NFKD-normalized Unicode", () => {
    const passwords = [
      "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about",
      "",
      "pässwörd ﾃｽﾄ".normalize("NFKD"),
      "emoji 🔑 key",
    ];
    for (const password of passwords) {
      for (const salt of ["mnemonic", "mnemonicTREZOR", ""]) {
        expectSameBytes(
          `pbkdf2 ${password}/${salt}`,
          native.pbkdf2Sha512(password, salt, 2048, 64),
          noble.pbkdf2Sha512(password, salt, 2048, 64),
        );
      }
    }
  });

  it.each(LENGTHS)("AES-128-GCM for %i-byte plaintext", (len) => {
    const key = rand(16);
    const nonce = rand(12);
    const plaintext = rand(len);
    expectSameBytes(
      "aes128gcm",
      native.aes128GcmEncrypt(key, nonce, plaintext),
      noble.aes128GcmEncrypt(key, nonce, plaintext),
    );
  });

  it("falls back to noble AES-128-GCM when node:crypto lacks the cipher", () => {
    const withoutAes: NodeCryptoLike = {
      ...nc,
      createCipheriv: () => {
        throw new Error("Unknown cipher");
      },
    };
    const provider = createNodeCrypto(withoutAes, noble);
    const key = rand(16);
    const nonce = rand(12);
    const data = rand(50);
    expect(provider.aes128GcmEncrypt(key, nonce, data)).toEqual(noble.aes128GcmEncrypt(key, nonce, data));
  });

  it("handles a partial node:crypto provider by probing hashing, HMAC, KDFs, AES-GCM, and randomBytes independently", () => {
    const data = new TextEncoder().encode("partial node:crypto provider test");
    const chunks = [data.subarray(0, 8), data.subarray(8)];
    const key = rand(32);
    const key16 = rand(16);
    const nonce12 = rand(12);
    const salt = new TextEncoder().encode("salt");
    const info = new TextEncoder().encode("info");

    // Provider with ONLY sha256 working via createHash (sha3-256 and sha512 throw),
    // and no createHmac, hkdfSync, pbkdf2Sync, createCipheriv, or randomBytes.
    let sha256Calls = 0;
    const partial = {
      createHash(algorithm: string) {
        if (algorithm === "sha256") {
          sha256Calls += 1;
          return nc.createHash("sha256");
        }
        throw new Error(`Digest method not supported: ${algorithm}`);
      },
    } as unknown as NodeCryptoLike;

    const provider = createNodeCrypto(partial, noble);

    // sha256 uses native createHash; sha3-256 and sha512 fall back independently.
    expectSameBytes("partial sha256", provider.sha256(data), noble.sha256(data));
    expect(sha256Calls).toBeGreaterThanOrEqual(2); // probe + actual call
    expectSameBytes("partial sha3_256", provider.sha3_256(data), noble.sha3_256(data));
    expectSameBytes("partial sha3_256Chunks", provider.sha3_256Chunks(chunks), noble.sha3_256Chunks(chunks));
    expectSameBytes("partial sha512", provider.sha512(data), noble.sha512(data));

    // Missing createHmac, hkdfSync, pbkdf2Sync, createCipheriv, and randomBytes fall back cleanly.
    expectSameBytes("partial hmacSha512", provider.hmacSha512(key, data), noble.hmacSha512(key, data));
    expectSameBytes(
      "partial hkdfSha256",
      provider.hkdfSha256(key, salt, info, 32),
      noble.hkdfSha256(key, salt, info, 32),
    );
    expectSameBytes(
      "partial hkdfSha512",
      provider.hkdfSha512(key, salt, info, 48),
      noble.hkdfSha512(key, salt, info, 48),
    );
    expectSameBytes(
      "partial pbkdf2Sha512",
      provider.pbkdf2Sha512("mnemonic phrase", "mnemonic", 2048, 64),
      noble.pbkdf2Sha512("mnemonic phrase", "mnemonic", 2048, 64),
    );
    expectSameBytes(
      "partial aes128GcmEncrypt",
      provider.aes128GcmEncrypt(key16, nonce12, data),
      noble.aes128GcmEncrypt(key16, nonce12, data),
    );
    const bytes = provider.randomBytes(32);
    expectPlainUint8Array(bytes);
    expect(bytes).toHaveLength(32);
    expect(provider.ed25519.randomSecretKey()).toHaveLength(32);
    expect(provider.secp256k1.randomSecretKey()).toHaveLength(32);
    expect(provider.secp256r1.randomSecretKey()).toHaveLength(32);

    // Reverse: sha512 works natively while sha256 and sha3-256 throw.
    let sha512Calls = 0;
    const sha512Only = {
      createHash(algorithm: string) {
        if (algorithm === "sha512") {
          sha512Calls += 1;
          return nc.createHash("sha512");
        }
        throw new Error(`Digest method not supported: ${algorithm}`);
      },
    } as unknown as NodeCryptoLike;
    const sha512Provider = createNodeCrypto(sha512Only, noble);
    expectSameBytes("sha512Only sha512", sha512Provider.sha512(data), noble.sha512(data));
    expect(sha512Calls).toBeGreaterThanOrEqual(2);
    expectSameBytes("sha512Only sha256", sha512Provider.sha256(data), noble.sha256(data));
    expectSameBytes("sha512Only sha3_256", sha512Provider.sha3_256(data), noble.sha3_256(data));
  });

  it("CSPRNG returns plain Uint8Arrays of the requested length", () => {
    for (const len of [0, 1, 12, 32, 128]) {
      const bytes = native.randomBytes(len);
      expectPlainUint8Array(bytes);
      expect(bytes).toHaveLength(len);
    }
  });

  it("zeroes temporary Ed25519 PKCS#8 DER buffers after native import", () => {
    const capturedBuffers: Uint8Array[] = [];
    const spyingNc: NodeCryptoLike = {
      ...nc,
      createPrivateKey(input) {
        capturedBuffers.push(input.key);
        return nc.createPrivateKey(input);
      },
    };
    const provider = createNodeCrypto(spyingNc, noble);
    const sk = rand(32);
    const msg = rand(16);
    provider.ed25519.getPublicKey(sk);
    provider.ed25519.sign(msg, sk);
    expect(capturedBuffers.length).toBeGreaterThanOrEqual(2);
    // The last captured buffer is the real key import (after the probe).
    const importedDer = capturedBuffers[capturedBuffers.length - 1];
    expect(importedDer.every((b) => b === 0)).toBe(true);
  });

  it("skips native secp256k1 ECDH probing on affected Deno < 2.9 runtimes", () => {
    expect(isSecp256k1NativeUnsafeRuntime("2.6.8")).toBe(true);
    expect(isSecp256k1NativeUnsafeRuntime("2.8.9")).toBe(true);
    expect(isSecp256k1NativeUnsafeRuntime("1.46.0")).toBe(true);
    expect(isSecp256k1NativeUnsafeRuntime("2.9.0")).toBe(false);
    expect(isSecp256k1NativeUnsafeRuntime("2.9.9")).toBe(false);
    expect(isSecp256k1NativeUnsafeRuntime("3.0.0")).toBe(false);

    const g = globalThis as { Deno?: { version?: { deno?: string } } };
    const prevDeno = g.Deno;
    let ecdhCalled = false;
    try {
      g.Deno = { version: { deno: "2.6.8" } };
      const guardedNc: NodeCryptoLike = {
        ...nc,
        createECDH(curveName) {
          ecdhCalled = true;
          return nc.createECDH(curveName);
        },
      };
      const provider = createNodeCrypto(guardedNc, noble);
      const sk = provider.secp256k1.randomSecretKey();
      const pk = provider.secp256k1.getPublicKey(sk);
      expect(ecdhCalled).toBe(false);
      expect(pk).toEqual(noble.secp256k1.getPublicKey(sk));
    } finally {
      if (prevDeno === undefined) delete g.Deno;
      else g.Deno = prevDeno;
    }
  });
});

describe("Ed25519: native vs noble", () => {
  it("derives identical public keys and identical (RFC 8032 deterministic) signatures", () => {
    for (let i = 0; i < 50; i += 1) {
      const sk = i === 0 ? new Uint8Array(32) : native.ed25519.randomSecretKey();
      const message = rand(i * 13);
      const pk = native.ed25519.getPublicKey(sk);
      expectSameBytes(`pk#${i}`, pk, noble.ed25519.getPublicKey(sk));
      const sig = native.ed25519.sign(message, sk);
      expectSameBytes(`sig#${i}`, sig, noble.ed25519.sign(message, sk));
      expectSameBytes(`sig#${i} vs @noble/curves`, sig, ed25519.sign(message, sk));
    }
  });

  it("agrees on accept/reject for a corpus of valid, malformed, and malicious signatures", () => {
    const sk = native.ed25519.randomSecretKey();
    const pk = native.ed25519.getPublicKey(sk);
    const otherPk = native.ed25519.getPublicKey(native.ed25519.randomSecretKey());
    const msg = rand(64);
    const sig = native.ed25519.sign(msg, sk);
    const L = ed25519.Point.Fn.ORDER;
    const sPlusL = bigIntToBytesBE32(bytesToBigIntBE(sig.slice(32).reverse()) + L).reverse();
    const identity = Uint8Array.from(Buffer.from(ED25519_SMALL_ORDER_ENCODINGS[0], "hex"));

    const cases: VerifyCase[] = [
      { label: "valid", expected: true, run: (p) => p.ed25519.verify(sig, msg, pk) },
      {
        label: "valid, empty message",
        expected: true,
        run: (p) => p.ed25519.verify(p.ed25519.sign(new Uint8Array(), sk), new Uint8Array(), pk),
      },
      { label: "wrong message", expected: false, run: (p) => p.ed25519.verify(sig, flipBit(msg, 0), pk) },
      { label: "wrong public key", expected: false, run: (p) => p.ed25519.verify(sig, msg, otherPk) },
      {
        label: "S + L (non-canonical S)",
        expected: false,
        run: (p) => p.ed25519.verify(concat(sig.subarray(0, 32), sPlusL), msg, pk),
      },
      {
        label: "identity key forgery",
        expected: false,
        run: (p) => p.ed25519.verify(concat(identity, new Uint8Array(32)), msg, identity),
      },
      { label: "short signature", expected: false, run: (p) => p.ed25519.verify(sig.subarray(0, 63), msg, pk) },
      { label: "short public key", expected: false, run: (p) => p.ed25519.verify(sig, msg, pk.subarray(0, 31)) },
      { label: "all-zero signature", expected: false, run: (p) => p.ed25519.verify(new Uint8Array(64), msg, pk) },
    ];
    for (const i of [0, 1, 31, 32, 33, 63]) {
      cases.push({
        label: `signature bit flip @${i}`,
        expected: false,
        run: (p) => p.ed25519.verify(flipBit(sig, i), msg, pk),
      });
    }
    for (const enc of ED25519_SMALL_ORDER_ENCODINGS) {
      const small = Uint8Array.from(Buffer.from(enc, "hex"));
      cases.push({
        label: `small-order A ${enc.slice(0, 8)}`,
        expected: false,
        run: (p) => p.ed25519.verify(sig, msg, small),
      });
      cases.push({
        label: `small-order R ${enc.slice(0, 8)}`,
        expected: false,
        run: (p) => p.ed25519.verify(concat(small, sig.subarray(32)), msg, pk),
      });
    }
    expectVerifyParity(cases);
  });

  it("agrees with each other on random garbage (fuzz)", () => {
    const sk = native.ed25519.randomSecretKey();
    const pk = native.ed25519.getPublicKey(sk);
    for (let i = 0; i < 200; i += 1) {
      const msg = rand(i % 40);
      const sig = i % 2 === 0 ? rand(64) : flipBit(native.ed25519.sign(msg, sk), i % 64);
      const key = i % 3 === 0 ? rand(32) : pk;
      expect({ i, native: native.ed25519.verify(sig, msg, key) }).toEqual({
        i,
        native: noble.ed25519.verify(sig, msg, key),
      });
    }
  });
});

const ecdsaCurves = [
  { name: "secp256k1", n: SECP256K1_N, halfN: SECP256K1_HALF_N, lib: secp256k1 },
  { name: "secp256r1", n: SECP256R1_N, halfN: SECP256R1_HALF_N, lib: p256 },
] as const;

describe.each(ecdsaCurves)("$name ECDSA (SHA3-256): native vs noble", ({ name, n, halfN, lib }) => {
  const curve = (p: CryptoProvider) => p[name];

  it("uses the correct generator point in the convertKey capability probe", () => {
    const hex = GENERATOR_UNCOMPRESSED_HEX[name === "secp256k1" ? "secp256k1" : "prime256v1"];
    expect(hex).toBe(Buffer.from(lib.Point.BASE.toBytes(false)).toString("hex"));
  });

  it.each([
    [
      "throws 'not implemented'",
      () => {
        throw new Error("ECDH.convertKey is not implemented");
      },
    ],
    ["is missing", undefined],
    ["returns the wrong point", () => new Uint8Array(65)],
  ] as const)("falls back to noble decompression when ECDH.convertKey %s", (_label, convertKey) => {
    const shim: NodeCryptoLike = { ...nc, ECDH: convertKey ? { convertKey } : undefined } as unknown as NodeCryptoLike;
    let fallbackCalls = 0;
    const provider = createNodeCrypto(shim, {
      ...noble,
      [name]: {
        ...noble[name],
        decompressPublicKey: (compressed: Uint8Array) => {
          fallbackCalls += 1;
          return noble[name].decompressPublicKey(compressed);
        },
      },
    });
    const pk = curve(native).getPublicKey(curve(native).randomSecretKey());
    const compressed = lib.Point.fromBytes(pk).toBytes(true);
    expectSameBytes("decompress via fallback", curve(provider).decompressPublicKey(compressed), pk);
    expect(fallbackCalls).toBe(1);
    // Verification and key derivation still go native.
    expect(curve(provider).getPublicKey(curve(native).randomSecretKey())).toHaveLength(65);
  });

  it("derives identical uncompressed public keys and decompresses both parities identically", () => {
    for (let i = 0; i < 50; i += 1) {
      const sk = curve(native).randomSecretKey();
      expect(bytesToBigIntBE(sk) > 0n && bytesToBigIntBE(sk) < n).toBe(true);
      const pk = curve(native).getPublicKey(sk);
      expectSameBytes(`pk#${i}`, pk, curve(noble).getPublicKey(sk));
      const compressed = lib.Point.fromBytes(pk).toBytes(true);
      expectSameBytes(`decompress#${i}`, curve(native).decompressPublicKey(compressed), pk);
      expectSameBytes(`decompress#${i} noble`, curve(noble).decompressPublicKey(compressed), pk);
    }
  });

  it("produces identical deterministic (RFC 6979), canonical low-S signatures", () => {
    for (let i = 0; i < 50; i += 1) {
      const sk = curve(native).randomSecretKey();
      const message = rand(i * 11);
      const sig = curve(native).signSha3(message, sk);
      expectSameBytes(`sig#${i}`, sig, curve(noble).signSha3(message, sk));
      expectSameBytes(`sig#${i} repeat`, curve(native).signSha3(message, sk), sig);
      expect(isCanonicalLowSSignature(sig, n, halfN)).toBe(true);
    }
  });

  it("accepts valid boundary scalars (1, n - 1) and rejects invalid scalars (0, n, n + 1, max) consistently", () => {
    const message = new TextEncoder().encode("scalar boundary test");
    for (const validScalar of [1n, n - 1n]) {
      const sk = bigIntToBytesBE32(validScalar);
      expectSameBytes(`boundary pk ${validScalar}`, curve(native).getPublicKey(sk), curve(noble).getPublicKey(sk));
      expectSameBytes(
        `boundary sig ${validScalar}`,
        curve(native).signSha3(message, sk),
        curve(noble).signSha3(message, sk),
      );
    }
    for (const invalidScalar of [0n, n, n + 1n, (1n << 256n) - 1n]) {
      const sk = bigIntToBytesBE32(invalidScalar);
      expect(() => curve(native).getPublicKey(sk)).toThrow();
      expect(() => curve(noble).getPublicKey(sk)).toThrow();
      expect(() => curve(native).signSha3(message, sk)).toThrow();
      expect(() => curve(noble).signSha3(message, sk)).toThrow();
    }
  });

  it("agrees on accept/reject for a corpus of valid, malformed, and malicious signatures", () => {
    const sk = curve(native).randomSecretKey();
    const pk = curve(native).getPublicKey(sk);
    const otherPk = curve(native).getPublicKey(curve(native).randomSecretKey());
    const msg = rand(64);
    const sig = curve(native).signSha3(msg, sk);
    const r = sig.subarray(0, 32);
    const s = bytesToBigIntBE(sig.subarray(32));
    const highS = concat(r, bigIntToBytesBE32(n - s));
    const notOnCurve = pk.slice();
    notOnCurve[64] ^= 0x01;

    const cases: VerifyCase[] = [
      { label: "valid", expected: true, run: (p) => curve(p).verifySha3(sig, msg, pk) },
      { label: "wrong message", expected: false, run: (p) => curve(p).verifySha3(sig, flipBit(msg, 3), pk) },
      { label: "wrong public key", expected: false, run: (p) => curve(p).verifySha3(sig, msg, otherPk) },
      { label: "high-S (malleated)", expected: false, run: (p) => curve(p).verifySha3(highS, msg, pk) },
      {
        label: "r = 0",
        expected: false,
        run: (p) => curve(p).verifySha3(concat(new Uint8Array(32), sig.subarray(32)), msg, pk),
      },
      { label: "s = 0", expected: false, run: (p) => curve(p).verifySha3(concat(r, new Uint8Array(32)), msg, pk) },
      {
        label: "r = n",
        expected: false,
        run: (p) => curve(p).verifySha3(concat(bigIntToBytesBE32(n), sig.subarray(32)), msg, pk),
      },
      { label: "short signature", expected: false, run: (p) => curve(p).verifySha3(sig.subarray(0, 63), msg, pk) },
      { label: "public key not on curve", expected: false, run: (p) => curve(p).verifySha3(sig, msg, notOnCurve) },
      {
        label: "compressed public key",
        expected: false,
        run: (p) => curve(p).verifySha3(sig, msg, lib.Point.fromBytes(pk).toBytes(true)),
      },
    ];
    for (const i of [0, 31, 32, 63]) {
      cases.push({
        label: `signature bit flip @${i}`,
        expected: false,
        run: (p) => curve(p).verifySha3(flipBit(sig, i), msg, pk),
      });
    }
    expectVerifyParity(cases);
  });

  it("agrees on verifySha256 (WebAuthn digest) for valid, malformed, and malicious signatures", () => {
    const sk = curve(native).randomSecretKey();
    const pk = curve(native).getPublicKey(sk);
    const otherPk = curve(native).getPublicKey(curve(native).randomSecretKey());
    const msg = rand(80);
    const sig = lib.sign(sha256(msg), sk, { prehash: false, lowS: true });
    const r = sig.subarray(0, 32);
    const s = bytesToBigIntBE(sig.subarray(32));
    const highS = concat(r, bigIntToBytesBE32(n - s));
    const cases: VerifyCase[] = [
      { label: "valid", expected: true, run: (p) => curve(p).verifySha256(sig, msg, pk) },
      { label: "SHA3 verify of SHA-256 sig", expected: false, run: (p) => curve(p).verifySha3(sig, msg, pk) },
      { label: "wrong message", expected: false, run: (p) => curve(p).verifySha256(sig, flipBit(msg, 3), pk) },
      { label: "wrong public key", expected: false, run: (p) => curve(p).verifySha256(sig, msg, otherPk) },
      { label: "high-S (malleated)", expected: false, run: (p) => curve(p).verifySha256(highS, msg, pk) },
      { label: "short signature", expected: false, run: (p) => curve(p).verifySha256(sig.subarray(0, 63), msg, pk) },
      {
        label: "s = 0",
        expected: false,
        run: (p) => curve(p).verifySha256(concat(r, new Uint8Array(32)), msg, pk),
      },
    ];
    for (const i of [0, 31, 32, 63]) {
      cases.push({
        label: `signature bit flip @${i}`,
        expected: false,
        run: (p) => curve(p).verifySha256(flipBit(sig, i), msg, pk),
      });
    }
    expectVerifyParity(cases);
  });

  it("agrees with each other on random garbage (fuzz)", () => {
    const sk = curve(native).randomSecretKey();
    const pk = curve(native).getPublicKey(sk);
    for (let i = 0; i < 100; i += 1) {
      const msg = rand(i % 40);
      const sig = i % 2 === 0 ? rand(64) : flipBit(curve(native).signSha3(msg, sk), i % 64);
      expect({ i, native: curve(native).verifySha3(sig, msg, pk) }).toEqual({
        i,
        native: curve(noble).verifySha3(sig, msg, pk),
      });
    }
  });
});

describe("Secp256r1Signature range validation", () => {
  it("rejects r or s outside [1, n)", () => {
    expect(() => new Secp256r1Signature(new Uint8Array(64))).toThrow("out of range");
    const rEqualsN = new Uint8Array(64);
    rEqualsN.set(bigIntToBytesBE32(SECP256R1_N), 0);
    rEqualsN[63] = 1;
    expect(() => new Secp256r1Signature(rEqualsN)).toThrow("out of range");
  });
});

// Native SLH-DSA-SHA2-128s verification needs Node.js >= 24.8 (OpenSSL 3.5).
const [major, minor] = process.versions.node.split(".").map(Number);
const hasNativeSlhDsa = major > 24 || (major === 24 && minor >= 8);
const nobleSlh = createNobleSlhDsaBackend();

function strictSlhFallback(): SlhDsaBackend {
  return {
    name: "strict-fallback",
    expandSeedToSecretKey: (seeds) => nobleSlh.expandSeedToSecretKey(seeds),
    getPublicKey: (sk) => nobleSlh.getPublicKey(sk),
    sign: (message, sk) => nobleSlh.sign(message, sk),
    verify: () => forbidden("slh-dsa verify"),
  };
}

describe.skipIf(!hasNativeSlhDsa)("SLH-DSA-SHA2-128s: native node:crypto vs noble", () => {
  const slhNc = nodeCryptoModule as unknown as NodeSlhCryptoLike;
  const fixture = JSON.parse(
    readFileSync(join(import.meta.dirname, "../../fixtures/slh_dsa_sha2_128s_vectors.json"), "utf-8"),
  );
  const v = fixture.signature_vector;
  const vectorPk = Uint8Array.from(Buffer.from(v.public_key_hex, "hex"));
  const vectorMsg = Uint8Array.from(Buffer.from(v.message_hex, "hex"));
  const vectorSig = Uint8Array.from(Buffer.from(v.deterministic_signature_hex, "hex"));

  // A deterministic signature from a fresh key (~1 s with noble), shared by the cases below.
  const seed = rand(48);
  const sk = nobleSlh.expandSeedToSecretKey(seed);
  const pk = nobleSlh.getPublicKey(sk);
  const msg = rand(100);
  const sig = nobleSlh.sign(msg, sk);

  type SlhCase = { label: string; expected: boolean; args: [Uint8Array, Uint8Array, Uint8Array] };

  function corpus(): SlhCase[] {
    const cases: SlhCase[] = [
      { label: "cross-SDK fixture vector", expected: true, args: [vectorSig, vectorMsg, vectorPk] },
      { label: "fresh deterministic signature", expected: true, args: [sig, msg, pk] },
      { label: "wrong message", expected: false, args: [sig, flipBit(msg, 0), pk] },
      { label: "empty message", expected: false, args: [sig, new Uint8Array(), pk] },
      { label: "wrong public key", expected: false, args: [sig, msg, vectorPk] },
      { label: "public key bit flip", expected: false, args: [sig, msg, flipBit(pk, 31)] },
      { label: "truncated signature", expected: false, args: [sig.subarray(0, 7855), msg, pk] },
      { label: "extended signature", expected: false, args: [concat(sig, new Uint8Array(1)), msg, pk] },
      { label: "short public key", expected: false, args: [sig, msg, pk.subarray(0, 31)] },
      { label: "all-zero signature", expected: false, args: [new Uint8Array(7856), msg, pk] },
    ];
    for (const i of [0, 15, 16, 1000, 7855]) {
      cases.push({ label: `signature bit flip @${i}`, expected: false, args: [flipBit(sig, i), msg, pk] });
    }
    return cases;
  }

  function expectSlhParity(nativeBackend: SlhDsaBackend): void {
    const cases = corpus();
    const results = cases.map((c) => ({
      label: c.label,
      native: nativeBackend.verify(...c.args),
      noble: nobleSlh.verify(...c.args),
    }));
    expect(results).toEqual(cases.map((c) => ({ label: c.label, native: c.expected, noble: c.expected })));
  }

  it("signs deterministically, matching the cross-SDK vector byte-for-byte", () => {
    const backend = createNodeSlhDsaBackend(slhNc, strictSlhFallback());
    const vectorSk = backend.expandSeedToSecretKey(Uint8Array.from(Buffer.from(v.seed_hex, "hex")));
    expect(Buffer.from(backend.getPublicKey(vectorSk)).toString("hex")).toBe(v.public_key_hex);
    expect(Buffer.from(backend.sign(vectorMsg, vectorSk)).toString("hex")).toBe(v.deterministic_signature_hex);
  });

  it("verifies natively with raw key import and agrees with noble on the corpus", () => {
    expect(probeNodeSlhDsa(slhNc)).toBe("raw");
    expectSlhParity(createNodeSlhDsaBackend(slhNc, strictSlhFallback()));
  });

  it("verifies natively with SPKI DER key import (Node.js 24.8 - 24.14) and agrees with noble", () => {
    const derOnly: NodeSlhCryptoLike = {
      createPublicKey: (input) => {
        if (input.format === "raw-public") throw new Error("raw-public unsupported");
        return slhNc.createPublicKey(input);
      },
      verify: (...args) => slhNc.verify(...args),
    };
    expect(probeNodeSlhDsa(derOnly)).toBe("der");
    expectSlhParity(createNodeSlhDsaBackend(derOnly, strictSlhFallback()));
  });
});

describe("SLH-DSA native capability probe", () => {
  it("reports unsupported when OpenSSL imports the key untyped (Node.js 22 behavior)", () => {
    // Node 22 accepts an SPKI with the unknown SLH-DSA OID as an untyped key whose
    // verify() returns false for everything; the probe must not treat that as support.
    const untyped: NodeSlhCryptoLike = {
      createPublicKey: (input) => {
        if (input.format === "raw-public") throw new Error("raw-public unsupported");
        return { asymmetricKeyType: undefined };
      },
      verify: () => false,
    };
    expect(probeNodeSlhDsa(untyped)).toBe("unsupported");

    let fallbackCalls = 0;
    const backend = createNodeSlhDsaBackend(untyped, {
      ...nobleSlh,
      verify: () => {
        fallbackCalls += 1;
        return true;
      },
    });
    expect(backend.verify(new Uint8Array(7856), new Uint8Array(1), new Uint8Array(32))).toBe(true);
    expect(fallbackCalls).toBe(1);
  });

  it.runIf(!hasNativeSlhDsa)("reports unsupported on this runtime's real node:crypto", () => {
    expect(probeNodeSlhDsa(nodeCryptoModule as unknown as NodeSlhCryptoLike)).toBe("unsupported");
  });
});

// Native ML-DSA-44 verification also needs Node.js >= 24.8 (OpenSSL 3.5).
const hasNativeMlDsa44 = hasNativeSlhDsa;
const nobleMlDsa44 = createNobleMlDsa44Backend();

function strictMlDsa44Fallback(): MlDsa44Backend {
  return {
    name: "strict-fallback",
    keygen: (seed) => nobleMlDsa44.keygen(seed),
    getPublicKey: (sk) => nobleMlDsa44.getPublicKey(sk),
    sign: (message, sk) => nobleMlDsa44.sign(message, sk),
    verify: () => forbidden("ml-dsa-44 verify"),
  };
}

describe.skipIf(!hasNativeMlDsa44)("ML-DSA-44: native node:crypto vs noble", () => {
  const mlDsaNc = nodeCryptoModule as unknown as NodeMlDsaCryptoLike;
  const fixture = JSON.parse(readFileSync(join(import.meta.dirname, "../../fixtures/ml_dsa_44_vectors.json"), "utf-8"));
  const v = fixture.signature_vector;
  const vectorPk = Uint8Array.from(Buffer.from(v.public_key_hex, "hex"));
  const vectorMsg = Uint8Array.from(Buffer.from(v.message_hex, "hex"));
  const vectorSig = Uint8Array.from(Buffer.from(v.deterministic_signature_hex, "hex"));

  const seed = rand(32);
  const { secretKey: sk, publicKey: pk } = nobleMlDsa44.keygen(seed);
  const msg = rand(100);
  const sig = nobleMlDsa44.sign(msg, sk);

  type MlDsaCase = { label: string; expected: boolean; args: [Uint8Array, Uint8Array, Uint8Array] };

  function corpus(): MlDsaCase[] {
    const cases: MlDsaCase[] = [
      { label: "cross-SDK fixture vector", expected: true, args: [vectorSig, vectorMsg, vectorPk] },
      { label: "fresh hedged signature", expected: true, args: [sig, msg, pk] },
      { label: "wrong message", expected: false, args: [sig, flipBit(msg, 0), pk] },
      { label: "empty message", expected: false, args: [sig, new Uint8Array(), pk] },
      { label: "wrong public key", expected: false, args: [sig, msg, vectorPk] },
      { label: "public key bit flip", expected: false, args: [sig, msg, flipBit(pk, 1311)] },
      { label: "truncated signature", expected: false, args: [sig.subarray(0, 2419), msg, pk] },
      { label: "extended signature", expected: false, args: [concat(sig, new Uint8Array(1)), msg, pk] },
      { label: "short public key", expected: false, args: [sig, msg, pk.subarray(0, 1311)] },
      { label: "all-zero signature", expected: false, args: [new Uint8Array(2420), msg, pk] },
    ];
    for (const i of [0, 31, 32, 1000, 2419]) {
      cases.push({ label: `signature bit flip @${i}`, expected: false, args: [flipBit(sig, i), msg, pk] });
    }
    return cases;
  }

  function expectMlDsaParity(nativeBackend: MlDsa44Backend): void {
    const cases = corpus();
    const results = cases.map((c) => ({
      label: c.label,
      native: nativeBackend.verify(...c.args),
      noble: nobleMlDsa44.verify(...c.args),
    }));
    expect(results).toEqual(cases.map((c) => ({ label: c.label, native: c.expected, noble: c.expected })));
  }

  it("derives the cross-SDK vector public key byte-for-byte", () => {
    const backend = createNodeMlDsa44Backend(mlDsaNc, strictMlDsa44Fallback());
    const { publicKey, secretKey } = backend.keygen(Uint8Array.from(Buffer.from(v.seed_hex, "hex")));
    expect(Buffer.from(publicKey).toString("hex")).toBe(v.public_key_hex);
    expect(Buffer.from(backend.getPublicKey(secretKey)).toString("hex")).toBe(v.public_key_hex);
  });

  it("verifies natively with raw key import and agrees with noble on the corpus", () => {
    expect(probeNodeMlDsa44(mlDsaNc)).toBe("raw");
    expectMlDsaParity(createNodeMlDsa44Backend(mlDsaNc, strictMlDsa44Fallback()));
  });

  it("verifies natively with SPKI DER key import (Node.js 24.8 - 24.14) and agrees with noble", () => {
    const derOnly: NodeMlDsaCryptoLike = {
      createPublicKey: (input) => {
        if (input.format === "raw-public") throw new Error("raw-public unsupported");
        return mlDsaNc.createPublicKey(input);
      },
      verify: (...args) => mlDsaNc.verify(...args),
    };
    expect(probeNodeMlDsa44(derOnly)).toBe("der");
    expectMlDsaParity(createNodeMlDsa44Backend(derOnly, strictMlDsa44Fallback()));
  });
});

describe("ML-DSA-44 native capability probe", () => {
  it("reports unsupported when OpenSSL imports the key untyped (Node.js 22 behavior)", () => {
    const untyped: NodeMlDsaCryptoLike = {
      createPublicKey: (input) => {
        if (input.format === "raw-public") throw new Error("raw-public unsupported");
        return { asymmetricKeyType: undefined };
      },
      verify: () => false,
    };
    expect(probeNodeMlDsa44(untyped)).toBe("unsupported");

    let fallbackCalls = 0;
    const backend = createNodeMlDsa44Backend(untyped, {
      ...nobleMlDsa44,
      verify: () => {
        fallbackCalls += 1;
        return true;
      },
    });
    expect(backend.verify(new Uint8Array(2420), new Uint8Array(1), new Uint8Array(1312))).toBe(true);
    expect(fallbackCalls).toBe(1);
  });

  it.runIf(!hasNativeMlDsa44)("reports unsupported on this runtime's real node:crypto", () => {
    expect(probeNodeMlDsa44(nodeCryptoModule as unknown as NodeMlDsaCryptoLike)).toBe("unsupported");
  });
});
