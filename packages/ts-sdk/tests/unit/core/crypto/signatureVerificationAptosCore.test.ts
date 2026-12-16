// Copyright © Aptos Foundation
// SPDX-License-Identifier: Apache-2.0

// Signature verification must agree with what aptos-core accepts on chain:
//   - WebAuthn: `PartialAuthenticatorAssertionResponse::verify` (types/src/transaction/webauthn.rs)
//   - AnyPublicKey / AnySignature pairing: `AnySignature::verify` (types/src/transaction/authenticator.rs)
//   - MultiEd25519: `MultiEd25519Signature::verify_arbitrary_msg` and `MultiEd25519PublicKey::new`
//     (crates/aptos-crypto/src/multi_ed25519.rs)
//   - MultiKey: `MultiKey::new` (types/src/transaction/authenticator.rs)

import { createHash, generateKeyPairSync, sign as nodeSign } from "node:crypto";
import { p256 } from "@noble/curves/nist.js";
import { describe, expect, it } from "vitest";
import { AptosConfig } from "../../../../src/api/aptosConfig.js";
import { Ed25519PrivateKey, Ed25519Signature } from "../../../../src/core/crypto/ed25519.js";
import { MultiEd25519PublicKey, MultiEd25519Signature } from "../../../../src/core/crypto/multiEd25519.js";
import { MultiKey, MultiKeySignature } from "../../../../src/core/crypto/multiKey.js";
import {
  bigIntToBytesBE32,
  bytesToBigIntBE,
  SECP256R1_HALF_N,
  SECP256R1_N,
} from "../../../../src/core/crypto/nativeCrypto.js";
import { Secp256k1PrivateKey, Secp256k1Signature } from "../../../../src/core/crypto/secp256k1.js";
import {
  Secp256r1PrivateKey,
  Secp256r1PublicKey,
  Secp256r1Signature,
  WebAuthnSignature,
} from "../../../../src/core/crypto/secp256r1.js";
import { AnyPublicKey, AnySignature } from "../../../../src/core/crypto/singleKey.js";
import { Hex } from "../../../../src/core/hex.js";
import { Deserializer } from "../../../../src/bcs/deserializer.js";
import { Serializer } from "../../../../src/bcs/serializer.js";
import { AnySignatureVariant } from "../../../../src/types/index.js";
import { Network } from "../../../../src/utils/apiEndpoints.js";
import { base64UrlEncode } from "../../../../src/utils/helpers.js";

const aptosConfig = new AptosConfig({ network: Network.LOCAL });
const MESSAGE = new Uint8Array([0xde, 0xad, 0xbe, 0xef, 0x00, 0x01]);

const sha256 = (data: Uint8Array) => new Uint8Array(createHash("sha256").update(data).digest());
const sha3 = (data: Uint8Array) => new Uint8Array(createHash("sha3-256").update(data).digest());
const utf8 = (text: string) => new TextEncoder().encode(text);
const concat = (...parts: Uint8Array[]) => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let offset = 0;
  for (const p of parts) {
    out.set(p, offset);
    offset += p.length;
  }
  return out;
};

// region WebAuthn helpers

/** A P-256 passkey generated with node:crypto (independent of the SDK's own signing code). */
function generatePasskey() {
  const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const jwk = publicKey.export({ format: "jwk" }) as { x: string; y: string };
  const raw = concat(
    new Uint8Array([0x04]),
    new Uint8Array(Buffer.from(jwk.x, "base64url")),
    new Uint8Array(Buffer.from(jwk.y, "base64url")),
  );
  return {
    publicKey: new Secp256r1PublicKey(raw),
    /** ECDSA P-256 / SHA-256 over `data`, normalized to low-S as aptos-core requires. */
    sign(data: Uint8Array): Uint8Array {
      const sig = new Uint8Array(nodeSign("sha256", data, { key: privateKey, dsaEncoding: "ieee-p1363" }));
      const s = bytesToBigIntBE(sig.subarray(32));
      return s > SECP256R1_HALF_N ? concat(sig.subarray(0, 32), bigIntToBytesBE32(SECP256R1_N - s)) : sig;
    },
  };
}

const AUTHENTICATOR_DATA = Hex.fromHexInput(
  "49960de5880e8c687434170f6476605b8fe4aeb9a28632c7995cf3ba831d97631d00000000",
).toUint8Array();

function clientData(overrides: Record<string, unknown> = {}, message: Uint8Array = MESSAGE): Uint8Array {
  return utf8(
    JSON.stringify({
      type: "webauthn.get",
      challenge: base64UrlEncode(sha3(message)),
      origin: "http://localhost:5173",
      crossOrigin: false,
      ...overrides,
    }),
  );
}

/** Builds an assertion the way a browser authenticator does: sign authenticatorData || SHA-256(clientDataJSON). */
function assertion(
  passkey: ReturnType<typeof generatePasskey>,
  clientDataJSON: Uint8Array,
  authenticatorData: Uint8Array = AUTHENTICATOR_DATA,
): WebAuthnSignature {
  const signature = passkey.sign(concat(authenticatorData, sha256(clientDataJSON)));
  return new WebAuthnSignature(signature, authenticatorData, clientDataJSON);
}

function modPow(base: bigint, exponent: bigint, modulus: bigint): bigint {
  let result = 1n;
  let b = base % modulus;
  let e = exponent;
  while (e > 0n) {
    if (e & 1n) result = (result * b) % modulus;
    b = (b * b) % modulus;
    e >>= 1n;
  }
  return result;
}

/**
 * Builds a public key for which `(r, s)` is a valid P-256 signature over `digest`, for a chosen `s`.
 * With a fixed nonce `k` (so `r = (kG).x`), the private key is `d = (s*k - z) / r mod n`.
 */
function craftValidSignature(digest: Uint8Array, s: bigint) {
  const n = SECP256R1_N;
  const k = 0x1234567890abcdef1234567890abcdefn;
  const r = p256.Point.BASE.multiply(k).x % n;
  const z = bytesToBigIntBE(digest) % n;
  const d = (((((s * k - z) % n) + n) % n) * modPow(r, n - 2n, n)) % n;
  return {
    publicKey: new Secp256r1PublicKey(p256.Point.BASE.multiply(d).toBytes(false)),
    signature: concat(bigIntToBytesBE32(r), bigIntToBytesBE32(s)),
  };
}

// endregion

describe("WebAuthn verification matches aptos-core", () => {
  // Real passkey assertions from aptos-core's webauthn.rs tests
  // (`verify_real_partial_authenticator_assertion_response[_from_spc]`), produced with
  // https://github.com/aptos-labs/passkeys-ts. The signed challenge is SHA3-256 of the
  // RawTransaction signing message.
  const RAW_TXN_BCS =
    "000000000000000000000000000000000000000000000000000000000000000100000000000000000200000000000000000000000000" +
    "000000000000000000000000000000000000010d6170746f735f6163636f756e740e7472616e736665725f636f696e7301070000000000" +
    "0000000000000000000000000000000000000000000000000000010a6170746f735f636f696e094170746f73436f696e00022000000000" +
    "0000000000000000000000000000000000000000000000000000000108e803000000000000e80300000000000064000000000000008074" +
    "17bcbe00000059";
  const signingMessage = concat(sha3(utf8("APTOS::RawTransaction")), Hex.fromHexInput(RAW_TXN_BCS).toUint8Array());

  const realVector = {
    publicKey: new Secp256r1PublicKey(
      "04c5d2864ca7d52815f25f452b34dd0a14c38279fd1c1d93b971cb7f5180fd5b86" +
        "463f085b6c8ae8071e7ecadf6ccffa588a8ae424d5a6486d4fc58546f5007dc8",
    ),
    signature: new WebAuthnSignature(
      "71a8d884e7f00c27b810f6e6a68e46758302039b2c57ecc0c01c6e02218f11c8" +
        "3edd66e393187e600aa8c7b8550b03d418940c763c747b75e49f8beb8206723c",
      AUTHENTICATOR_DATA,
      utf8(
        '{"type":"webauthn.get","challenge":"eUf1aXwdtHKnIYUXkTgHxmWtYQ_U0c3O8Ldmx3PTA_g",' +
          '"origin":"http://localhost:5173","crossOrigin":false}',
      ),
    ),
  };

  const spcVector = {
    publicKey: new Secp256r1PublicKey(
      "041d724e67806fddd7bf619a60efd25777032aa25e457e6362aaa08a3cbff5dd1b" +
        "babe8d0d3e47844bb454f973a5ebd9b7694e1a1d2a88d5df172b6ca822cf67c1",
    ),
    signature: new WebAuthnSignature(
      "fe2847b5d8bb6176c46afbaa6a2fb84daebb12870eb8959225500a2589bb4454" +
        "2b1df6782017fe45e42b947af4d8b7508b380c3ec33161b8b9aab88a7b276aed",
      "49960de5880e8c687434170f6476605b8fe4aeb9a28632c7995cf3ba831d97630500000000",
      utf8(
        '{"type":"payment.get","challenge":"eUf1aXwdtHKnIYUXkTgHxmWtYQ_U0c3O8Ldmx3PTA_g",' +
          '"origin":"http://localhost:5173","crossOrigin":false,"payment":{"rpId":"localhost",' +
          '"topOrigin":"http://localhost:5173","payeeOrigin":"https://localhost:4000","total":' +
          '{"value":"1.01","currency":"APT"},"instrument":{"icon":' +
          '"https://aptoslabs.com/assets/favicon-2c9e23abc3a3f4c45038e8c784b0a4ecb9051baa.ico",' +
          '"displayName":"Petra test"}},"other_keys_can_be_added_here":' +
          '"do not compare clientDataJSON against a template. See https://goo.gl/yabPex"}',
      ),
    ),
  };

  it("accepts aptos-core's real passkey assertion vectors", async () => {
    for (const { publicKey, signature } of [realVector, spcVector]) {
      expect(publicKey.verifyBytes({ message: signingMessage, signature })).toBe(true);
      const anyPublicKey = new AnyPublicKey(publicKey);
      const anySignature = new AnySignature(signature);
      expect(anyPublicKey.verifySignature({ message: signingMessage, signature: anySignature })).toBe(true);
      await expect(
        anyPublicKey.verifySignatureAsync({ aptosConfig, message: signingMessage, signature: anySignature }),
      ).resolves.toBe(true);
      // Round-trips through BCS like a submitted authenticator.
      const restored = AnySignature.deserialize(new Deserializer(anySignature.bcsToBytes()));
      expect(anyPublicKey.verifySignature({ message: signingMessage, signature: restored })).toBe(true);
    }
  });

  it("rejects aptos-core's failure cases for the real vector", () => {
    const { publicKey, signature } = realVector;
    const sig = signature.signature.toUint8Array();
    const authData = signature.authenticatorData.toUint8Array();
    const cdj = signature.clientDataJSON.toUint8Array();
    // Empty clientDataJSON / authenticatorData, wrong message, wrong public key.
    expect(
      publicKey.verifyBytes({
        message: signingMessage,
        signature: new WebAuthnSignature(sig, authData, new Uint8Array(0)),
      }),
    ).toBe(false);
    expect(
      publicKey.verifyBytes({ message: signingMessage, signature: new WebAuthnSignature(sig, new Uint8Array(0), cdj) }),
    ).toBe(false);
    expect(publicKey.verifyBytes({ message: MESSAGE, signature })).toBe(false);
    expect(spcVector.publicKey.verifyBytes({ message: signingMessage, signature })).toBe(false);
  });

  it("accepts a genuine assertion built per aptos-core rules (node:crypto P-256 key)", async () => {
    const passkey = generatePasskey();
    const signature = assertion(passkey, clientData());
    const anyPublicKey = new AnyPublicKey(passkey.publicKey);
    expect(passkey.publicKey.verifyBytes({ message: MESSAGE, signature })).toBe(true);
    expect(passkey.publicKey.verifySignature({ message: MESSAGE, signature })).toBe(true);
    expect(anyPublicKey.verifySignature({ message: MESSAGE, signature: new AnySignature(signature) })).toBe(true);
    await expect(
      anyPublicKey.verifySignatureAsync({ aptosConfig, message: MESSAGE, signature: new AnySignature(signature) }),
    ).resolves.toBe(true);
  });

  it("accepts every client data type and optional field form aptos-core accepts", () => {
    const passkey = generatePasskey();
    const variants: Array<Record<string, unknown>> = [
      { type: "webauthn.create" },
      { type: "payment.get" },
      { crossOrigin: true },
      { crossOrigin: null },
      { crossOrigin: undefined }, // key omitted by JSON.stringify
      { extra: { nested: [1, 2, 3] }, topOrigin: "https://example.com" },
      { challenge: `${base64UrlEncode(sha3(MESSAGE))}=` }, // trailing padding is ignored
      { challenge: Buffer.from(sha3(MESSAGE)).toString("base64") }, // standard base64 alphabet
    ];
    for (const overrides of variants) {
      const signature = assertion(passkey, clientData(overrides));
      expect({ overrides, ok: passkey.publicKey.verifyBytes({ message: MESSAGE, signature }) }).toEqual({
        overrides,
        ok: true,
      });
    }
  });

  it("rejects a raw Secp256r1 signature wrapped in a WebAuthn signature with junk data", () => {
    const privateKey = Secp256r1PrivateKey.generate();
    const publicKey = new AnyPublicKey(privateKey.publicKey());
    const raw = privateKey.signBytes(MESSAGE).toUint8Array();
    for (const [authData, cdj] of [
      [new Uint8Array([1]), utf8("{}")],
      [new Uint8Array(0), new Uint8Array(0)],
      [AUTHENTICATOR_DATA, clientData()],
    ] as const) {
      const forged = new AnySignature(new WebAuthnSignature(raw, authData, cdj));
      expect(publicKey.verifySignature({ message: MESSAGE, signature: forged })).toBe(false);
    }
  });

  it("rejects assertions whose challenge is not SHA3-256 of the message", () => {
    const passkey = generatePasskey();
    const rejected = [
      clientData({}, new Uint8Array([1, 2, 3])), // challenge for another message
      clientData({ challenge: base64UrlEncode(MESSAGE) }), // raw message, not its hash
      clientData({ challenge: base64UrlEncode(sha256(MESSAGE)) }), // wrong hash
      clientData({ challenge: `${base64UrlEncode(sha3(MESSAGE)).slice(0, 20)}+/${base64UrlEncode(sha3(MESSAGE))}` }),
      clientData({ challenge: ` ${base64UrlEncode(sha3(MESSAGE))}` }), // whitespace is not base64
    ];
    for (const cdj of rejected) {
      expect(passkey.publicKey.verifyBytes({ message: MESSAGE, signature: assertion(passkey, cdj) })).toBe(false);
    }
  });

  it("rejects client data that aptos-core cannot parse", () => {
    const passkey = generatePasskey();
    const good = new TextDecoder().decode(clientData());
    const rejected = [
      clientData({ type: "webauthn.other" }),
      clientData({ type: undefined }),
      clientData({ origin: undefined }),
      clientData({ origin: 5 }),
      clientData({ challenge: 5 }),
      clientData({ crossOrigin: "false" }),
      utf8(`[${good}]`),
      utf8(`\uFEFF${good}`), // byte-order mark
      concat(clientData().subarray(0, -1), new Uint8Array([0xff]), utf8("}")), // invalid UTF-8
      utf8(good.slice(0, -1)), // truncated JSON
    ];
    for (const cdj of rejected) {
      expect(passkey.publicKey.verifyBytes({ message: MESSAGE, signature: assertion(passkey, cdj) })).toBe(false);
    }
  });

  it("rejects tampered authenticator data, client data, or signature", () => {
    const passkey = generatePasskey();
    const cdj = clientData();
    const signature = assertion(passkey, cdj);
    const sig = signature.signature.toUint8Array();
    const authData = AUTHENTICATOR_DATA.slice();
    authData[32] ^= 0x01;
    const otherCdj = clientData({ origin: "https://evil.example" });
    const flipped = sig.slice();
    flipped[10] ^= 0x01;
    const s = bytesToBigIntBE(sig.subarray(32));
    const highS = concat(sig.subarray(0, 32), bigIntToBytesBE32(SECP256R1_N - s));
    for (const bad of [
      new WebAuthnSignature(sig, authData, cdj),
      new WebAuthnSignature(sig, AUTHENTICATOR_DATA, otherCdj),
      new WebAuthnSignature(flipped, AUTHENTICATOR_DATA, cdj),
      new WebAuthnSignature(highS, AUTHENTICATOR_DATA, cdj), // malleated (high-S) signature
      new WebAuthnSignature(sig.subarray(0, 63), AUTHENTICATOR_DATA, cdj),
    ]) {
      expect(passkey.publicKey.verifyBytes({ message: MESSAGE, signature: bad })).toBe(false);
    }
  });

  it("enforces aptos-core's strict low-S bound: s = floor(n / 2) - 1 verifies, s = floor(n / 2) does not", () => {
    const cdj = clientData();
    const digest = sha256(concat(AUTHENTICATOR_DATA, sha256(cdj)));
    for (const [s, expected] of [
      [SECP256R1_HALF_N - 1n, true],
      [SECP256R1_HALF_N, false],
    ] as const) {
      const { publicKey, signature } = craftValidSignature(digest, s);
      const webAuthn = new WebAuthnSignature(signature, AUTHENTICATOR_DATA, cdj);
      expect({ s, ok: publicKey.verifyBytes({ message: MESSAGE, signature: webAuthn }) }).toEqual({ s, ok: expected });
    }
  });

  it("verifies WebAuthn signers inside a MultiKey", () => {
    const passkey = generatePasskey();
    const ed = Ed25519PrivateKey.generate();
    const multiKey = new MultiKey({ publicKeys: [ed.publicKey(), passkey.publicKey], signaturesRequired: 1 });
    const good = { signatures: [assertion(passkey, clientData())], bitmap: multiKey.createBitmap({ bits: [1] }) };
    expect(multiKey.verifySignature({ message: MESSAGE, signature: new MultiKeySignature(good) })).toBe(true);
    const junk = new WebAuthnSignature(
      Secp256r1PrivateKey.generate().signBytes(MESSAGE).toUint8Array(),
      new Uint8Array(0),
      new Uint8Array(0),
    );
    expect(
      multiKey.verifySignature({
        message: MESSAGE,
        signature: new MultiKeySignature({ signatures: [junk], bitmap: good.bitmap }),
      }),
    ).toBe(false);
  });
});

describe("AnyPublicKey requires the AnySignature variant aptos-core pairs with the key", () => {
  const ed = Ed25519PrivateKey.generate();
  const k1 = Secp256k1PrivateKey.generate();
  const edPublicKey = new AnyPublicKey(ed.publicKey());
  const k1PublicKey = new AnyPublicKey(k1.publicKey());

  it("accepts matching variants", async () => {
    const edSig = new AnySignature(ed.signBytes(MESSAGE));
    const k1Sig = new AnySignature(k1.signBytes(MESSAGE));
    expect(edSig.variant).toBe(AnySignatureVariant.Ed25519);
    expect(k1Sig.variant).toBe(AnySignatureVariant.Secp256k1);
    expect(edPublicKey.verifySignature({ message: MESSAGE, signature: edSig })).toBe(true);
    expect(k1PublicKey.verifySignature({ message: MESSAGE, signature: k1Sig })).toBe(true);
    await expect(edPublicKey.verifySignatureAsync({ aptosConfig, message: MESSAGE, signature: edSig })).resolves.toBe(
      true,
    );
  });

  it("rejects an Ed25519 signature tagged as Secp256k1", async () => {
    const mislabeled = new AnySignature(new Secp256k1Signature(ed.signBytes(MESSAGE).toUint8Array()));
    expect(mislabeled.variant).toBe(AnySignatureVariant.Secp256k1);
    expect(edPublicKey.verifySignature({ message: MESSAGE, signature: mislabeled })).toBe(false);
    await expect(
      edPublicKey.verifySignatureAsync({ aptosConfig, message: MESSAGE, signature: mislabeled }),
    ).resolves.toBe(false);
    await expect(
      edPublicKey.verifySignatureAsync({
        aptosConfig,
        message: MESSAGE,
        signature: mislabeled,
        options: { throwErrorWithReason: true },
      }),
    ).rejects.toThrow(/variant/);
  });

  it("rejects a Secp256k1 signature tagged as WebAuthn", async () => {
    const mislabeled = new AnySignature(
      new WebAuthnSignature(k1.signBytes(MESSAGE).toUint8Array(), new Uint8Array(37), new Uint8Array(0)),
    );
    expect(k1PublicKey.verifySignature({ message: MESSAGE, signature: mislabeled })).toBe(false);
    await expect(
      k1PublicKey.verifySignatureAsync({ aptosConfig, message: MESSAGE, signature: mislabeled }),
    ).resolves.toBe(false);
  });

  it("rejects an Ed25519 signature tagged as WebAuthn for an Ed25519 key", () => {
    const mislabeled = new AnySignature(
      new WebAuthnSignature(ed.signBytes(MESSAGE).toUint8Array(), new Uint8Array(0), new Uint8Array(0)),
    );
    expect(edPublicKey.verifySignature({ message: MESSAGE, signature: mislabeled })).toBe(false);
  });

  it("returns false (does not throw) for a signature that is not an AnySignature", () => {
    const raw = ed.signBytes(MESSAGE) as unknown as AnySignature;
    expect(() => edPublicKey.verifySignature({ message: MESSAGE, signature: raw })).not.toThrow();
    expect(edPublicKey.verifySignature({ message: MESSAGE, signature: raw })).toBe(false);
  });
});

describe("Direct public key verification enforces runtime signature class", () => {
  const ed = Ed25519PrivateKey.generate();
  const k1 = Secp256k1PrivateKey.generate();
  const r1 = Secp256r1PrivateKey.generate();

  it("Ed25519PublicKey rejects non-Ed25519Signature instances even with valid raw bytes", () => {
    const validBytes = ed.signBytes(MESSAGE).toUint8Array();
    const asK1 = new Secp256k1Signature(validBytes);
    const asWebAuthn = new WebAuthnSignature(validBytes, new Uint8Array(0), new Uint8Array(0));
    expect(ed.publicKey().verifyBytes({ message: MESSAGE, signature: asK1 })).toBe(false);
    expect(ed.publicKey().verifySignature({ message: MESSAGE, signature: asK1 })).toBe(false);
    expect(ed.publicKey().verifyBytes({ message: MESSAGE, signature: asWebAuthn })).toBe(false);
  });

  it("Secp256k1PublicKey rejects non-Secp256k1Signature instances even with valid raw bytes", () => {
    const validBytes = k1.signBytes(MESSAGE).toUint8Array();
    const asEd = new Ed25519Signature(validBytes) as unknown as Secp256k1Signature;
    const asWebAuthn = new WebAuthnSignature(
      validBytes,
      new Uint8Array(0),
      new Uint8Array(0),
    ) as unknown as Secp256k1Signature;
    expect(k1.publicKey().verifyBytes({ message: MESSAGE, signature: asEd })).toBe(false);
    expect(k1.publicKey().verifySignature({ message: MESSAGE, signature: asEd })).toBe(false);
    expect(k1.publicKey().verifyBytes({ message: MESSAGE, signature: asWebAuthn })).toBe(false);
  });

  it("Secp256r1PublicKey rejects non-Secp256r1Signature/WebAuthnSignature instances even with valid raw bytes", () => {
    const validBytes = r1.signBytes(MESSAGE).toUint8Array();
    expect(r1.publicKey().verifyBytes({ message: MESSAGE, signature: new Secp256r1Signature(validBytes) })).toBe(true);
    const asEd = new Ed25519Signature(validBytes);
    const asK1 = new Secp256k1Signature(validBytes);
    expect(r1.publicKey().verifyBytes({ message: MESSAGE, signature: asEd })).toBe(false);
    expect(r1.publicKey().verifySignature({ message: MESSAGE, signature: asEd })).toBe(false);
    expect(r1.publicKey().verifyBytes({ message: MESSAGE, signature: asK1 })).toBe(false);
    expect(r1.publicKey().verifySignature({ message: MESSAGE, signature: asK1 })).toBe(false);
  });
});

describe("MultiEd25519 verification returns false on malformed signatures", () => {
  const keys = [Ed25519PrivateKey.generate(), Ed25519PrivateKey.generate()];
  const publicKey = new MultiEd25519PublicKey({ publicKeys: keys.map((k) => k.publicKey()), threshold: 1 });
  const sig0 = keys[0].signBytes(MESSAGE);

  async function expectRejected(signature: MultiEd25519Signature) {
    expect(() => publicKey.verifySignature({ message: MESSAGE, signature })).not.toThrow();
    expect(publicKey.verifySignature({ message: MESSAGE, signature })).toBe(false);
    await expect(publicKey.verifySignatureAsync({ aptosConfig, message: MESSAGE, signature })).resolves.toBe(false);
  }

  it("accepts a valid signature", () => {
    const signature = new MultiEd25519Signature({ signatures: [sig0], bitmap: [0] });
    expect(publicKey.verifySignature({ message: MESSAGE, signature })).toBe(true);
  });

  it("rejects a bitmap bit beyond the last public key", async () => {
    await expectRejected(new MultiEd25519Signature({ signatures: [sig0], bitmap: new Uint8Array([0, 0, 0, 1]) }));
    await expectRejected(new MultiEd25519Signature({ signatures: [sig0], bitmap: [2] }));
  });

  it("rejects a bitmap whose popcount differs from the number of signatures", async () => {
    await expectRejected(new MultiEd25519Signature({ signatures: [sig0], bitmap: [0, 1] }));
    await expectRejected(new MultiEd25519Signature({ signatures: [sig0, sig0], bitmap: [0] }));
  });

  it("rejects fewer signatures than the threshold, and an empty bitmap", async () => {
    const twoOfTwo = new MultiEd25519PublicKey({ publicKeys: keys.map((k) => k.publicKey()), threshold: 2 });
    const signature = new MultiEd25519Signature({ signatures: [sig0], bitmap: [0] });
    expect(twoOfTwo.verifySignature({ message: MESSAGE, signature })).toBe(false);
    await expectRejected(new MultiEd25519Signature({ signatures: [], bitmap: [] }));
  });

  it("rejects a signature for the wrong message", async () => {
    await expectRejected(
      new MultiEd25519Signature({ signatures: [new Ed25519Signature(new Uint8Array(64))], bitmap: [0] }),
    );
  });
});

describe("multi-key public key size bounds match aptos-core", () => {
  it("MultiEd25519 accepts 1-of-1 (aptos-core `MultiEd25519PublicKey::new` allows 1..=32 keys)", () => {
    const key = Ed25519PrivateKey.generate();
    const publicKey = new MultiEd25519PublicKey({ publicKeys: [key.publicKey()], threshold: 1 });
    const signature = new MultiEd25519Signature({ signatures: [key.signBytes(MESSAGE)], bitmap: [0] });
    expect(publicKey.verifySignature({ message: MESSAGE, signature })).toBe(true);

    const serializer = new Serializer();
    publicKey.serialize(serializer);
    const restored = MultiEd25519PublicKey.deserialize(new Deserializer(serializer.toUint8Array()));
    expect(restored.toUint8Array()).toEqual(publicKey.toUint8Array());
  });

  it("MultiEd25519 still rejects 0 and 33 keys", () => {
    expect(() => new MultiEd25519PublicKey({ publicKeys: [], threshold: 1 })).toThrow(/between 1 and 32/);
    const tooMany = Array.from({ length: 33 }, () => Ed25519PrivateKey.generate().publicKey());
    expect(() => new MultiEd25519PublicKey({ publicKeys: tooMany, threshold: 1 })).toThrow(/between 1 and 32/);
  });

  it("MultiKey accepts 32 keys and rejects 33 (key #32 could never sign)", () => {
    const keys = Array.from({ length: 33 }, () => Ed25519PrivateKey.generate().publicKey());
    expect(new MultiKey({ publicKeys: keys.slice(0, 32), signaturesRequired: 1 }).publicKeys).toHaveLength(32);
    expect(() => new MultiKey({ publicKeys: keys, signaturesRequired: 1 })).toThrow(/at most 32 public keys/);

    // Deserialization goes through the same check.
    const serializer = new Serializer();
    serializer.serializeVector(keys.map((k) => new AnyPublicKey(k)));
    serializer.serializeU8(1);
    expect(() => MultiKey.deserialize(new Deserializer(serializer.toUint8Array()))).toThrow(/at most 32 public keys/);
  });
});
