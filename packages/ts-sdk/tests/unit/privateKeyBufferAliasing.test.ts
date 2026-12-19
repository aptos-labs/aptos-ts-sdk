// Copyright © Aptos Foundation
// SPDX-License-Identifier: Apache-2.0

// Regression tests: `PrivateKey.toUint8Array()` must return a copy of the key
// bytes. Previously it returned the key's live internal buffer, so a caller
// zeroing the result (or transferring its ArrayBuffer, which detaches it)
// silently corrupted the key: string/BCS exports turned into zeros or threw
// "detached ArrayBuffer", while SLH-DSA `sign()` kept using its cached secret.

import { describe, expect, it } from "vitest";
import { Ed25519PrivateKey, Secp256k1PrivateKey, Secp256r1PrivateKey } from "../../src/index.js";
import { MlDsa44PrivateKey } from "../../src/ml-dsa-44.js";
import { SlhDsaSha2128sPrivateKey } from "../../src/slh-dsa-sha2-128s.js";

type AnyPrivateKey =
  | Ed25519PrivateKey
  | Secp256k1PrivateKey
  | Secp256r1PrivateKey
  | SlhDsaSha2128sPrivateKey
  | MlDsa44PrivateKey;

const cases: Array<[string, () => AnyPrivateKey]> = [
  ["MlDsa44PrivateKey", () => MlDsa44PrivateKey.generate()],
  ["SlhDsaSha2128sPrivateKey", () => SlhDsaSha2128sPrivateKey.generate()],
  ["Ed25519PrivateKey", () => Ed25519PrivateKey.generate()],
  ["Secp256k1PrivateKey", () => Secp256k1PrivateKey.generate()],
  ["Secp256r1PrivateKey", () => Secp256r1PrivateKey.generate()],
];

describe.each(cases)("%s.toUint8Array() buffer aliasing", (_name, generate) => {
  it("returns a fresh copy on every call", () => {
    const key = generate();
    const a = key.toUint8Array();
    const b = key.toUint8Array();
    expect(a).toEqual(b);
    expect(a).not.toBe(b);
    expect(a.buffer).not.toBe(b.buffer);
  });

  it("is not corrupted when the caller zeroes the returned bytes", () => {
    const key = generate();
    const hexBefore = key.toHexString();
    const publicKeyBefore = key.publicKey().toString();
    key.toUint8Array().fill(0);
    expect(key.toHexString()).toBe(hexBefore);
    expect(key.publicKey().toString()).toBe(publicKeyBefore);
    expect(key.toUint8Array().some((byte) => byte !== 0)).toBe(true);
  });

  it("is not corrupted when the caller transfers (detaches) the returned buffer", () => {
    const key = generate();
    const hexBefore = key.toHexString();
    const bytes = key.toUint8Array();
    const moved = structuredClone(bytes, { transfer: [bytes.buffer as ArrayBuffer] });
    expect(bytes.byteLength).toBe(0); // detached
    expect(Array.from(moved)).toEqual(Array.from(Buffer.from(hexBefore.slice(2), "hex")));
    expect(key.toHexString()).toBe(hexBefore);
    expect(Array.from(key.toUint8Array())).toEqual(Array.from(moved));
  });

  it("clear() still disables the key", () => {
    const key = generate();
    key.clear();
    expect(key.isCleared()).toBe(true);
    expect(() => key.toUint8Array()).toThrow(/cleared from memory/);
  });
});
