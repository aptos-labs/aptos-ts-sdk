// Copyright © Aptos Foundation
// SPDX-License-Identifier: Apache-2.0

import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { vi } from "vitest";
import { AptosConfig } from "../../src/api/aptosConfig.js";
import { Network } from "../../src/utils/apiEndpoints.js";
import { ml_dsa44 } from "@noble/post-quantum/ml-dsa.js";
import {
  Account,
  AccountAddress,
  AccountAuthenticatorMultiKey,
  AnyPublicKey,
  AnyPublicKeyVariant,
  AnySignature,
  AnySignatureVariant,
  ChainId,
  Deserializer,
  Ed25519PrivateKey,
  EntryFunction,
  Hex,
  Identifier,
  ModuleId,
  MoveVector,
  MultiKey,
  MultiKeyAccount,
  MultiKeySignature,
  PrivateKey,
  PrivateKeyVariants,
  RawTransaction,
  Secp256k1PrivateKey,
  Serializer,
  Signature,
  SigningSchemeInput,
  SimpleTransaction,
  SingleKeyAccount,
  TransactionPayloadEntryFunction,
  U64,
  generateSignedTransaction,
} from "../../src/index.js";
import { MlDsa44PrivateKey, MlDsa44PublicKey, MlDsa44Signature } from "../../src/ml-dsa-44.js";
import { wallet } from "./helper.js";

const sha256Hex = (bytes: Uint8Array): string => createHash("sha256").update(bytes).digest("hex");

/* eslint-disable max-len */
describe("MlDsa44PublicKey", () => {
  it("should create the instance correctly without error", () => {
    const privateKey = MlDsa44PrivateKey.generate();
    const publicKeyBytes = privateKey.publicKey().toUint8Array();
    expect(publicKeyBytes.length).toBe(MlDsa44PublicKey.LENGTH);

    // Create from Uint8Array
    const publicKey = new MlDsa44PublicKey(publicKeyBytes);
    expect(publicKey).toBeInstanceOf(MlDsa44PublicKey);
    expect(MlDsa44PublicKey.isInstance(publicKey)).toBe(true);
    expect(MlDsa44PublicKey.isPublicKey(publicKey)).toBe(true);
    expect(publicKey.toUint8Array()).toEqual(publicKeyBytes);

    // Create from hex string
    const hexStr = Hex.fromHexInput(publicKeyBytes).toString();
    const publicKey2 = new MlDsa44PublicKey(hexStr);
    expect(publicKey2).toBeInstanceOf(MlDsa44PublicKey);
    expect(publicKey2.toUint8Array()).toEqual(publicKeyBytes);
  });

  it("should format and parse AIP-80 public keys (ml-dsa-44-pub-0x...)", () => {
    const publicKey = MlDsa44PrivateKey.generate().publicKey();
    const rawHex = publicKey.toString();
    const aip80 = publicKey.toAIP80String();
    expect(aip80).toBe(`ml-dsa-44-pub-${rawHex}`);
    expect(rawHex.startsWith("0x")).toBe(true);

    expect(new MlDsa44PublicKey(aip80).toUint8Array()).toEqual(publicKey.toUint8Array());
    expect(new MlDsa44PublicKey(aip80, true).toUint8Array()).toEqual(publicKey.toUint8Array());
    expect(new MlDsa44PublicKey(aip80, false).toUint8Array()).toEqual(publicKey.toUint8Array());

    const rawHexNoPrefix = rawHex.slice(2);
    // Strict mode requires literal lowercase 'ml-dsa-44-pub-0x'
    expect(() => new MlDsa44PublicKey(rawHex, true)).toThrow();
    expect(() => new MlDsa44PublicKey(publicKey.toUint8Array(), true)).toThrow();
    expect(() => new MlDsa44PublicKey(`ml-dsa-44-pub-${rawHexNoPrefix}`, true)).toThrow();
    expect(() => new MlDsa44PublicKey(`ml-dsa-44-pub-0X${rawHexNoPrefix}`, true)).toThrow();
    expect(() => new MlDsa44PublicKey(` ${aip80}`, true)).toThrow();
    expect(() => new MlDsa44PublicKey(`${aip80} `, true)).toThrow();
    expect(() => new MlDsa44PublicKey(`ed25519-pub-${rawHex}`, true)).toThrow();
    // Non-strict mode also rejects malformed AIP-80 prefix without lowercase 0x
    expect(() => new MlDsa44PublicKey(`ml-dsa-44-pub-${rawHexNoPrefix}`)).toThrow();
    expect(() => new MlDsa44PublicKey(`ml-dsa-44-pub-0X${rawHexNoPrefix}`)).toThrow();
  });

  it("isInstance returns false safely for null, undefined, and non-object inputs", () => {
    expect(MlDsa44PublicKey.isInstance(null as never)).toBe(false);
    expect(MlDsa44PublicKey.isInstance(undefined as never)).toBe(false);
    expect(MlDsa44PublicKey.isInstance("not-a-key" as never)).toBe(false);
    expect(MlDsa44PublicKey.isInstance(42 as never)).toBe(false);
    expect(MlDsa44PublicKey.isInstance({} as never)).toBe(false);
  });

  it.each([0, 32, MlDsa44PublicKey.LENGTH - 1, MlDsa44PublicKey.LENGTH + 1])(
    "should throw an error with invalid input length (%i bytes)",
    (length) => {
      const invalidInput = new Uint8Array(length);
      expect(() => new MlDsa44PublicKey(invalidInput)).toThrowError(
        `PublicKey length should be ${MlDsa44PublicKey.LENGTH}, received ${length}`,
      );
    },
  );

  it("should verify the signature correctly (sync and async)", async () => {
    const aptosConfig = new AptosConfig({ network: Network.LOCAL });
    const privateKey = MlDsa44PrivateKey.generate();
    const pubKey = privateKey.publicKey();
    const message = new TextEncoder().encode("hello aptos");
    const signature = privateKey.sign(message);

    // Verify with correct signed message
    expect(pubKey.verifySignature({ message, signature })).toBe(true);
    await expect(pubKey.verifySignatureAsync({ aptosConfig, message, signature })).resolves.toBe(true);

    // Verify with incorrect signed message
    const wrongMessage = new TextEncoder().encode("wrong message");
    expect(pubKey.verifySignature({ message: wrongMessage, signature })).toBe(false);
    await expect(pubKey.verifySignatureAsync({ aptosConfig, message: wrongMessage, signature })).resolves.toBe(false);
  });

  it("should return false instead of throwing on wrong-type or wrong-length signatures", () => {
    const privateKey = MlDsa44PrivateKey.generate();
    const pubKey = privateKey.publicKey();
    const message = new TextEncoder().encode("hello aptos");

    // Wrong signature type (Ed25519Signature) directly and through AnyPublicKey
    const edSig = Ed25519PrivateKey.generate().sign(message);
    expect(pubKey.verifySignature({ message, signature: edSig as unknown as Signature })).toBe(false);
    const anyPubKey = new AnyPublicKey(pubKey);
    expect(anyPubKey.verifySignature({ message, signature: new AnySignature(edSig) })).toBe(false);

    // Reverse cross-scheme mismatch: Ed25519 AnyPublicKey with ML-DSA-44 AnySignature
    const mlSig = privateKey.sign(message);
    const edAnyPubKey = new AnyPublicKey(Ed25519PrivateKey.generate().publicKey());
    expect(edAnyPubKey.verifySignature({ message, signature: new AnySignature(mlSig) })).toBe(false);

    // Wrong-length signature pretending to be an MlDsa44Signature
    const truncated = Object.create(MlDsa44Signature.prototype) as MlDsa44Signature;
    truncated.toUint8Array = () => new Uint8Array(64);
    expect(pubKey.verifySignature({ message, signature: truncated })).toBe(false);
  });

  it("should serialize and deserialize correctly", () => {
    const privateKey = MlDsa44PrivateKey.generate();
    const publicKey = privateKey.publicKey();
    const serializer = new Serializer();
    publicKey.serialize(serializer);

    const serialized = serializer.toUint8Array();
    // 2-byte ULEB128 length prefix (0xa0, 0x0a = 1312) + 1312 bytes
    expect(serialized.length).toBe(MlDsa44PublicKey.LENGTH + 2);

    const deserializer = new Deserializer(serialized);
    const deserializedPublicKey = MlDsa44PublicKey.deserialize(deserializer);
    deserializer.assertFinished();

    expect(deserializedPublicKey.toUint8Array()).toEqual(publicKey.toUint8Array());
  });
});

describe("MlDsa44PrivateKey", () => {
  it("should create the instance correctly without error with AIP-80 compliant private key", () => {
    const privateKey = MlDsa44PrivateKey.generate();
    expect(privateKey).toBeInstanceOf(MlDsa44PrivateKey);
    expect(MlDsa44PrivateKey.isPrivateKey(privateKey)).toBe(true);
    expect(privateKey.toString()).toContain("ml-dsa-44-priv-");

    const aip80 = privateKey.toString();
    expect(PrivateKey.formatPrivateKey(aip80, PrivateKeyVariants.MlDsa44)).toEqual(aip80);

    // Round-trip in default, strict, and non-strict modes
    const parsedDefault = new MlDsa44PrivateKey(aip80);
    const parsedStrict = new MlDsa44PrivateKey(aip80, true);
    const parsedNonStrict = new MlDsa44PrivateKey(aip80, false);
    expect(parsedDefault.toUint8Array()).toEqual(privateKey.toUint8Array());
    expect(parsedStrict.toUint8Array()).toEqual(privateKey.toUint8Array());
    expect(parsedNonStrict.toUint8Array()).toEqual(privateKey.toUint8Array());
    expect(parsedStrict.toString()).toEqual(aip80);

    // Non-AIP-80 hex must fail in strict mode
    expect(() => new MlDsa44PrivateKey(privateKey.toHexString(), true)).toThrow();
    // Strict mode requires literal lowercase '0x' immediately after 'ml-dsa-44-priv-'
    const seedHexNoPrefix = privateKey.toHexString().slice(2);
    expect(() => new MlDsa44PrivateKey(`ml-dsa-44-priv-${seedHexNoPrefix}`, true)).toThrow();
    expect(() => new MlDsa44PrivateKey(`ml-dsa-44-priv-0X${seedHexNoPrefix}`, true)).toThrow();
    expect(() => new MlDsa44PrivateKey(` ${aip80}`, true)).toThrow();
    expect(() => new MlDsa44PrivateKey(`${aip80} `, true)).toThrow();

    // Ed25519 and Secp256k1 AIP-80 round-trips remain intact
    const edKey = Ed25519PrivateKey.generate();
    expect(new Ed25519PrivateKey(edKey.toString(), true).toUint8Array()).toEqual(edKey.toUint8Array());
    expect(new Ed25519PrivateKey(edKey.toString(), false).toUint8Array()).toEqual(edKey.toUint8Array());
    const secpKey = Secp256k1PrivateKey.generate();
    expect(new Secp256k1PrivateKey(secpKey.toString(), true).toUint8Array()).toEqual(secpKey.toUint8Array());
    expect(new Secp256k1PrivateKey(secpKey.toString(), false).toUint8Array()).toEqual(secpKey.toUint8Array());
  });

  it("should create the instance correctly without error with non-AIP-80 compliant private key", () => {
    const originalPrivateKey = MlDsa44PrivateKey.generate();
    const privateKeyHex = originalPrivateKey.toHexString();
    const privateKey = new MlDsa44PrivateKey(privateKeyHex, false);
    expect(privateKey).toBeInstanceOf(MlDsa44PrivateKey);
    expect(privateKey.toHexString()).toEqual(privateKeyHex);
  });

  it("should create the instance correctly without error with Uint8Array private key", () => {
    const originalPrivateKey = MlDsa44PrivateKey.generate();
    const privateKeyBytes = originalPrivateKey.toUint8Array();
    const privateKey = new MlDsa44PrivateKey(privateKeyBytes, false);
    expect(privateKey).toBeInstanceOf(MlDsa44PrivateKey);
    expect(privateKey.toUint8Array()).toEqual(privateKeyBytes);
  });

  it("should print in AIP-80 format", () => {
    const privateKey = MlDsa44PrivateKey.generate();
    expect(privateKey.toString()).toContain("ml-dsa-44-priv-");
  });

  it.each([0, 31, 33, 48, 2560])("should throw an error with invalid input length (%i bytes)", (length) => {
    const invalidInput = new Uint8Array(length);
    expect(() => new MlDsa44PrivateKey(invalidInput, false)).toThrowError(
      `PrivateKey length should be ${MlDsa44PrivateKey.LENGTH}`,
    );
  });

  it("should sign messages with hedged (randomized) signing by default", () => {
    const privateKey = MlDsa44PrivateKey.generate();
    const publicKey = privateKey.publicKey();
    const message = new TextEncoder().encode("hello aptos");

    const sig1 = privateKey.sign(message);
    const sig2 = privateKey.sign(message);

    expect(sig1).toBeInstanceOf(MlDsa44Signature);
    expect(sig1.toUint8Array().length).toBe(MlDsa44Signature.LENGTH);
    expect(sig2.toUint8Array().length).toBe(MlDsa44Signature.LENGTH);
    expect(publicKey.verifySignature({ message, signature: sig1 })).toBe(true);
    expect(publicKey.verifySignature({ message, signature: sig2 })).toBe(true);
    // Hedged signing uses fresh 32-byte randomness per call, so two signatures over the same message differ.
    expect(sig1.toUint8Array()).not.toEqual(sig2.toUint8Array());
  });

  it("should serialize and deserialize correctly", () => {
    const privateKey = MlDsa44PrivateKey.generate();
    const serializer = new Serializer();
    privateKey.serialize(serializer);

    const serialized = serializer.toUint8Array();
    expect(serialized.length).toBe(MlDsa44PrivateKey.LENGTH + 1); // 1-byte ULEB128 length prefix + 32 bytes

    const deserializer = new Deserializer(serialized);
    const deserializedPrivateKey = MlDsa44PrivateKey.deserialize(deserializer);
    deserializer.assertFinished();

    expect(deserializedPrivateKey.toUint8Array()).toEqual(privateKey.toUint8Array());
  });

  it("should derive same public key from randomly-generated private key or from-bytes private key", () => {
    const originalPrivateKey = MlDsa44PrivateKey.generate();
    const privateKeyBytes = originalPrivateKey.toUint8Array();
    const privateKey = new MlDsa44PrivateKey(privateKeyBytes, false);
    const derivedPublicKey = privateKey.publicKey();
    expect(derivedPublicKey).toBeInstanceOf(MlDsa44PublicKey);
    expect(derivedPublicKey.toUint8Array()).toEqual(originalPrivateKey.publicKey().toUint8Array());
  });
});

describe("MlDsa44Signature", () => {
  it("should create an instance correctly without error", () => {
    const privateKey = MlDsa44PrivateKey.generate();
    const message = new TextEncoder().encode("hello aptos");
    const signature = privateKey.sign(message);

    expect(signature).toBeInstanceOf(MlDsa44Signature);
    expect(signature.toUint8Array().length).toBe(MlDsa44Signature.LENGTH);
  });

  it("should format and parse AIP-80 signatures (ml-dsa-44-sig-0x...)", () => {
    const privateKey = MlDsa44PrivateKey.generate();
    const signature = privateKey.sign(new TextEncoder().encode("hello aptos"));
    const rawHex = signature.toString();
    const aip80 = signature.toAIP80String();
    expect(aip80).toBe(`ml-dsa-44-sig-${rawHex}`);
    expect(rawHex.startsWith("0x")).toBe(true);

    expect(new MlDsa44Signature(aip80).toUint8Array()).toEqual(signature.toUint8Array());
    expect(new MlDsa44Signature(aip80, true).toUint8Array()).toEqual(signature.toUint8Array());
    expect(new MlDsa44Signature(aip80, false).toUint8Array()).toEqual(signature.toUint8Array());

    const rawHexNoPrefix = rawHex.slice(2);
    // Strict mode requires literal lowercase 'ml-dsa-44-sig-0x'
    expect(() => new MlDsa44Signature(rawHex, true)).toThrow();
    expect(() => new MlDsa44Signature(signature.toUint8Array(), true)).toThrow();
    expect(() => new MlDsa44Signature(`ml-dsa-44-sig-${rawHexNoPrefix}`, true)).toThrow();
    expect(() => new MlDsa44Signature(`ml-dsa-44-sig-0X${rawHexNoPrefix}`, true)).toThrow();
    expect(() => new MlDsa44Signature(` ${aip80}`, true)).toThrow();
    expect(() => new MlDsa44Signature(`${aip80} `, true)).toThrow();
    expect(() => new MlDsa44Signature(`ed25519-sig-${rawHex}`, true)).toThrow();
    // Non-strict mode also rejects malformed AIP-80 prefix without lowercase 0x
    expect(() => new MlDsa44Signature(`ml-dsa-44-sig-${rawHexNoPrefix}`)).toThrow();
    expect(() => new MlDsa44Signature(`ml-dsa-44-sig-0X${rawHexNoPrefix}`)).toThrow();
  });

  it("should produce a 2,420 zero-byte simulation placeholder signature", () => {
    const simSig = MlDsa44Signature.getSimulationSignature();
    expect(simSig).toBeInstanceOf(MlDsa44Signature);
    const bytes = simSig.toUint8Array();
    expect(bytes).toHaveLength(MlDsa44Signature.LENGTH);
    expect(bytes.every((b) => b === 0)).toBe(true);
  });

  it.each([0, 64, MlDsa44Signature.LENGTH - 1, MlDsa44Signature.LENGTH + 1])(
    "should throw an error with invalid value length (%i bytes)",
    (length) => {
      const invalidSignatureValue = new Uint8Array(length);
      expect(() => new MlDsa44Signature(invalidSignatureValue)).toThrowError(
        `Signature length should be ${MlDsa44Signature.LENGTH}, received ${length}`,
      );
    },
  );

  it("should serialize and deserialize correctly", () => {
    const privateKey = MlDsa44PrivateKey.generate();
    const message = new TextEncoder().encode("hello aptos");
    const originalSignature = privateKey.sign(message);
    const serializer = new Serializer();
    originalSignature.serialize(serializer);

    const serializedBytes = serializer.toUint8Array();
    // 2-byte ULEB128 length prefix (0xf4, 0x12 = 2420) + 2420 bytes
    expect(serializedBytes.length).toBe(MlDsa44Signature.LENGTH + 2);

    const deserializer = new Deserializer(serializedBytes);
    const deserializedSignature = MlDsa44Signature.deserialize(deserializer);
    deserializer.assertFinished();

    expect(deserializedSignature.toUint8Array()).toEqual(originalSignature.toUint8Array());
  });
});

describe("ML-DSA-44 cross-SDK fixture vectors", () => {
  const fixturePath = join(import.meta.dirname, "fixtures/ml_dsa_44_vectors.json");
  const fixture = JSON.parse(readFileSync(fixturePath, "utf-8"));

  it("matches seed -> public key -> BCS(AnyPublicKey) -> auth key / address", () => {
    const { seed_vector: v } = fixture;
    const fromSeed = new MlDsa44PrivateKey(v.seed_hex, false);
    const fromAip80 = new MlDsa44PrivateKey(v.aip80_private_key, true);
    expect(fromAip80.toUint8Array()).toEqual(fromSeed.toUint8Array());
    expect(fromSeed.toString()).toBe(v.aip80_private_key);

    const pk = fromSeed.publicKey();
    expect(Hex.fromHexInput(pk.toUint8Array()).toStringWithoutPrefix()).toBe(v.public_key_hex);

    const anyPk = new AnyPublicKey(pk);
    expect(anyPk.variant).toBe(AnyPublicKeyVariant.MlDsa44);
    const bcsBytes = anyPk.bcsToBytes();
    // Variant byte 0x06 + ULEB128(1312) = 0xa0, 0x0a + 1312 bytes
    expect(bcsBytes[0]).toBe(6);
    expect(bcsBytes[1]).toBe(0xa0);
    expect(bcsBytes[2]).toBe(0x0a);
    expect(bcsBytes.length).toBe(1 + 2 + MlDsa44PublicKey.LENGTH);

    const roundTripped = AnyPublicKey.deserialize(new Deserializer(bcsBytes));
    expect(roundTripped.variant).toBe(AnyPublicKeyVariant.MlDsa44);
    expect(roundTripped.publicKey.toUint8Array()).toEqual(pk.toUint8Array());

    const authKey = anyPk.authKey();
    expect(authKey.derivedAddress().toStringLong()).toBe(
      "0x044c40b6eb07f92061b21e81ccad59af7431cc5c16f9d87cc4f4a38bf8831373",
    );
  });

  const mnemonicVectors = [
    {
      label: "wallet mnemonic, account 0",
      mnemonic: "shoot island position soft burden budget tooth cruel issue economy destroy above",
      path: "m/44'/637'/0'/0'/0'",
      seedHex: "2454d3a649286787b769583573cc7f309b18434f8766ce73496f252cb4fbd29f",
      address: "0x615700dfe38d7d9d81e8a7e812039a33fcbd5348d09c6bbcda4459c68d74764a",
      pkSha256: "f89ca2792432a15e84c85c5b54207a0e539ab04a9101689988ad485d48ec884a",
      bcsAnyPkSha256: "897b5d661be224fdd6f44292d2220a57cad8802fdf0c778cd3278fd07ec42ef6",
    },
    {
      label: "abandon...about mnemonic, account 0",
      mnemonic: "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about",
      path: "m/44'/637'/0'/0'/0'",
      seedHex: "404486de6ad340c90f048b8d6fcf6ba9745acfde5fb36e02217ccbbd39341903",
      address: "0x61077e18ad8425a66da02390aaba0ad8e45e557c7b62c3819cac395c75f5ac47",
      pkSha256: "ed70463421cfd235a6bad1338a64de1dc45c8d0d68da053a3f6a7490c659a1c7",
      bcsAnyPkSha256: "d31b349ee9647fc47991a3419f08043420dfbf3b4c8214c8190d26db589f341c",
    },
    {
      label: "wallet mnemonic, account 1",
      mnemonic: "shoot island position soft burden budget tooth cruel issue economy destroy above",
      path: "m/44'/637'/1'/0'/0'",
      seedHex: "ee1b24bc3da63f79e522f792419fcebd2a236a0c88e4800e197ef2c1a24d2666",
      address: "0x21b683818bf0dd39444ed9155643026c960c9ff334c3bc55e86a55be61937dac",
      pkSha256: "fe94622a7c13625520ecdd1d3f1465b0dd54ac32cac152f99e9a0722aacbe665",
      bcsAnyPkSha256: "4c8df1075010d9aec0c86993863fb0c2086c20f6623d0cb82db29d8386fe5d91",
    },
  ];

  it.each(mnemonicVectors)(
    "matches mnemonic -> path -> derived seed / public key / address ($label)",
    ({ mnemonic, path, seedHex, address, pkSha256, bcsAnyPkSha256 }) => {
      const singleKeyAccount = SingleKeyAccount.fromDerivationPath({
        scheme: SigningSchemeInput.MlDsa44,
        path,
        mnemonic,
      });
      const account = Account.fromDerivationPath({
        scheme: SigningSchemeInput.MlDsa44,
        path,
        mnemonic,
      });

      for (const derived of [singleKeyAccount, account]) {
        expect(derived).toBeInstanceOf(SingleKeyAccount);
        expect(Hex.fromHexInput(derived.privateKey.toUint8Array()).toStringWithoutPrefix()).toBe(seedHex);
        expect(sha256Hex(derived.publicKey.publicKey.toUint8Array())).toBe(pkSha256);
        expect(sha256Hex(derived.publicKey.bcsToBytes())).toBe(bcsAnyPkSha256);
        expect(derived.accountAddress.toStringLong()).toBe(address);
      }
    },
  );

  it("rejects invalid BIP-39 checksum mnemonics through Account and SingleKeyAccount", () => {
    const invalidChecksumMnemonic =
      "shoot island position soft burden budget tooth cruel issue economy destroy abandon";
    expect(() =>
      Account.fromDerivationPath({
        scheme: SigningSchemeInput.MlDsa44,
        path: "m/44'/637'/0'/0'/0'",
        mnemonic: invalidChecksumMnemonic,
      }),
    ).toThrow("Invalid BIP-39 mnemonic phrase");
    expect(() =>
      SingleKeyAccount.fromDerivationPath({
        scheme: SigningSchemeInput.MlDsa44,
        path: "m/44'/637'/0'/0'/0'",
        mnemonic: invalidChecksumMnemonic,
      }),
    ).toThrow("Invalid BIP-39 mnemonic phrase");
  });

  it("matches deterministic FIPS 204 signature vector and verifies both deterministic and hedged signatures", () => {
    const { signature_vector: v } = fixture;
    const seedBytes = Hex.fromHexString(v.seed_hex).toUint8Array();
    const messageBytes = new TextEncoder().encode(v.message_utf8);
    expect(Hex.fromHexInput(messageBytes).toStringWithoutPrefix()).toBe(v.message_hex);

    // Deterministic FIPS 204 (rnd = 0^32) matches aptos-core's fixture vector byte-for-byte.
    const { secretKey } = ml_dsa44.keygen(seedBytes);
    const detSigBytes = ml_dsa44.sign(messageBytes, secretKey, { extraEntropy: false });
    expect(Hex.fromHexInput(detSigBytes).toStringWithoutPrefix()).toBe(v.deterministic_signature_hex);

    const pk = new MlDsa44PublicKey(v.public_key_hex);
    const detSig = new MlDsa44Signature(v.deterministic_signature_hex);
    expect(pk.verifySignature({ message: messageBytes, signature: detSig })).toBe(true);

    // Public SDK signing is hedged (randomized) and verifies cleanly under the vector public key.
    const privKey = new MlDsa44PrivateKey(v.seed_hex, false);
    const hedgedSig = privKey.sign(messageBytes);
    expect(pk.verifySignature({ message: messageBytes, signature: hedgedSig })).toBe(true);
    expect(Hex.fromHexInput(hedgedSig.toUint8Array()).toStringWithoutPrefix()).not.toBe(v.deterministic_signature_hex);

    // AnySignature BCS serialization uses variant 5 and round-trips cleanly.
    const anyPk = new AnyPublicKey(pk);
    const anySig = new AnySignature(detSig);
    expect(anyPk.verifySignature({ message: messageBytes, signature: anySig })).toBe(true);
    const anySigBytes = anySig.bcsToBytes();
    expect(anySigBytes[0]).toBe(AnySignatureVariant.MlDsa44);
    expect(anySigBytes[1]).toBe(0xf4);
    expect(anySigBytes[2]).toBe(0x12);
    const deserializedAnySig = AnySignature.deserialize(new Deserializer(anySigBytes));
    expect(anyPk.verifySignature({ message: messageBytes, signature: deserializedAnySig })).toBe(true);
  });
});

describe("MlDsa44PrivateKey key material handling", () => {
  it("does not alias the caller's Uint8Array", () => {
    const original = new Uint8Array(MlDsa44PrivateKey.LENGTH).map((_, i) => i + 1);
    const input = original.slice();
    const privateKey = new MlDsa44PrivateKey(input, false);
    const publicKeyBefore = privateKey.publicKey().toUint8Array().slice();
    // Caller wipes its buffer: the key must keep its own copy.
    input.fill(0);
    expect(privateKey.toUint8Array()).toEqual(original);
    expect(privateKey.bcsToBytes().slice(1)).toEqual(original);
    expect(privateKey.publicKey().toUint8Array()).toEqual(publicKeyBefore);
  });
});

describe("MlDsa44PrivateKey clear()", () => {
  it("zeros the seed and the expanded 2,560-byte secret key, releases references, and is idempotent", () => {
    const privateKey = MlDsa44PrivateKey.generate();
    privateKey.publicKey(); // derive and cache the expanded secret key so clear() must wipe it
    // toUint8Array() returns a copy, so inspect the key's own backing buffers directly.
    const internals = privateKey as unknown as {
      seed: Hex;
      secretKey?: Uint8Array;
      cachedPublicKey?: Uint8Array;
    };
    const seedBytes = internals.seed.toUint8Array();
    const secretKeyBytes = internals.secretKey;
    expect(seedBytes.some((b) => b !== 0)).toBe(true);
    expect(secretKeyBytes).toHaveLength(2560);
    expect(privateKey.isCleared()).toBe(false);
    privateKey.clear();
    expect(privateKey.isCleared()).toBe(true);
    expect(seedBytes.every((b) => b === 0)).toBe(true);
    expect(secretKeyBytes?.every((b) => b === 0)).toBe(true);
    expect(internals.secretKey).toBeUndefined();
    expect(internals.cachedPublicKey).toBeUndefined();
    expect(() => privateKey.clear()).not.toThrow();
  });

  it.each([
    ["sign", (k: MlDsa44PrivateKey) => k.sign(new Uint8Array([1, 2, 3]))],
    ["publicKey", (k: MlDsa44PrivateKey) => k.publicKey()],
    ["toUint8Array", (k: MlDsa44PrivateKey) => k.toUint8Array()],
    ["toString", (k: MlDsa44PrivateKey) => k.toString()],
    ["toHexString", (k: MlDsa44PrivateKey) => k.toHexString()],
    ["toAIP80String", (k: MlDsa44PrivateKey) => k.toAIP80String()],
    ["bcsToBytes", (k: MlDsa44PrivateKey) => k.bcsToBytes()],
  ])("rejects %s() after clear()", (_label, op) => {
    const privateKey = new MlDsa44PrivateKey(new Uint8Array(MlDsa44PrivateKey.LENGTH).fill(7), false);
    privateKey.clear();
    expect(() => op(privateKey)).toThrow(/cleared from memory/);
  });
});

describe("MlDsa44PrivateKey redaction", () => {
  it("does not leak key material through JSON.stringify or util.inspect", async () => {
    const { inspect } = await import("node:util");
    const privateKey = MlDsa44PrivateKey.generate();
    const seedHex = privateKey.toHexString().slice(2);
    const account = new SingleKeyAccount({ privateKey });

    for (const out of [JSON.stringify(privateKey), JSON.stringify(account), inspect(privateKey), inspect(account)]) {
      expect(out).not.toContain(seedHex);
      expect(out).not.toContain("ml-dsa-44-priv-");
    }
    expect(JSON.stringify(privateKey)).toContain("REDACTED");
    expect(inspect(privateKey)).toContain("REDACTED");
    // toString() keeps returning the AIP-80 string (established API across key types).
    expect(privateKey.toString()).toBe(`ml-dsa-44-priv-0x${seedHex}`);
  });
});

describe("MlDsa44PrivateKey lazy key derivation", () => {
  const internals = (k: MlDsa44PrivateKey) => k as unknown as { secretKey?: Uint8Array; cachedPublicKey?: Uint8Array };

  it("does not expand the seed when constructing, generating, deriving from path, or deserializing", () => {
    const generated = MlDsa44PrivateKey.generate();
    const fromBytes = new MlDsa44PrivateKey(generated.toUint8Array(), false);
    const derived = MlDsa44PrivateKey.fromDerivationPath("m/44'/637'/0'/0'/0'", wallet.mnemonic);
    const deserialized = MlDsa44PrivateKey.deserialize(new Deserializer(generated.bcsToBytes()));
    for (const k of [generated, fromBytes, derived, deserialized]) {
      expect(internals(k).secretKey).toBeUndefined();
      expect(internals(k).cachedPublicKey).toBeUndefined();
    }
  });

  it("expands the seed once on first publicKey() and caches both secretKey and publicKey", () => {
    const privateKey = MlDsa44PrivateKey.generate();
    const first = privateKey.publicKey();
    const cachedSk = internals(privateKey).secretKey;
    const cachedPk = internals(privateKey).cachedPublicKey;
    expect(cachedSk).toHaveLength(2560);
    expect(cachedPk).toHaveLength(MlDsa44PublicKey.LENGTH);
    const second = privateKey.publicKey();
    expect(internals(privateKey).secretKey).toBe(cachedSk);
    expect(internals(privateKey).cachedPublicKey).toBe(cachedPk);
    expect(second.toUint8Array()).toEqual(first.toUint8Array());
    // Mutating a returned public key must not corrupt the cached key.
    first.toUint8Array().fill(0);
    expect(privateKey.publicKey().toUint8Array()).toEqual(second.toUint8Array());
  });
});

describe("ML-DSA-44 malformed input rejection", () => {
  it.each([
    ["AIP-80 prefix with no key", "ml-dsa-44-priv-"],
    ["AIP-80 prefix with odd-length hex", `ml-dsa-44-priv-0x${"ab".repeat(31)}a`],
    ["AIP-80 prefix with non-hex characters", `ml-dsa-44-priv-0x${"zz".repeat(32)}`],
    ["AIP-80 prefix with a short key", `ml-dsa-44-priv-0x${"ab".repeat(31)}`],
    ["AIP-80 prefix with a long key", `ml-dsa-44-priv-0x${"ab".repeat(33)}`],
    ["AIP-80 prefix with a 2,560-byte FIPS 204 expanded secret key", `ml-dsa-44-priv-0x${"ab".repeat(2560)}`],
    ["an Ed25519 AIP-80 prefix", `ed25519-priv-0x${"ab".repeat(32)}`],
    ["an SLH-DSA AIP-80 prefix", `slh-dsa-sha2-128s-priv-0x${"ab".repeat(32)}`],
    ["a doubled AIP-80 prefix", `ml-dsa-44-priv-ml-dsa-44-priv-0x${"ab".repeat(32)}`],
  ])("rejects a private key with %s", (_label, input) => {
    expect(() => new MlDsa44PrivateKey(input, true)).toThrow();
    expect(() => new MlDsa44PrivateKey(input)).toThrow();
  });

  it.each([MlDsa44Signature.LENGTH - 1, MlDsa44Signature.LENGTH + 1])(
    "rejects a %i-byte signature through BCS (MlDsa44Signature and AnySignature)",
    (length) => {
      const serializer = new Serializer();
      serializer.serializeBytes(new Uint8Array(length));
      const bytes = serializer.toUint8Array();
      expect(() => MlDsa44Signature.deserialize(new Deserializer(bytes))).toThrow(
        `Signature length should be ${MlDsa44Signature.LENGTH}, received ${length}`,
      );

      const anySerializer = new Serializer();
      anySerializer.serializeU32AsUleb128(AnySignatureVariant.MlDsa44);
      anySerializer.serializeBytes(new Uint8Array(length));
      expect(() => AnySignature.deserialize(new Deserializer(anySerializer.toUint8Array()))).toThrow(
        `Signature length should be ${MlDsa44Signature.LENGTH}, received ${length}`,
      );
    },
  );

  it.each([0, MlDsa44PublicKey.LENGTH - 1, MlDsa44PublicKey.LENGTH + 1])(
    "rejects a %i-byte public key through AnyPublicKey BCS",
    (length) => {
      const serializer = new Serializer();
      serializer.serializeU32AsUleb128(AnyPublicKeyVariant.MlDsa44);
      serializer.serializeBytes(new Uint8Array(length));
      expect(() => AnyPublicKey.deserialize(new Deserializer(serializer.toUint8Array()))).toThrow(
        `PublicKey length should be ${MlDsa44PublicKey.LENGTH}, received ${length}`,
      );
    },
  );
});

describe("ML-DSA-44 MultiKey 64 KiB transaction size boundary", () => {
  const MAX_TRANSACTION_SIZE_BYTES = 65_536;

  function buildSerializedMlDsaMultiKeyTxn(numKeys: number): Uint8Array {
    const publicKeys = Array.from({ length: numKeys }, (_, i) => {
      const seed = new Uint8Array(MlDsa44PrivateKey.LENGTH);
      seed[0] = i + 1;
      return new AnyPublicKey(new MlDsa44PrivateKey(seed, false).publicKey());
    });
    const multiKey = new MultiKey({ publicKeys, signaturesRequired: numKeys });
    const payload = new TransactionPayloadEntryFunction(
      new EntryFunction(
        new ModuleId(AccountAddress.ONE, new Identifier("aptos_account")),
        new Identifier("transfer"),
        [],
        [AccountAddress.TWO, new U64(1000n)],
      ),
    );
    const rawTxn = new RawTransaction(
      multiKey.authKey().derivedAddress(),
      0n,
      payload,
      200_000n,
      100n,
      1_900_000_000n,
      new ChainId(4),
    );
    const signatures = Array.from(
      { length: numKeys },
      () => new AnySignature(MlDsa44Signature.getSimulationSignature()),
    );
    const bitmap = Array.from({ length: numKeys }, (_, i) => i);
    const authenticator = new AccountAuthenticatorMultiKey(multiKey, new MultiKeySignature({ signatures, bitmap }));
    return generateSignedTransaction({
      transaction: new SimpleTransaction(rawTxn),
      senderAuthenticator: authenticator,
    });
  }

  it("fits 17-of-17 ML-DSA-44 MultiKey within 64 KiB and exceeds 64 KiB at 18-of-18", () => {
    const txn17 = buildSerializedMlDsaMultiKeyTxn(17);
    const txn18 = buildSerializedMlDsaMultiKeyTxn(18);
    expect(txn17.length).toBeLessThanOrEqual(MAX_TRANSACTION_SIZE_BYTES);
    expect(txn18.length).toBeGreaterThan(MAX_TRANSACTION_SIZE_BYTES);
  });

  function makeMlDsaSigners(count: number): SingleKeyAccount[] {
    return Array.from({ length: count }, (_, i) => {
      const seed = new Uint8Array(MlDsa44PrivateKey.LENGTH);
      seed[0] = i + 1;
      return new SingleKeyAccount({ privateKey: new MlDsa44PrivateKey(seed, false) });
    });
  }

  function makeSimpleTransfer(sender: AccountAddress, extraPayloadBytes = 0): SimpleTransaction {
    const args =
      extraPayloadBytes > 0
        ? [MoveVector.U8(new Uint8Array(extraPayloadBytes).fill(0xaa))]
        : [AccountAddress.TWO, new U64(1000n)];
    const payload = new TransactionPayloadEntryFunction(
      new EntryFunction(
        new ModuleId(AccountAddress.ONE, new Identifier("aptos_account")),
        new Identifier("transfer"),
        [],
        args,
      ),
    );
    return new SimpleTransaction(
      new RawTransaction(sender, 0n, payload, 200_000n, 100n, 1_900_000_000n, new ChainId(4)),
    );
  }

  it("allows 17-of-17 ML-DSA-44 MultiKeyAccount construction and signing under 64 KiB", () => {
    const signers = makeMlDsaSigners(17);
    const publicKeys = signers.map((s) => s.publicKey);
    const account = MultiKeyAccount.fromPublicKeysAndSigners({
      publicKeys,
      signaturesRequired: 17,
      signers,
    });
    const txn = makeSimpleTransfer(account.accountAddress);
    const authenticator = account.signTransactionWithAuthenticator(txn);
    const signedBytes = generateSignedTransaction({ transaction: txn, senderAuthenticator: authenticator });

    expect(authenticator.signatures.signatures).toHaveLength(17);
    expect(signedBytes.length).toBeLessThanOrEqual(MultiKeyAccount.MAX_SIGNED_TRANSACTION_BYTES);
  });

  it("rejects 18-of-18 ML-DSA-44 MultiKeyAccount fast client-side before signing", () => {
    const signers = makeMlDsaSigners(18);
    const publicKeys = signers.map((s) => s.publicKey);
    const multiKey = new MultiKey({ publicKeys, signaturesRequired: 18 });

    expect(() => new MultiKeyAccount({ multiKey, signers })).toThrow(/65536 bytes \(64 KiB\)/);
    expect(() =>
      MultiKeyAccount.fromPublicKeysAndSigners({
        publicKeys,
        signaturesRequired: 18,
        signers,
      }),
    ).toThrow(/65536 bytes \(64 KiB\)/);
  });

  it("allows 2-of-20 ML-DSA-44 MultiKeyAccount construction and signing under 64 KiB", () => {
    const signers = makeMlDsaSigners(20);
    const publicKeys = signers.map((s) => s.publicKey);
    const account = MultiKeyAccount.fromPublicKeysAndSigners({
      publicKeys,
      signaturesRequired: 2,
      signers: signers.slice(0, 2),
    });
    const txn = makeSimpleTransfer(account.accountAddress);
    const authenticator = account.signTransactionWithAuthenticator(txn);
    const signedBytes = generateSignedTransaction({ transaction: txn, senderAuthenticator: authenticator });

    expect(authenticator.signatures.signatures).toHaveLength(2);
    expect(signedBytes.length).toBeLessThanOrEqual(MultiKeyAccount.MAX_SIGNED_TRANSACTION_BYTES);
  });

  it("rejects 17-of-17 ML-DSA-44 MultiKeyAccount before signing when raw transaction pushes total over 64 KiB", () => {
    const signers = makeMlDsaSigners(17);
    const publicKeys = signers.map((s) => s.publicKey);
    const account = MultiKeyAccount.fromPublicKeysAndSigners({
      publicKeys,
      signaturesRequired: 17,
      signers,
    });
    const spies = signers.map((s) => vi.spyOn(s, "signTransaction"));
    const oversizedTxn = makeSimpleTransfer(account.accountAddress, 2500);

    expect(() => account.signTransaction(oversizedTxn)).toThrow(/65536 bytes \(64 KiB\)/);
    expect(() => account.signTransactionWithAuthenticator(oversizedTxn)).toThrow(/65536 bytes \(64 KiB\)/);
    for (const spy of spies) {
      expect(spy).not.toHaveBeenCalled();
    }
  });
});
