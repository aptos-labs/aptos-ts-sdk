// Copyright © Aptos Foundation
// SPDX-License-Identifier: Apache-2.0

import { secp256k1 } from "@noble/curves/secp256k1.js";
import { secp256k1TestObject, secp256k1WalletTestObject } from "./helper.js";
import {
  Deserializer,
  Hex,
  PrivateKey,
  PrivateKeyVariants,
  Secp256k1PrivateKey,
  Secp256k1PublicKey,
  Secp256k1Signature,
  Serializer,
} from "../../src/index.js";

describe("Secp256k1PublicKey", () => {
  it("should create the instance correctly without error", () => {
    // Create from string
    const publicKey = new Secp256k1PublicKey(secp256k1TestObject.publicKey);
    expect(publicKey).toBeInstanceOf(Secp256k1PublicKey);
    expect(publicKey.toString()).toEqual(secp256k1TestObject.publicKey);

    // // Create from Uint8Array
    const hexUint8Array = secp256k1.getPublicKey(secp256k1.utils.randomSecretKey(), false);
    const publicKey2 = new Secp256k1PublicKey(hexUint8Array);
    expect(publicKey2).toBeInstanceOf(Secp256k1PublicKey);
    expect(publicKey2.toUint8Array()).toEqual(hexUint8Array);
  });

  it("should work with compressed public keys", () => {
    const expectedPublicKey = new Secp256k1PublicKey(secp256k1TestObject.publicKey);
    const uncompressedPublicKey = Hex.fromHexInput(secp256k1TestObject.publicKey);
    expect(uncompressedPublicKey.toUint8Array().length).toEqual(65);

    const point = secp256k1.Point.fromHex(uncompressedPublicKey.toStringWithoutPrefix());
    const compressedPublicKey = point.toBytes(true);
    const compressedPublicKeyHex = Hex.fromHexInput(compressedPublicKey);
    expect(compressedPublicKey.length).toEqual(33);

    const publicKey1 = new Secp256k1PublicKey(compressedPublicKeyHex.toString());
    expect(publicKey1).toBeInstanceOf(Secp256k1PublicKey);
    expect(publicKey1).toEqual(expectedPublicKey);

    const publicKey2 = new Secp256k1PublicKey(compressedPublicKeyHex.toUint8Array());
    expect(publicKey2).toBeInstanceOf(Secp256k1PublicKey);
    expect(publicKey2).toEqual(expectedPublicKey);

    expect(publicKey1).toEqual(publicKey2);
  });

  it("should throw an error with invalid hex input length", () => {
    const invalidHexInput = "0123456789abcdef"; // Invalid length
    expect(() => new Secp256k1PublicKey(invalidHexInput)).toThrowError(
      `PublicKey length should be ${Secp256k1PublicKey.LENGTH}`,
    );
  });

  it("should verify the signature correctly", () => {
    const pubKey = new Secp256k1PublicKey(secp256k1TestObject.publicKey);
    const signature = new Secp256k1Signature(secp256k1TestObject.signatureHex);

    // Convert message to hex
    const hexMsg = Hex.fromHexString(secp256k1TestObject.messageEncoded);

    // Verify with correct signed message
    expect(pubKey.verifySignature({ message: hexMsg.toUint8Array(), signature })).toBe(true);

    // Verify with incorrect signed message
    const incorrectSignedMessage =
      "0xc5de9e40ac00b371cd83b1c197fa5b665b7449b33cd3cdd305bb78222e06a671a49625ab9aea8a039d4bb70e275768084d62b094bc1b31964f2357b7c1af7e0a";
    const invalidSignature = new Secp256k1Signature(incorrectSignedMessage);
    expect(
      pubKey.verifySignature({
        message: secp256k1TestObject.messageEncoded,
        signature: invalidSignature,
      }),
    ).toBe(false);
  });

  it("should serialize correctly", () => {
    const publicKey = new Secp256k1PublicKey(secp256k1TestObject.publicKey);
    const serializer = new Serializer();
    publicKey.serialize(serializer);

    const serialized = Hex.fromHexInput(serializer.toUint8Array()).toString();
    const expected =
      "0x4104acdd16651b839c24665b7e2033b55225f384554949fef46c397b5275f37f6ee95554d70fb5d9f93c5831ebf695c7206e7477ce708f03ae9bb2862dc6c9e033ea";
    expect(serialized).toEqual(expected);
  });

  it("should deserialize correctly", () => {
    const serializedPublicKeyStr =
      "0x4104acdd16651b839c24665b7e2033b55225f384554949fef46c397b5275f37f6ee95554d70fb5d9f93c5831ebf695c7206e7477ce708f03ae9bb2862dc6c9e033ea";
    const serializedPublicKey = Hex.fromHexString(serializedPublicKeyStr).toUint8Array();
    const deserializer = new Deserializer(serializedPublicKey);
    const publicKey = Secp256k1PublicKey.deserialize(deserializer);

    expect(publicKey.toString()).toEqual(secp256k1TestObject.publicKey);
  });
});

describe("Secp256k1PrivateKey", () => {
  it("should create the instance correctly without error with AIP-80 compliant private key", () => {
    const privateKey2 = new Secp256k1PrivateKey(secp256k1TestObject.privateKey, false);
    expect(privateKey2).toBeInstanceOf(Secp256k1PrivateKey);
    expect(privateKey2.toString()).toEqual(secp256k1TestObject.privateKey);
  });

  it("should create the instance correctly without error with non-AIP-80 compliant private key", () => {
    const privateKey = new Secp256k1PrivateKey(secp256k1TestObject.privateKeyHex, false);
    expect(privateKey).toBeInstanceOf(Secp256k1PrivateKey);
    expect(privateKey.toString()).toEqual(secp256k1TestObject.privateKey);
  });

  it("should create the instance correctly without error with Uint8Array private key", () => {
    // Create from Uint8Array
    const hexUint8Array = PrivateKey.parseHexInput(
      secp256k1TestObject.privateKey,
      PrivateKeyVariants.Secp256k1,
      false,
    ).toUint8Array();
    const privateKey3 = new Secp256k1PrivateKey(hexUint8Array, false);
    expect(privateKey3).toBeInstanceOf(Secp256k1PrivateKey);
    expect(privateKey3.toHexString()).toEqual(Hex.fromHexInput(hexUint8Array).toString());
  });

  it("should print in AIP-80 format", () => {
    const privateKey = new Secp256k1PrivateKey(secp256k1TestObject.privateKeyHex, false);
    expect(privateKey.toString()).toEqual(secp256k1TestObject.privateKey);
  });

  it("should throw an error with invalid hex input length", () => {
    const invalidHexInput = "0123456789abcdef"; // Invalid length
    expect(() => new Secp256k1PrivateKey(invalidHexInput, false)).toThrowError(
      `PrivateKey length should be ${Secp256k1PrivateKey.LENGTH}`,
    );
  });

  it("should sign the message correctly", () => {
    const privateKey = new Secp256k1PrivateKey(secp256k1TestObject.privateKey);
    const signedMessage = privateKey.sign(secp256k1TestObject.messageEncoded);
    expect(signedMessage).toBeInstanceOf(Secp256k1Signature);
    expect(signedMessage.toUint8Array()).toHaveLength(Secp256k1Signature.LENGTH);
    // Native node:crypto uses randomized ECDSA normalized to canonical low-S rather than RFC 6979.
    expect(
      privateKey.publicKey().verifySignature({
        message: secp256k1TestObject.messageEncoded,
        signature: signedMessage,
      }),
    ).toBe(true);
    // Existing RFC 6979 vector must still verify cleanly.
    expect(
      privateKey.publicKey().verifySignature({
        message: secp256k1TestObject.messageEncoded,
        signature: new Secp256k1Signature(secp256k1TestObject.signatureHex),
      }),
    ).toBe(true);
  });

  it("should serialize correctly", () => {
    const privateKey = new Secp256k1PrivateKey(secp256k1TestObject.privateKey);
    const serializer = new Serializer();
    privateKey.serialize(serializer);

    const received = Hex.fromHexInput(serializer.toUint8Array()).toString();
    const expected = "0x20d107155adf816a0a94c6db3c9489c13ad8a1eda7ada2e558ba3bfa47c020347e";
    expect(received).toEqual(expected);
  });

  it("should deserialize correctly", () => {
    const serializedPrivateKeyStr = "0x20d107155adf816a0a94c6db3c9489c13ad8a1eda7ada2e558ba3bfa47c020347e";
    const serializedPrivateKey = Hex.fromHexString(serializedPrivateKeyStr).toUint8Array();
    const deserializer = new Deserializer(serializedPrivateKey);
    const privateKey = Secp256k1PrivateKey.deserialize(deserializer);

    expect(privateKey.toString()).toEqual(secp256k1TestObject.privateKey);
  });

  it("should serialize and deserialize correctly", () => {
    const privateKey = new Secp256k1PrivateKey(secp256k1TestObject.privateKey);
    const serializer = new Serializer();
    privateKey.serialize(serializer);

    const deserializer = new Deserializer(serializer.toUint8Array());
    const deserializedPrivateKey = Secp256k1PrivateKey.deserialize(deserializer);

    expect(deserializedPrivateKey.toString()).toEqual(privateKey.toString());
  });

  it("should prevent an invalid bip44 path ", () => {
    const { mnemonic } = secp256k1WalletTestObject;
    const path = "1234";
    expect(() => Secp256k1PrivateKey.fromDerivationPath(path, mnemonic)).toThrow("Invalid derivation path");
  });

  it("should derive from path and mnemonic", () => {
    const { mnemonic, path, privateKey } = secp256k1WalletTestObject;
    const key = Secp256k1PrivateKey.fromDerivationPath(path, mnemonic);
    expect(key).toBeInstanceOf(Secp256k1PrivateKey);
    expect(key.toString()).toEqual(privateKey);
  });

  describe("signBytes / signText (unambiguous API)", () => {
    it("signBytes signs exact bytes; verifyBytes round-trips", () => {
      const privateKey = Secp256k1PrivateKey.generate();
      const publicKey = privateKey.publicKey();
      const bytes = new Uint8Array([0xde, 0xad, 0xbe, 0xef]);
      const sig = privateKey.signBytes(bytes);
      expect(publicKey.verifyBytes({ message: bytes, signature: sig })).toBe(true);
    });

    it("signText UTF-8-encodes the string; verifyText round-trips", () => {
      const privateKey = Secp256k1PrivateKey.generate();
      const publicKey = privateKey.publicKey();
      const sig = privateKey.signText("hello");
      expect(publicKey.verifyText({ message: "hello", signature: sig })).toBe(true);
    });

    it('signText("cafe") differs from signBytes([0xCA, 0xFE]) — no hex heuristic', () => {
      const privateKey = Secp256k1PrivateKey.generate();
      const publicKey = privateKey.publicKey();
      const sigText = privateKey.signText("cafe");
      const sigHexBytes = privateKey.signBytes(new Uint8Array([0xca, 0xfe]));
      // ECDSA signatures are non-deterministic, so we don't compare bytes;
      // verification cross-checks are the right way to confirm the bytes were
      // different.
      expect(publicKey.verifyBytes({ message: new Uint8Array([0xca, 0xfe]), signature: sigText })).toBe(false);
      expect(publicKey.verifyText({ message: "cafe", signature: sigHexBytes })).toBe(false);
    });

    it("legacy sign(HexInput) still produces a signature that verifyBytes accepts", () => {
      const privateKey = Secp256k1PrivateKey.generate();
      const publicKey = privateKey.publicKey();
      // Bare hex "cafe" via legacy heuristic → 2 bytes [0xCA, 0xFE].
      const legacySig = privateKey.sign("cafe");
      expect(publicKey.verifyBytes({ message: new Uint8Array([0xca, 0xfe]), signature: legacySig })).toBe(true);
    });

    it("does not alias the caller's Uint8Array", () => {
      const original = Secp256k1PrivateKey.generate().toUint8Array().slice();
      const input = original.slice();
      const privateKey = new Secp256k1PrivateKey(input, false);
      const publicKeyBefore = privateKey.publicKey().toUint8Array().slice();
      // Caller wipes its buffer: the key must keep its own copy.
      input.fill(0);
      expect(privateKey.toUint8Array()).toEqual(original);
      expect(privateKey.publicKey().toUint8Array()).toEqual(publicKeyBefore);
      // And clearing the key must not touch the caller's buffer.
      const input2 = original.slice();
      new Secp256k1PrivateKey(input2, false).clear();
      expect(input2).toEqual(original);
    });

    it("signBytes / signText throw after clear()", () => {
      const privateKey = Secp256k1PrivateKey.generate();
      privateKey.clear();
      expect(() => privateKey.signBytes(new Uint8Array([1, 2, 3]))).toThrow(/cleared from memory/);
      expect(() => privateKey.signText("hello")).toThrow(/cleared from memory/);
    });
  });
});

describe("Secp256k1Signature", () => {
  it("should create an instance correctly without error", () => {
    // Create from string
    const signatureStr = new Secp256k1Signature(secp256k1TestObject.signatureHex);
    expect(signatureStr).toBeInstanceOf(Secp256k1Signature);
    expect(signatureStr.toString()).toEqual(secp256k1TestObject.signatureHex);

    // Create from Uint8Array
    const signatureValue = new Uint8Array(Secp256k1Signature.LENGTH);
    const signature = new Secp256k1Signature(signatureValue);
    expect(signature).toBeInstanceOf(Secp256k1Signature);
    expect(signature.toUint8Array()).toEqual(signatureValue);
  });

  it("should throw an error with invalid value length", () => {
    const invalidSignatureValue = new Uint8Array(Secp256k1Signature.LENGTH - 1); // Invalid length
    expect(() => new Secp256k1Signature(invalidSignatureValue)).toThrowError(
      `Signature length should be ${Secp256k1Signature.LENGTH}`,
    );
  });

  it("should serialize correctly", () => {
    const signature = new Secp256k1Signature(secp256k1TestObject.signatureHex);
    const serializer = new Serializer();
    signature.serialize(serializer);

    const received = Hex.fromHexInput(serializer.toUint8Array()).toString();
    const expected =
      "0x40d0d634e843b61339473b028105930ace022980708b2855954b977da09df84a770c0b68c29c8ca1b5409a5085b0ec263be80e433c83fcf6debb82f3447e71edca";
    expect(received).toEqual(expected);
  });

  it("should deserialize correctly", () => {
    const serializedSignature =
      "0x40d0d634e843b61339473b028105930ace022980708b2855954b977da09df84a770c0b68c29c8ca1b5409a5085b0ec263be80e433c83fcf6debb82f3447e71edca";
    const serializedSignatureUint8Array = Hex.fromHexString(serializedSignature).toUint8Array();
    const deserializer = new Deserializer(serializedSignatureUint8Array);
    const signature = Secp256k1Signature.deserialize(deserializer);

    expect(signature.toString()).toEqual(secp256k1TestObject.signatureHex);
  });
});
