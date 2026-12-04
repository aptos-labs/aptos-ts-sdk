// Copyright © Aptos Foundation
// SPDX-License-Identifier: Apache-2.0

import {
  Deserializer,
  Ed25519PublicKey,
  Ed25519Signature,
  MultiKey,
  MultiKeySignature,
  Secp256k1PublicKey,
  Serializer,
} from "../../src/index.js";
import { KeylessPublicKey } from "../../src/core/crypto/keyless.js";
import { keylessTestObject, multiKeyTestObject } from "./helper.js";

describe("MultiKey", () => {
  it("should throw when number of required signatures is less then 1", () => {
    expect(
      () =>
        new MultiKey({
          publicKeys: [
            new Secp256k1PublicKey(multiKeyTestObject.publicKeys[0]),
            new Ed25519PublicKey(multiKeyTestObject.publicKeys[1]),
            new Ed25519PublicKey(multiKeyTestObject.publicKeys[2]),
          ],
          signaturesRequired: 0,
        }),
    ).toThrow();
  });

  it("should throw when number of public keys is less then the number of signatures required", () => {
    expect(
      () =>
        new MultiKey({
          publicKeys: [
            new Secp256k1PublicKey(multiKeyTestObject.publicKeys[0]),
            new Ed25519PublicKey(multiKeyTestObject.publicKeys[1]),
            new Ed25519PublicKey(multiKeyTestObject.publicKeys[2]),
          ],
          signaturesRequired: 4,
        }),
    ).toThrow();
  });

  it("should convert to Uint8Array correctly", async () => {
    const multiKey = new MultiKey({
      publicKeys: [
        new Secp256k1PublicKey(multiKeyTestObject.publicKeys[0]),
        new Ed25519PublicKey(multiKeyTestObject.publicKeys[1]),
        new Ed25519PublicKey(multiKeyTestObject.publicKeys[2]),
      ],
      signaturesRequired: 2,
    });

    const expected = new Uint8Array([
      3, 1, 65, 4, 154, 111, 124, 173, 223, 248, 6, 74, 125, 213, 128, 14, 79, 181, 18, 191, 31, 249, 29, 174, 233, 101,
      64, 147, 133, 223, 160, 64, 227, 230, 48, 8, 171, 126, 245, 102, 244, 55, 124, 45, 229, 174, 178, 148, 130, 8,
      160, 27, 206, 226, 5, 12, 28, 133, 120, 206, 95, 166, 224, 195, 197, 7, 204, 162, 0, 32, 122, 115, 223, 26, 253,
      2, 142, 117, 231, 249, 226, 59, 33, 135, 163, 125, 9, 42, 108, 206, 188, 179, 237, 255, 110, 2, 249, 49, 133, 203,
      222, 134, 0, 32, 23, 254, 137, 168, 37, 150, 156, 28, 14, 95, 94, 128, 185, 95, 86, 58, 108, 182, 36, 15, 136,
      196, 36, 108, 25, 203, 57, 201, 83, 90, 20, 134, 2,
    ]);
    expect(multiKey.toUint8Array()).toEqual(expected);
  });

  it("should serializes to bytes correctly", async () => {
    const multiKey = new MultiKey({
      publicKeys: [
        new Secp256k1PublicKey(multiKeyTestObject.publicKeys[0]),
        new Ed25519PublicKey(multiKeyTestObject.publicKeys[1]),
        new Ed25519PublicKey(multiKeyTestObject.publicKeys[2]),
      ],
      signaturesRequired: 2,
    });

    expect(multiKey.toString()).toEqual(multiKeyTestObject.stringBytes);
  });

  it("should deserializes from bytes correctly", async () => {
    const multiKey = new MultiKey({
      publicKeys: [
        new Secp256k1PublicKey(multiKeyTestObject.publicKeys[0]),
        new Ed25519PublicKey(multiKeyTestObject.publicKeys[1]),
        new Ed25519PublicKey(multiKeyTestObject.publicKeys[2]),
      ],
      signaturesRequired: 2,
    });

    const deserialize = new Deserializer(multiKey.toUint8Array());
    expect(multiKey).toEqual(MultiKey.deserialize(deserialize));
  });

  it("should throw when signatures in bitmap greater than public keys amount", () => {
    const multiKey = new MultiKey({
      publicKeys: [
        new Secp256k1PublicKey(multiKeyTestObject.publicKeys[0]),
        new Ed25519PublicKey(multiKeyTestObject.publicKeys[1]),
        new Ed25519PublicKey(multiKeyTestObject.publicKeys[2]),
      ],
      signaturesRequired: 2,
    });
    expect(() => multiKey.createBitmap({ bits: [0, 1, 2, 3] })).toThrow();
  });

  it("should throw when there are duplicates in bitmap", () => {
    const multiKey = new MultiKey({
      publicKeys: [
        new Secp256k1PublicKey(multiKeyTestObject.publicKeys[0]),
        new Ed25519PublicKey(multiKeyTestObject.publicKeys[1]),
        new Ed25519PublicKey(multiKeyTestObject.publicKeys[2]),
      ],
      signaturesRequired: 2,
    });
    expect(() => multiKey.createBitmap({ bits: [0, 0] })).toThrow();
  });

  it("should create bitmap correctly", () => {
    const multiKey = new MultiKey({
      publicKeys: [
        new Secp256k1PublicKey(multiKeyTestObject.publicKeys[0]),
        new Ed25519PublicKey(multiKeyTestObject.publicKeys[1]),
        new Ed25519PublicKey(multiKeyTestObject.publicKeys[2]),
      ],
      signaturesRequired: 2,
    });
    const bitmap = multiKey.createBitmap({ bits: [0, 2] });
    expect(bitmap).toEqual(new Uint8Array(multiKeyTestObject.bitmap));
  });

  it("sizes the bitmap to ceil(numPublicKeys / 8) bytes like aptos-core", () => {
    const keys = (n: number) =>
      Array.from({ length: n }, (_, i) => new Ed25519PublicKey(multiKeyTestObject.publicKeys[1 + (i % 2)]));
    expect(new MultiKey({ publicKeys: keys(8), signaturesRequired: 1 }).createBitmap({ bits: [7] })).toEqual(
      new Uint8Array([0x01]),
    );
    expect(new MultiKey({ publicKeys: keys(9), signaturesRequired: 1 }).createBitmap({ bits: [8] })).toEqual(
      new Uint8Array([0x00, 0x80]),
    );
    expect(new MultiKey({ publicKeys: keys(32), signaturesRequired: 1 }).createBitmap({ bits: [31] })).toEqual(
      new Uint8Array([0, 0, 0, 0x01]),
    );
  });

  it("should throw when a bit is outside the public keys range", () => {
    const multiKey = new MultiKey({
      publicKeys: [
        new Ed25519PublicKey(multiKeyTestObject.publicKeys[1]),
        new Ed25519PublicKey(multiKeyTestObject.publicKeys[2]),
      ],
      signaturesRequired: 1,
    });
    expect(() => multiKey.createBitmap({ bits: [2] })).toThrow("out of public keys range");
    expect(() => multiKey.createBitmap({ bits: [-1] })).toThrow("out of public keys range");
  });

  const keylessPublicKey = KeylessPublicKey.fromJwtAndPepper({
    jwt: keylessTestObject.JWT,
    pepper: keylessTestObject.pepper,
  });

  it("should throw when there are too many keyless public keys and signatures required is greater than 3", () => {
    expect(
      () =>
        new MultiKey({
          publicKeys: [
            keylessPublicKey,
            keylessPublicKey,
            keylessPublicKey,
            keylessPublicKey, // 4 keyless keys
          ],
          signaturesRequired: 4,
        }),
    ).toThrow();
  });

  it("should not throw when there are 3 or fewer keyless public keys and signatures required is greater than 3", () => {
    expect(
      () =>
        new MultiKey({
          publicKeys: [
            keylessPublicKey,
            keylessPublicKey,
            keylessPublicKey, // 3 keyless keys
            new Ed25519PublicKey(multiKeyTestObject.publicKeys[1]),
            new Ed25519PublicKey(multiKeyTestObject.publicKeys[2]),
          ],
          signaturesRequired: 4,
        }),
    ).not.toThrow();
  });

  it("should not throw when there are more than 3 keyless public keys but signatures required is 3 or less", () => {
    expect(
      () =>
        new MultiKey({
          publicKeys: [
            keylessPublicKey,
            keylessPublicKey,
            keylessPublicKey,
            keylessPublicKey, // 4 keyless keys
          ],
          signaturesRequired: 3, // but only 3 signatures required
        }),
    ).not.toThrow();
  });
});

describe("MultiKeySignature bitmap length", () => {
  const sig = new Ed25519Signature(new Uint8Array(64));

  it.each([[new Uint8Array([0xc0])], [new Uint8Array([0x00, 0xc0])], [new Uint8Array([0xc0, 0x00, 0x00, 0x00])]])(
    "round-trips a %s-byte bitmap as given (aptos-core uses ceil(n / 8) bytes)",
    (bitmap) => {
      const multiKeySig = new MultiKeySignature({ signatures: [sig, sig], bitmap });
      const bytes = multiKeySig.bcsToBytes();
      const deserializer = new Deserializer(bytes);
      const deserialized = MultiKeySignature.deserialize(deserializer);
      deserializer.assertFinished();
      expect(deserialized.bitmap).toEqual(bitmap);
      expect(deserialized.bcsToBytes()).toEqual(bytes);
    },
  );

  it("rejects empty and over-long bitmaps", () => {
    expect(() => new MultiKeySignature({ signatures: [], bitmap: new Uint8Array(0) })).toThrow(
      '"bitmap" length should be between 1 and 4 bytes',
    );
    expect(() => new MultiKeySignature({ signatures: [sig], bitmap: new Uint8Array([0x80, 0, 0, 0, 0]) })).toThrow(
      '"bitmap" length should be between 1 and 4 bytes',
    );
    const serializer = new Serializer();
    serializer.serializeVector([]);
    serializer.serializeBytes(new Uint8Array(0));
    expect(() => MultiKeySignature.deserialize(new Deserializer(serializer.toUint8Array()))).toThrow();
  });
});
