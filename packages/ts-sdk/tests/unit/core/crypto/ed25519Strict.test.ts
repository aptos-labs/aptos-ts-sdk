// Copyright © Aptos Foundation
// SPDX-License-Identifier: Apache-2.0

import * as nodeCryptoModule from "node:crypto";
import { ed25519 } from "@noble/curves/ed25519.js";
import { sha512 } from "@noble/hashes/sha2.js";
import { describe, expect, it } from "vitest";
import { Ed25519PublicKey, Ed25519Signature } from "../../../../src/index.js";
import {
  createNobleCrypto,
  createNodeCrypto,
  ED25519_SMALL_ORDER_ENCODINGS,
  isStrictEd25519PointEncoding,
  type NodeCryptoLike,
} from "../../../../src/core/crypto/nativeCrypto.js";

const { Point } = ed25519;
const L = Point.Fn.ORDER;
const noble = createNobleCrypto();
// Import node:crypto directly so this also runs under `pnpm unit-test:noble`.
const node = createNodeCrypto(nodeCryptoModule as unknown as NodeCryptoLike, noble);
const providers = [noble, node];

const fromHex = (hex: string) => Uint8Array.from(hex.match(/../g)!.map((b) => Number.parseInt(b, 16)));
const toHex = (bytes: Uint8Array) => Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
const leToBigInt = (bytes: Uint8Array) => {
  let n = 0n;
  for (let i = bytes.length - 1; i >= 0; i -= 1) n = (n << 8n) | BigInt(bytes[i]);
  return n;
};
const bigIntToLe32 = (n: bigint) => {
  const out = new Uint8Array(32);
  for (let i = 0; i < 32; i += 1) out[i] = Number((n >> BigInt(8 * i)) & 0xffn);
  return out;
};
const concat = (...parts: Uint8Array[]) => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
};

/** An order-8 point generating the torsion subgroup. */
const T8 = Point.fromBytes(fromHex(ED25519_SMALL_ORDER_ENCODINGS[4]));

/** Produces `R || S` for an arbitrary nonce point `R` (so `R` may carry a torsion component). */
function signWith(scalar: bigint, nonce: bigint, R: typeof Point.BASE, A: Uint8Array, msg: Uint8Array) {
  const rBytes = R.toBytes();
  const k = leToBigInt(sha512(concat(rBytes, A, msg))) % L;
  const s = (nonce + k * scalar) % L;
  return concat(rBytes, bigIntToLe32(s));
}

function expectAll(sig: Uint8Array, msg: Uint8Array, pk: Uint8Array, expected: boolean) {
  for (const p of providers) {
    expect({ provider: p.name, result: p.ed25519.verify(sig, msg, pk) }).toEqual({
      provider: p.name,
      result: expected,
    });
  }
}

describe("strict Ed25519 verification (verify_strict semantics) on every provider", () => {
  const msg = new Uint8Array([1, 2, 3]);

  it("blocklists exactly the eight torsion points", () => {
    const torsion = new Set<string>();
    let P = Point.ZERO;
    for (let i = 0; i < 8; i += 1) {
      torsion.add(toHex(P.toBytes()));
      expect(P.isSmallOrder()).toBe(true);
      P = P.add(T8);
    }
    // Both sign choices of the order-4 points (x = ±sqrt(-1), y = 0) are torsion points.
    expect(new Set(ED25519_SMALL_ORDER_ENCODINGS)).toEqual(torsion);
  });

  it("accepts honest signatures on every provider", () => {
    for (let i = 0; i < 20; i += 1) {
      const sk = ed25519.utils.randomSecretKey();
      const pk = ed25519.getPublicKey(sk);
      const m = noble.randomBytes(i * 7);
      expectAll(ed25519.sign(m, sk), m, pk, true);
    }
  });

  it("rejects the identity-key forgery that verifies for any message", () => {
    const identity = fromHex(ED25519_SMALL_ORDER_ENCODINGS[0]);
    const sig = concat(identity, new Uint8Array(32));
    expectAll(sig, msg, identity, false);
    expectAll(sig, new Uint8Array([9, 9, 9]), identity, false);
    expect(
      new Ed25519PublicKey(identity).verifySignature({ message: "0x010203", signature: new Ed25519Signature(sig) }),
    ).toBe(false);
  });

  it("rejects every small-order public key and small-order R", () => {
    const sk = ed25519.utils.randomSecretKey();
    const pk = ed25519.getPublicKey(sk);
    const good = ed25519.sign(msg, sk);
    for (const enc of ED25519_SMALL_ORDER_ENCODINGS) {
      const small = fromHex(enc);
      expectAll(concat(small, new Uint8Array(32)), msg, small, false);
      expectAll(concat(small, good.subarray(32)), msg, pk, false);
    }
  });

  it("rejects non-canonical point encodings", () => {
    // y = p + 1 (non-canonical identity) and y = 1 / y = p - 1 with the sign bit set (x = 0).
    const nonCanonical = [
      "eeffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff7f",
      "0100000000000000000000000000000000000000000000000000000000000080",
      "ecffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff",
    ].map(fromHex);
    for (const enc of nonCanonical) {
      expect(isStrictEd25519PointEncoding(enc)).toBe(false);
      expectAll(concat(enc, new Uint8Array(32)), msg, enc, false);
    }
  });

  it("rejects mixed-order R that the cofactored equation (noble default) accepts", () => {
    const sk = ed25519.utils.randomSecretKey();
    const { scalar, pointBytes: pk } = ed25519.utils.getExtendedPublicKey(sk);
    const nonce = leToBigInt(noble.randomBytes(32)) % L;
    const sig = signWith(scalar, nonce, Point.BASE.multiply(nonce).add(T8), pk, msg);
    expect(ed25519.verify(sig, msg, pk)).toBe(true); // cofactored / ZIP-215 accepts
    expectAll(sig, msg, pk, false);
  });

  it("agrees across providers for mixed-order public keys", () => {
    const sk = ed25519.utils.randomSecretKey();
    const { scalar } = ed25519.utils.getExtendedPublicKey(sk);
    for (let i = 0; i < 16; i += 1) {
      const mixedA = Point.BASE.multiply(scalar).add(T8).toBytes();
      const m = concat(msg, Uint8Array.of(i));
      const nonce = leToBigInt(noble.randomBytes(32)) % L;
      const sig = signWith(scalar, nonce, Point.BASE.multiply(nonce), mixedA, m);
      expect(noble.ed25519.verify(sig, m, mixedA)).toBe(node.ed25519.verify(sig, m, mixedA));
    }
  });

  it("rejects S >= L", () => {
    const sk = ed25519.utils.randomSecretKey();
    const pk = ed25519.getPublicKey(sk);
    const sig = ed25519.sign(msg, sk);
    const s = leToBigInt(sig.subarray(32));
    expectAll(concat(sig.subarray(0, 32), bigIntToLe32(s + L)), msg, pk, false);
  });
});
