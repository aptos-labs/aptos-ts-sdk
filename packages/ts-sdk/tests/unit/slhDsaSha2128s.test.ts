// Copyright © Aptos Foundation
// SPDX-License-Identifier: Apache-2.0

import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { slh_dsa_sha2_128s } from "@noble/post-quantum/slh-dsa.js";
import {
  Account,
  AnyPublicKey,
  AnySignature,
  Deserializer,
  Ed25519PrivateKey,
  Hex,
  PrivateKey,
  PrivateKeyVariants,
  Secp256k1PrivateKey,
  Serializer,
  Signature,
  SigningSchemeInput,
  SingleKeyAccount,
} from "../../src/index.js";
import {
  SlhDsaSha2128sPrivateKey,
  SlhDsaSha2128sPublicKey,
  SlhDsaSha2128sSignature,
} from "../../src/slh-dsa-sha2-128s.js";
import { longTestTimeout, wallet } from "./helper.js";

/* eslint-disable max-len */
describe("SlhDsaSha2128sPublicKey", () => {
  it("should create the instance correctly without error", () => {
    // Generate a private key to get a valid public key
    const privateKey = SlhDsaSha2128sPrivateKey.generate();
    const publicKeyBytes = privateKey.publicKey().toUint8Array();

    // Create from Uint8Array
    const publicKey = new SlhDsaSha2128sPublicKey(publicKeyBytes);
    expect(publicKey).toBeInstanceOf(SlhDsaSha2128sPublicKey);
    expect(publicKey.toUint8Array()).toEqual(publicKeyBytes);

    // Create from hex string
    const hexStr = Hex.fromHexInput(publicKeyBytes).toString();
    const publicKey2 = new SlhDsaSha2128sPublicKey(hexStr);
    expect(publicKey2).toBeInstanceOf(SlhDsaSha2128sPublicKey);
    expect(publicKey2.toUint8Array()).toEqual(publicKeyBytes);
  });

  it("should throw an error with invalid hex input length", () => {
    const invalidHexInput = new Uint8Array(31); // Invalid length (should be 32)
    expect(() => new SlhDsaSha2128sPublicKey(invalidHexInput)).toThrowError(
      `PublicKey length should be ${SlhDsaSha2128sPublicKey.LENGTH}`,
    );
  });

  it(
    "should verify the signature correctly",
    () => {
      const privateKey = SlhDsaSha2128sPrivateKey.generate();
      const pubKey = privateKey.publicKey();
      const message = new TextEncoder().encode("hello aptos");
      const signature = privateKey.sign(message);

      // Verify with correct signed message
      expect(pubKey.verifySignature({ message, signature })).toBe(true);

      // Verify with incorrect signed message
      const wrongMessage = new TextEncoder().encode("wrong message");
      expect(pubKey.verifySignature({ message: wrongMessage, signature })).toBe(false);
    },
    longTestTimeout,
  );

  it("should return false instead of throwing on wrong-type or wrong-length signatures", () => {
    const privateKey = SlhDsaSha2128sPrivateKey.generate();
    const pubKey = privateKey.publicKey();
    const message = new TextEncoder().encode("hello aptos");

    // Wrong signature type (Ed25519Signature) directly and through AnyPublicKey
    const edSig = Ed25519PrivateKey.generate().sign(message);
    expect(pubKey.verifySignature({ message, signature: edSig as unknown as Signature })).toBe(false);
    const anyPubKey = new AnyPublicKey(pubKey);
    expect(anyPubKey.verifySignature({ message, signature: new AnySignature(edSig) })).toBe(false);

    // Wrong-length signature pretending to be an SlhDsaSha2128sSignature
    const truncated = Object.create(SlhDsaSha2128sSignature.prototype) as SlhDsaSha2128sSignature;
    truncated.toUint8Array = () => new Uint8Array(64);
    expect(pubKey.verifySignature({ message, signature: truncated })).toBe(false);
  });

  it("should serialize correctly", () => {
    const privateKey = SlhDsaSha2128sPrivateKey.generate();
    const publicKey = privateKey.publicKey();
    const serializer = new Serializer();
    publicKey.serialize(serializer);

    const serialized = serializer.toUint8Array();
    expect(serialized.length).toBeGreaterThan(SlhDsaSha2128sPublicKey.LENGTH); // Includes length prefix
  });

  it("should deserialize correctly", () => {
    const privateKey = SlhDsaSha2128sPrivateKey.generate();
    const originalPublicKey = privateKey.publicKey();
    const serializer = new Serializer();
    originalPublicKey.serialize(serializer);

    const deserializer = new Deserializer(serializer.toUint8Array());
    const deserializedPublicKey = SlhDsaSha2128sPublicKey.deserialize(deserializer);

    expect(deserializedPublicKey.toUint8Array()).toEqual(originalPublicKey.toUint8Array());
  });

  it("should serialize and deserialize correctly", () => {
    const privateKey = SlhDsaSha2128sPrivateKey.generate();
    const publicKey = privateKey.publicKey();
    const serializer = new Serializer();
    publicKey.serialize(serializer);

    const deserializer = new Deserializer(serializer.toUint8Array());
    const deserializedPublicKey = SlhDsaSha2128sPublicKey.deserialize(deserializer);

    expect(deserializedPublicKey.toUint8Array()).toEqual(publicKey.toUint8Array());
  });
});

describe("SlhDsaSha2128sPrivateKey", () => {
  it("should create the instance correctly without error with AIP-80 compliant private key", () => {
    const privateKey = SlhDsaSha2128sPrivateKey.generate();
    expect(privateKey).toBeInstanceOf(SlhDsaSha2128sPrivateKey);
    expect(privateKey.toString()).toContain("slh-dsa-sha2-128s-priv-");

    const aip80 = privateKey.toString();
    expect(PrivateKey.formatPrivateKey(aip80, PrivateKeyVariants.SlhDsaSha2128s)).toEqual(aip80);

    // Round-trip in default, strict, and non-strict modes
    const parsedDefault = new SlhDsaSha2128sPrivateKey(aip80);
    const parsedStrict = new SlhDsaSha2128sPrivateKey(aip80, true);
    const parsedNonStrict = new SlhDsaSha2128sPrivateKey(aip80, false);
    expect(parsedDefault.toUint8Array()).toEqual(privateKey.toUint8Array());
    expect(parsedStrict.toUint8Array()).toEqual(privateKey.toUint8Array());
    expect(parsedNonStrict.toUint8Array()).toEqual(privateKey.toUint8Array());
    expect(parsedStrict.toString()).toEqual(aip80);

    // Non-AIP-80 hex must fail in strict mode
    expect(() => new SlhDsaSha2128sPrivateKey(privateKey.toHexString(), true)).toThrow();

    // Ed25519 and Secp256k1 AIP-80 round-trips remain intact
    const edKey = Ed25519PrivateKey.generate();
    expect(new Ed25519PrivateKey(edKey.toString(), true).toUint8Array()).toEqual(edKey.toUint8Array());
    expect(new Ed25519PrivateKey(edKey.toString(), false).toUint8Array()).toEqual(edKey.toUint8Array());
    const secpKey = Secp256k1PrivateKey.generate();
    expect(new Secp256k1PrivateKey(secpKey.toString(), true).toUint8Array()).toEqual(secpKey.toUint8Array());
    expect(new Secp256k1PrivateKey(secpKey.toString(), false).toUint8Array()).toEqual(secpKey.toUint8Array());
  });

  it("should create the instance correctly without error with non-AIP-80 compliant private key", () => {
    const originalPrivateKey = SlhDsaSha2128sPrivateKey.generate();
    const privateKeyHex = originalPrivateKey.toHexString();
    const privateKey = new SlhDsaSha2128sPrivateKey(privateKeyHex, false);
    expect(privateKey).toBeInstanceOf(SlhDsaSha2128sPrivateKey);
    expect(privateKey.toHexString()).toEqual(privateKeyHex);
  });

  it("should create the instance correctly without error with Uint8Array private key", () => {
    const originalPrivateKey = SlhDsaSha2128sPrivateKey.generate();
    const privateKeyBytes = originalPrivateKey.toUint8Array();
    const privateKey = new SlhDsaSha2128sPrivateKey(privateKeyBytes, false);
    expect(privateKey).toBeInstanceOf(SlhDsaSha2128sPrivateKey);
    expect(privateKey.toUint8Array()).toEqual(privateKeyBytes);
  });

  it("should print in AIP-80 format", () => {
    const privateKey = SlhDsaSha2128sPrivateKey.generate();
    expect(privateKey.toString()).toContain("slh-dsa-sha2-128s-priv-");
  });

  it("should throw an error with invalid hex input length", () => {
    const invalidHexInput = new Uint8Array(47); // Invalid length (should be 48)
    expect(() => new SlhDsaSha2128sPrivateKey(invalidHexInput, false)).toThrowError(
      `PrivateKey length should be ${SlhDsaSha2128sPrivateKey.LENGTH}`,
    );
  });
  it(
    "should sign the message correctly",
    () => {
      const privateKey = SlhDsaSha2128sPrivateKey.generate();
      const message = new TextEncoder().encode("hello aptos");
      const signature = privateKey.sign(message);

      expect(signature).toBeInstanceOf(SlhDsaSha2128sSignature);
      expect(signature.toUint8Array().length).toBe(SlhDsaSha2128sSignature.LENGTH);

      // Verify the signature
      const publicKey = privateKey.publicKey();
      expect(publicKey.verifySignature({ message, signature })).toBe(true);
    },
    longTestTimeout,
  );

  it("should serialize correctly", () => {
    const privateKey = SlhDsaSha2128sPrivateKey.generate();
    const serializer = new Serializer();
    privateKey.serialize(serializer);

    const serialized = serializer.toUint8Array();
    expect(serialized.length).toBeGreaterThan(SlhDsaSha2128sPrivateKey.LENGTH); // Includes length prefix
  });

  it("should deserialize correctly", () => {
    const originalPrivateKey = SlhDsaSha2128sPrivateKey.generate();
    const serializer = new Serializer();
    originalPrivateKey.serialize(serializer);

    const deserializer = new Deserializer(serializer.toUint8Array());
    const deserializedPrivateKey = SlhDsaSha2128sPrivateKey.deserialize(deserializer);

    expect(deserializedPrivateKey.toUint8Array()).toEqual(originalPrivateKey.toUint8Array());
  });

  it("should serialize and deserialize correctly", () => {
    const privateKey = SlhDsaSha2128sPrivateKey.generate();
    const serializer = new Serializer();
    privateKey.serialize(serializer);

    const deserializer = new Deserializer(serializer.toUint8Array());
    const deserializedPrivateKey = SlhDsaSha2128sPrivateKey.deserialize(deserializer);

    expect(deserializedPrivateKey.toUint8Array()).toEqual(privateKey.toUint8Array());
  });

  it("should derive same public key from randomly-generated private key or from-bytes private key", () => {
    const originalPrivateKey = SlhDsaSha2128sPrivateKey.generate();
    const privateKeyBytes = originalPrivateKey.toUint8Array();
    // Create a new private key instance
    const privateKey = new SlhDsaSha2128sPrivateKey(privateKeyBytes, false);
    // Public key should be derivable
    const derivedPublicKey = privateKey.publicKey();
    expect(derivedPublicKey).toBeInstanceOf(SlhDsaSha2128sPublicKey);
    expect(derivedPublicKey.toUint8Array()).toEqual(originalPrivateKey.publicKey().toUint8Array());
  });

  it("should get public key from private key", () => {
    const privateKey = SlhDsaSha2128sPrivateKey.generate();
    const publicKey = privateKey.publicKey();
    expect(publicKey).toBeInstanceOf(SlhDsaSha2128sPublicKey);
    expect(publicKey.toUint8Array().length).toBe(SlhDsaSha2128sPublicKey.LENGTH);
  });
});

describe("SlhDsaSha2128sSignature", () => {
  it(
    "should create an instance correctly without error",
    () => {
      const privateKey = SlhDsaSha2128sPrivateKey.generate();
      const message = new TextEncoder().encode("hello aptos");
      const signature = privateKey.sign(message);

      expect(signature).toBeInstanceOf(SlhDsaSha2128sSignature);
      expect(signature.toUint8Array().length).toBe(SlhDsaSha2128sSignature.LENGTH);
    },
    longTestTimeout,
  );

  it("should throw an error with invalid value length", () => {
    const invalidSignatureValue = new Uint8Array(SlhDsaSha2128sSignature.LENGTH - 1); // Invalid length
    expect(() => new SlhDsaSha2128sSignature(invalidSignatureValue)).toThrowError(
      `Signature length should be ${SlhDsaSha2128sSignature.LENGTH}`,
    );
  });

  it(
    "should serialize correctly",
    () => {
      const privateKey = SlhDsaSha2128sPrivateKey.generate();
      const message = new TextEncoder().encode("hello aptos");
      const signature = privateKey.sign(message);
      const serializer = new Serializer();
      signature.serialize(serializer);

      const serializedBytes = serializer.toUint8Array();
      expect(serializedBytes.length).toBeGreaterThan(SlhDsaSha2128sSignature.LENGTH);
    },
    longTestTimeout,
  );

  it(
    "should deserialize correctly",
    () => {
      const privateKey = SlhDsaSha2128sPrivateKey.generate();
      const message = new TextEncoder().encode("hello aptos");
      const originalSignature = privateKey.sign(message);
      const serializer = new Serializer();
      originalSignature.serialize(serializer);

      const deserializer = new Deserializer(serializer.toUint8Array());
      const deserializedSignature = SlhDsaSha2128sSignature.deserialize(deserializer);

      expect(deserializedSignature.toUint8Array()).toEqual(originalSignature.toUint8Array());
    },
    longTestTimeout,
  );
});

describe("SLH-DSA-SHA2-128s cross-SDK fixture vectors", () => {
  const fixturePath = join(import.meta.dirname, "fixtures/slh_dsa_sha2_128s_vectors.json");
  const fixture = JSON.parse(readFileSync(fixturePath, "utf-8"));

  it("matches seed -> public key -> BCS(AnyPublicKey) -> auth key / address", () => {
    const { seed_vector: v } = fixture;
    const fromSeed = new SlhDsaSha2128sPrivateKey(v.seed_hex, false);
    const fromAip80 = new SlhDsaSha2128sPrivateKey(v.aip80_private_key, true);
    expect(fromAip80.toUint8Array()).toEqual(fromSeed.toUint8Array());
    expect(fromSeed.toString()).toBe(v.aip80_private_key);

    const pk = fromSeed.publicKey();
    expect(Hex.fromHexInput(pk.toUint8Array()).toStringWithoutPrefix()).toBe(v.public_key_hex);

    const anyPk = new AnyPublicKey(pk);
    expect(anyPk.variant).toBe(fixture.any_public_key_variant);
    const bcsBytes = anyPk.bcsToBytes();
    expect(Hex.fromHexInput(bcsBytes).toStringWithoutPrefix()).toBe(v.bcs_any_public_key_hex);

    const roundTripped = AnyPublicKey.deserialize(new Deserializer(bcsBytes));
    expect(roundTripped.variant).toBe(fixture.any_public_key_variant);
    expect(roundTripped.publicKey.toUint8Array()).toEqual(pk.toUint8Array());

    const authKey = anyPk.authKey();
    expect(Hex.fromHexInput(authKey.toUint8Array()).toStringWithoutPrefix()).toBe(v.auth_key_hex);
    expect(authKey.derivedAddress().toStringLong()).toBe(v.address);
  });

  it("matches mnemonic -> path m/44'/637'/0'/0'/0' -> derived seed / public key / address", () => {
    const { mnemonic_vector: v } = fixture;
    const singleKeyAccount = SingleKeyAccount.fromDerivationPath({
      scheme: SigningSchemeInput.SlhDsaSha2128s,
      path: v.path,
      mnemonic: v.mnemonic,
    });
    const account = Account.fromDerivationPath({
      scheme: SigningSchemeInput.SlhDsaSha2128s,
      path: v.path,
      mnemonic: v.mnemonic,
    });

    for (const derived of [singleKeyAccount, account]) {
      expect(derived).toBeInstanceOf(SingleKeyAccount);
      expect(Hex.fromHexInput(derived.privateKey.toUint8Array()).toStringWithoutPrefix()).toBe(v.seed_hex);
      expect(Hex.fromHexInput(derived.publicKey.publicKey.toUint8Array()).toStringWithoutPrefix()).toBe(
        v.public_key_hex,
      );
      expect(Hex.fromHexInput(derived.publicKey.bcsToBytes()).toStringWithoutPrefix()).toBe(v.bcs_any_public_key_hex);
      expect(Hex.fromHexInput(derived.publicKey.authKey().toUint8Array()).toStringWithoutPrefix()).toBe(v.auth_key_hex);
      expect(derived.accountAddress.toStringLong()).toBe(v.address);
    }
  });

  it("rejects invalid BIP-39 checksum mnemonics through Account and SingleKeyAccount", () => {
    const invalidChecksumMnemonic =
      "shoot island position soft burden budget tooth cruel issue economy destroy abandon";
    expect(() =>
      Account.fromDerivationPath({
        scheme: SigningSchemeInput.SlhDsaSha2128s,
        path: "m/44'/637'/0'/0'/0'",
        mnemonic: invalidChecksumMnemonic,
      }),
    ).toThrow("Invalid BIP-39 mnemonic phrase");
    expect(() =>
      SingleKeyAccount.fromDerivationPath({
        scheme: SigningSchemeInput.SlhDsaSha2128s,
        path: "m/44'/637'/0'/0'/0'",
        mnemonic: invalidChecksumMnemonic,
      }),
    ).toThrow("Invalid BIP-39 mnemonic phrase");
  });

  it(
    "matches and verifies deterministic FIPS 205 signature vector",
    () => {
      const { signature_vector: v } = fixture;
      const seedBytes = Hex.fromHexString(v.seed_hex).toUint8Array();
      const messageBytes = new TextEncoder().encode(v.message_utf8);
      expect(Hex.fromHexInput(messageBytes).toStringWithoutPrefix()).toBe(v.message_hex);

      const { secretKey } = slh_dsa_sha2_128s.keygen(seedBytes);
      const detSigBytes = slh_dsa_sha2_128s.sign(messageBytes, secretKey, { extraEntropy: false });
      expect(Hex.fromHexInput(detSigBytes).toStringWithoutPrefix()).toBe(v.deterministic_signature_hex);

      // Explicit deterministic signing must match the chain's deterministic FIPS 205 vector byte-for-byte.
      const sdkPrivateKey = new SlhDsaSha2128sPrivateKey(v.seed_hex, false);
      const sdkDetSig = sdkPrivateKey.sign(messageBytes, { deterministic: true });
      expect(Hex.fromHexInput(sdkDetSig.toUint8Array()).toStringWithoutPrefix()).toBe(v.deterministic_signature_hex);
      expect(createHash("sha256").update(detSigBytes).digest("hex")).toBe(v.deterministic_signature_sha256_hex);

      const pk = new SlhDsaSha2128sPublicKey(v.public_key_hex);
      // Default signing (hedged when native node:crypto SLH-DSA is available, else deterministic) must verify cleanly.
      const sdkDefaultSig = sdkPrivateKey.sign(messageBytes);
      expect(pk.verifySignature({ message: messageBytes, signature: sdkDefaultSig })).toBe(true);

      const sig = new SlhDsaSha2128sSignature(v.deterministic_signature_hex);
      expect(pk.verifySignature({ message: messageBytes, signature: sig })).toBe(true);

      const anyPk = new AnyPublicKey(pk);
      const anySig = new AnySignature(sig);
      expect(anyPk.verifySignature({ message: messageBytes, signature: anySig })).toBe(true);
      const anySigBytes = anySig.bcsToBytes();
      expect(anySigBytes[0]).toBe(fixture.any_signature_variant);
      const deserializedAnySig = AnySignature.deserialize(new Deserializer(anySigBytes));
      expect(anyPk.verifySignature({ message: messageBytes, signature: deserializedAnySig })).toBe(true);
    },
    longTestTimeout,
  );
});

describe("SlhDsaSha2128sPrivateKey key material handling", () => {
  it("does not alias the caller's Uint8Array", () => {
    const original = new Uint8Array(SlhDsaSha2128sPrivateKey.LENGTH).map((_, i) => i + 1);
    const input = original.slice();
    const privateKey = new SlhDsaSha2128sPrivateKey(input, false);
    const publicKeyBefore = privateKey.publicKey().toUint8Array().slice();
    // Caller wipes its buffer: the key must keep its own copy.
    input.fill(0);
    expect(privateKey.toUint8Array()).toEqual(original);
    expect(privateKey.bcsToBytes().slice(1)).toEqual(original);
    expect(privateKey.publicKey().toUint8Array()).toEqual(publicKeyBefore);
  });
});

describe("SlhDsaSha2128sPrivateKey clear()", () => {
  it("zeros the seed and the expanded secret key and is idempotent", () => {
    const privateKey = SlhDsaSha2128sPrivateKey.generate();
    privateKey.publicKey(); // derive and cache the expanded secret key so clear() must wipe it
    // toUint8Array() returns a copy, so inspect the key's own backing buffer directly.
    const seedBytes = (privateKey as unknown as { threeSeeds: Hex }).threeSeeds.toUint8Array();
    expect(seedBytes.some((b) => b !== 0)).toBe(true);
    expect(privateKey.isCleared()).toBe(false);
    privateKey.clear();
    expect(privateKey.isCleared()).toBe(true);
    expect(seedBytes.every((b) => b === 0)).toBe(true);
    const secretKey = (privateKey as unknown as { secretKey?: Uint8Array }).secretKey;
    expect(secretKey).toHaveLength(64);
    expect(secretKey?.every((b) => b === 0)).toBe(true);
    expect(() => privateKey.clear()).not.toThrow();
  });

  it.each([
    ["sign", (k: SlhDsaSha2128sPrivateKey) => k.sign(new Uint8Array([1, 2, 3]))],
    ["publicKey", (k: SlhDsaSha2128sPrivateKey) => k.publicKey()],
    ["toUint8Array", (k: SlhDsaSha2128sPrivateKey) => k.toUint8Array()],
    ["toString", (k: SlhDsaSha2128sPrivateKey) => k.toString()],
    ["toHexString", (k: SlhDsaSha2128sPrivateKey) => k.toHexString()],
    ["toAIP80String", (k: SlhDsaSha2128sPrivateKey) => k.toAIP80String()],
    ["bcsToBytes", (k: SlhDsaSha2128sPrivateKey) => k.bcsToBytes()],
  ])("rejects %s() after clear()", (_label, op) => {
    const privateKey = new SlhDsaSha2128sPrivateKey(new Uint8Array(SlhDsaSha2128sPrivateKey.LENGTH).fill(7), false);
    privateKey.clear();
    expect(() => op(privateKey)).toThrow(/cleared from memory/);
  });
});

describe("SlhDsaSha2128sPrivateKey redaction", () => {
  it("does not leak key material through JSON.stringify or util.inspect", async () => {
    const { inspect } = await import("node:util");
    const privateKey = SlhDsaSha2128sPrivateKey.generate();
    const seedHex = privateKey.toHexString().slice(2);
    const account = new SingleKeyAccount({ privateKey });

    for (const out of [JSON.stringify(privateKey), JSON.stringify(account), inspect(privateKey), inspect(account)]) {
      expect(out).not.toContain(seedHex);
      expect(out).not.toContain("slh-dsa-sha2-128s-priv-");
    }
    expect(JSON.stringify(privateKey)).toContain("REDACTED");
    expect(inspect(privateKey)).toContain("REDACTED");
    // toString() keeps returning the AIP-80 string (established API across key types).
    expect(privateKey.toString()).toBe(`slh-dsa-sha2-128s-priv-0x${seedHex}`);
  });
});

describe("SlhDsaSha2128sPrivateKey lazy key derivation", () => {
  const internals = (k: SlhDsaSha2128sPrivateKey) => k as unknown as { secretKey?: Uint8Array };

  it("does not derive PK.root when constructing, generating, deriving from path, or deserializing", () => {
    const generated = SlhDsaSha2128sPrivateKey.generate();
    const fromBytes = new SlhDsaSha2128sPrivateKey(generated.toUint8Array(), false);
    const derived = SlhDsaSha2128sPrivateKey.fromDerivationPath("m/44'/637'/0'/0'/0'", wallet.mnemonic);
    const deserialized = SlhDsaSha2128sPrivateKey.deserialize(new Deserializer(generated.bcsToBytes()));
    for (const k of [generated, fromBytes, derived, deserialized]) {
      expect(internals(k).secretKey).toBeUndefined();
    }
  });

  it("derives PK.root once on first publicKey() and caches it", () => {
    const privateKey = SlhDsaSha2128sPrivateKey.generate();
    const first = privateKey.publicKey();
    const cached = internals(privateKey).secretKey;
    expect(cached).toHaveLength(64);
    const second = privateKey.publicKey();
    expect(internals(privateKey).secretKey).toBe(cached);
    expect(second.toUint8Array()).toEqual(first.toUint8Array());
    // Mutating a returned public key must not corrupt the cached key.
    first.toUint8Array().fill(0);
    expect(privateKey.publicKey().toUint8Array()).toEqual(second.toUint8Array());
  });
});

describe("SLH-DSA-SHA2-128s malformed input rejection", () => {
  it.each([
    ["AIP-80 prefix with no key", "slh-dsa-sha2-128s-priv-"],
    ["AIP-80 prefix with odd-length hex", `slh-dsa-sha2-128s-priv-0x${"ab".repeat(47)}a`],
    ["AIP-80 prefix with non-hex characters", `slh-dsa-sha2-128s-priv-0x${"zz".repeat(48)}`],
    ["AIP-80 prefix with a short key", `slh-dsa-sha2-128s-priv-0x${"ab".repeat(47)}`],
    ["AIP-80 prefix with a long key", `slh-dsa-sha2-128s-priv-0x${"ab".repeat(49)}`],
    ["AIP-80 prefix with a 64-byte FIPS 205 secret key", `slh-dsa-sha2-128s-priv-0x${"ab".repeat(64)}`],
    ["an Ed25519 AIP-80 prefix", `ed25519-priv-0x${"ab".repeat(48)}`],
    ["a doubled AIP-80 prefix", `slh-dsa-sha2-128s-priv-slh-dsa-sha2-128s-priv-0x${"ab".repeat(48)}`],
  ])("rejects a private key with %s", (_label, input) => {
    expect(() => new SlhDsaSha2128sPrivateKey(input, true)).toThrow();
    expect(() => new SlhDsaSha2128sPrivateKey(input)).toThrow();
  });

  it("rejects a 7857-byte signature through BCS (SlhDsaSha2128sSignature and AnySignature)", () => {
    const serializer = new Serializer();
    serializer.serializeBytes(new Uint8Array(SlhDsaSha2128sSignature.LENGTH + 1));
    const bytes = serializer.toUint8Array();
    expect(() => SlhDsaSha2128sSignature.deserialize(new Deserializer(bytes))).toThrow(
      `Signature length should be ${SlhDsaSha2128sSignature.LENGTH}, received ${SlhDsaSha2128sSignature.LENGTH + 1}`,
    );

    const anySerializer = new Serializer();
    anySerializer.serializeU32AsUleb128(4); // AnySignature::SlhDsa_Sha2_128s
    anySerializer.serializeBytes(new Uint8Array(SlhDsaSha2128sSignature.LENGTH + 1));
    expect(() => AnySignature.deserialize(new Deserializer(anySerializer.toUint8Array()))).toThrow(
      `Signature length should be ${SlhDsaSha2128sSignature.LENGTH}`,
    );
  });

  it.each([31, 33, 0])("rejects a %i-byte public key through AnyPublicKey BCS", (length) => {
    const serializer = new Serializer();
    serializer.serializeU32AsUleb128(5); // AnyPublicKey::SlhDsa_Sha2_128s
    serializer.serializeBytes(new Uint8Array(length));
    expect(() => AnyPublicKey.deserialize(new Deserializer(serializer.toUint8Array()))).toThrow(
      `PublicKey length should be ${SlhDsaSha2128sPublicKey.LENGTH}, received ${length}`,
    );
  });
});
