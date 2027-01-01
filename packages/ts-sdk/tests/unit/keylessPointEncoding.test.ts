// Copyright © Aptos Foundation
// SPDX-License-Identifier: Apache-2.0

import { bn254 } from "@noble/curves/bn254.js";
import { Ed25519PrivateKey } from "../../src/index.js";
import { EphemeralPublicKey, EphemeralSignature } from "../../src/core/crypto/ephemeral.js";
import {
  EphemeralCertificate,
  Groth16VerificationKey,
  Groth16Zkp,
  KeylessConfiguration,
  KeylessPublicKey,
  KeylessSignature,
  MoveJWK,
  verifyKeylessSignatureWithJwkAndConfig,
  ZeroKnowledgeSig,
  ZkProof,
} from "../../src/core/crypto/keyless.js";

const { Fp, Fp2, Fr } = bn254.fields;
const G1 = bn254.G1.Point.BASE;
const G2 = bn254.G2.Point.BASE;

/** 32-byte little-endian encoding of a field element (no flags). */
function le32(x: bigint): Uint8Array {
  const out = new Uint8Array(32);
  let v = x;
  for (let i = 0; i < 32; i += 1) {
    out[i] = Number(v & 0xffn);
    v >>= 8n;
  }
  return out;
}

/** arkworks-style compressed G1 encoding, optionally with an overridden (non-canonical) x. */
function encodeG1(point: typeof G1, xOverride?: bigint): Uint8Array {
  const { x, y } = point.toAffine();
  const bytes = le32(xOverride ?? x);
  if (y > Fp.neg(y)) bytes[31] |= 0x80;
  return bytes;
}

/** arkworks-style compressed G2 encoding, optionally with an overridden (non-canonical) x.c0. */
function encodeG2(point: typeof G2, x0Override?: bigint): Uint8Array {
  const { x, y } = point.toAffine();
  const x0 = le32(x0Override ?? x.c0);
  const x1 = le32(x.c1);
  const negY = Fp2.neg(y);
  if (y.c1 > negY.c1 || (y.c1 === negY.c1 && y.c0 > negY.c0)) x1[31] |= 0x80;
  return new Uint8Array([...x0, ...x1]);
}

describe("Groth16 point decoding", () => {
  const g1 = encodeG1(G1);
  const g2 = encodeG2(G2);

  it("decodes canonical encodings", () => {
    const proof = new Groth16Zkp({ a: g1, b: g2, c: g1 });
    expect(proof.a.toProjectivePoint().equals(G1)).toBe(true);
    expect(proof.b.toProjectivePoint().equals(G2)).toBe(true);
  });

  it("rejects a G1 x coordinate that is not reduced mod p", () => {
    const nonCanonical = encodeG1(G1, G1.toAffine().x + Fp.ORDER);
    expect(nonCanonical).not.toEqual(g1);
    const proof = new Groth16Zkp({ a: nonCanonical, b: g2, c: g1 });
    expect(() => proof.a.toProjectivePoint()).toThrow(/canonical/);
  });

  it("rejects a G2 x coordinate that is not reduced mod p", () => {
    const nonCanonical = encodeG2(G2, G2.toAffine().x.c0 + Fp.ORDER);
    const proof = new Groth16Zkp({ a: g1, b: nonCanonical, c: g1 });
    expect(() => proof.b.toProjectivePoint()).toThrow(/canonical/);
  });

  it("rejects encodings with the point-at-infinity flag set", () => {
    const g1Inf = new Uint8Array(g1);
    g1Inf[31] |= 0x40;
    expect(() => new Groth16Zkp({ a: g1Inf, b: g2, c: g1 }).a.toProjectivePoint()).toThrow(/infinity/);

    const g2Inf = new Uint8Array(g2);
    g2Inf[63] |= 0x40;
    expect(() => new Groth16Zkp({ a: g1, b: g2Inf, c: g1 }).b.toProjectivePoint()).toThrow(/infinity/);
  });

  it("rejects a proof whose A point uses a non-canonical encoding", () => {
    const [alpha, beta, gamma, delta, ic0, ic1] = [3n, 5n, 7n, 11n, 13n, 17n];
    const publicInputsHash = 12345n;
    const vk = new Groth16VerificationKey({
      alphaG1: encodeG1(G1.multiply(alpha)),
      betaG2: encodeG2(G2.multiply(beta)),
      gammaG2: encodeG2(G2.multiply(gamma)),
      deltaG2: encodeG2(G2.multiply(delta)),
      gammaAbcG1: [encodeG1(G1.multiply(ic0)), encodeG1(G1.multiply(ic1))],
    });
    const acc = Fr.create(ic0 + ic1 * publicInputsHash);
    // With B = G2, a valid proof has a = alpha*beta + gamma*acc + c*delta (as scalars of the generators).
    // Pick `a` so that x(A) + p still fits in the 254 bits available for the encoding.
    let a = 19n;
    while (G1.multiply(a).toAffine().x + Fp.ORDER >= 1n << 254n) a += 1n;
    const c = Fr.mul(Fr.sub(a, Fr.add(Fr.mul(alpha, beta), Fr.mul(gamma, acc))), Fr.inv(delta));
    const A = G1.multiply(a);
    const b = encodeG2(G2);
    const C = encodeG1(G1.multiply(c));

    const canonical = new Groth16Zkp({ a: encodeG1(A), b, c: C });
    expect(vk.verifyProof({ publicInputsHash, groth16Proof: canonical })).toBe(true);

    const nonCanonical = new Groth16Zkp({ a: encodeG1(A, A.toAffine().x + Fp.ORDER), b, c: C });
    expect(() => vk.verifyProof({ publicInputsHash, groth16Proof: nonCanonical })).toThrow(/canonical/);
  });
});

describe("keyless public inputs hash", () => {
  // Captures the public inputs hash passed to the Groth16 verifier.
  function publicInputsHashFor(extraField?: string, overrideAudVal?: string): bigint {
    const g1 = encodeG1(G1);
    const g2 = encodeG2(G2);
    const vk = new Groth16VerificationKey({ alphaG1: g1, betaG2: g2, deltaG2: g2, gammaAbcG1: [g1, g1], gammaG2: g2 });
    let seen: bigint | undefined;
    vk.verifyProof = ({ publicInputsHash }) => {
      seen = publicInputsHash;
      return true;
    };
    const publicKey = KeylessPublicKey.create({
      iss: "https://accounts.google.com",
      uidKey: "sub",
      uidVal: "1",
      aud: "a",
      pepper: new Uint8Array(31),
    });
    const esk = new Ed25519PrivateKey(`0x${"11".repeat(32)}`);
    const message = new Uint8Array([1, 2, 3]);
    const signature = new KeylessSignature({
      jwtHeader: '{"alg":"RS256","kid":"k"}',
      expiryDateSecs: Math.floor(Date.now() / 1000) + 1000,
      ephemeralPublicKey: new EphemeralPublicKey(esk.publicKey()),
      ephemeralSignature: new EphemeralSignature(esk.sign(message)),
      ephemeralCertificate: new EphemeralCertificate(
        new ZeroKnowledgeSig({
          proof: new ZkProof(new Groth16Zkp({ a: g1, b: g2, c: g1 }), 0),
          expHorizonSecs: 100,
          extraField,
          overrideAudVal,
        }),
        0,
      ),
    });
    const jwk = new MoveJWK({ kid: "k", kty: "RSA", alg: "RS256", e: "AQAB", n: `${"BwcH".repeat(85)}Bw` });
    verifyKeylessSignatureWithJwkAndConfig({
      publicKey,
      message,
      signature,
      jwk,
      keylessConfig: new KeylessConfiguration({ verificationKey: vk }),
    });
    expect(seen).toBeDefined();
    return seen!;
  }

  it('distinguishes extraField None from Some("")', () => {
    expect(publicInputsHashFor("")).not.toEqual(publicInputsHashFor(undefined));
  });

  it('distinguishes overrideAudVal None from Some("")', () => {
    expect(publicInputsHashFor(undefined, "")).not.toEqual(publicInputsHashFor(undefined, undefined));
  });
});
