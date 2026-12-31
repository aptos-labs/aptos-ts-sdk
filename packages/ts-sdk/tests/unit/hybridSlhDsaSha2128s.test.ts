// Copyright © Aptos Foundation
// SPDX-License-Identifier: Apache-2.0

import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  AnyPublicKey,
  AnyPublicKeyVariant,
  AnySignatureVariant,
  Ed25519PrivateKey,
  Ed25519PublicKey,
  Hex,
  MultiKey,
  Secp256k1PrivateKey,
  SigningScheme,
} from "../../src/index.js";
import {
  createHybridMultiKey,
  deriveHybridAccount,
  deriveHybridSlhDsaPrivateKey,
  getHybridAccountCandidates,
  HYBRID_DERIVATION_SCHEME,
  type HybridPublicKeys,
  isHybridMultiKey,
  SlhDsaSha2128sPublicKey,
} from "../../src/slh-dsa-sha2-128s.js";
import { longTestTimeout } from "./helper.js";

/**
 * Known answers computed without this SDK: Python's standard library for BIP-39, SLIP-0010,
 * HKDF-SHA512, BCS and SHA3-256, and OpenSSL 4.1 for the Ed25519 public keys and seeded
 * SLH-DSA-SHA2-128s key generation. Vectors 1 and 2 are Petra's, which the Aptos CLI also checks.
 */
interface HybridVector {
  description: string;
  mnemonic?: string;
  path?: string;
  ed25519_private_key_hex: string;
  ed25519_public_key_hex: string;
  slh_dsa_private_key_hex: string;
  slh_dsa_public_key_hex: string;
  bcs_multi_key_hex: string;
  auth_key_hex: string;
  address: string;
  legacy_ed25519_address: string;
  single_key_ed25519_address: string;
}

const fixture: { derivation_scheme: string; vectors: HybridVector[] } = JSON.parse(
  readFileSync(join(import.meta.dirname, "fixtures/hybrid_slh_dsa_sha2_128s_vectors.json"), "utf-8"),
);

const hex = (bytes: Uint8Array) => Hex.fromHexInput(bytes).toStringWithoutPrefix();

/** The vector's Ed25519 private key, from its phrase when it has one. */
function ed25519PrivateKeyOf(vector: HybridVector): Ed25519PrivateKey {
  if (vector.mnemonic === undefined || vector.path === undefined) {
    return new Ed25519PrivateKey(vector.ed25519_private_key_hex, false);
  }
  return Ed25519PrivateKey.fromDerivationPath(vector.path, vector.mnemonic);
}

describe("hybrid Ed25519 and SLH-DSA-SHA2-128s fixture", () => {
  it("has at least five vectors, from both phrases and raw Ed25519 keys", () => {
    expect(fixture.vectors.length).toBeGreaterThanOrEqual(5);
    expect(fixture.vectors.some((vector) => vector.mnemonic !== undefined)).toBe(true);
    expect(fixture.vectors.some((vector) => vector.mnemonic === undefined)).toBe(true);
  });

  it("names the derivation scheme as wallets and the Aptos CLI record it", () => {
    expect(HYBRID_DERIVATION_SCHEME).toBe(fixture.derivation_scheme);
  });
});

describe("deriveHybridSlhDsaPrivateKey", () => {
  it.each(fixture.vectors)("derives the 48-byte SLH-DSA private key: $description", (vector) => {
    const ed25519PrivateKey = ed25519PrivateKeyOf(vector);
    expect(hex(ed25519PrivateKey.toUint8Array())).toBe(vector.ed25519_private_key_hex);

    const slhDsaPrivateKey = deriveHybridSlhDsaPrivateKey(ed25519PrivateKey);

    expect(hex(slhDsaPrivateKey.toUint8Array())).toBe(vector.slh_dsa_private_key_hex);
  });
});

/** The public keys of `vector`, read from the fixture: no key generation. */
function publicKeysOf(vector: HybridVector): HybridPublicKeys {
  return {
    ed25519PublicKey: new Ed25519PublicKey(vector.ed25519_public_key_hex),
    slhDsaPublicKey: new SlhDsaSha2128sPublicKey(vector.slh_dsa_public_key_hex),
  };
}

describe("createHybridMultiKey", () => {
  it.each(fixture.vectors)("encodes the 2-of-2 MultiKey and its auth key: $description", (vector) => {
    const multiKey = createHybridMultiKey(publicKeysOf(vector));

    expect(hex(multiKey.bcsToBytes())).toBe(vector.bcs_multi_key_hex);
    expect(hex(multiKey.authKey().toUint8Array())).toBe(vector.auth_key_hex);
    expect(multiKey.authKey().derivedAddress().toStringLong()).toBe(vector.address);
  });
});

describe("isHybridMultiKey", () => {
  const [vector1, vector2] = fixture.vectors;
  const { ed25519PublicKey, slhDsaPublicKey } = publicKeysOf(vector1);

  it("accepts the canonical 2-of-2 MultiKey", () => {
    expect(isHybridMultiKey(createHybridMultiKey({ ed25519PublicKey, slhDsaPublicKey }))).toBe(true);
  });

  it("rejects the keys in the other order, which has another address", () => {
    const otherOrder = new MultiKey({ publicKeys: [slhDsaPublicKey, ed25519PublicKey], signaturesRequired: 2 });

    // Petra's appendix B value: the order changes the auth key.
    expect(hex(otherOrder.authKey().toUint8Array())).toBe(
      "846e3cbfbbff5282c80da9bca15bace91237eb3362da6d69f29fec2be179007e",
    );
    expect(isHybridMultiKey(otherOrder)).toBe(false);
  });

  it("rejects a MultiKey that needs one signature", () => {
    const oneOfTwo = new MultiKey({ publicKeys: [ed25519PublicKey, slhDsaPublicKey], signaturesRequired: 1 });
    expect(isHybridMultiKey(oneOfTwo)).toBe(false);
  });

  it("rejects a MultiKey with a third key", () => {
    const twoOfThree = new MultiKey({
      publicKeys: [ed25519PublicKey, slhDsaPublicKey, publicKeysOf(vector2).ed25519PublicKey],
      signaturesRequired: 2,
    });
    expect(isHybridMultiKey(twoOfThree)).toBe(false);
  });

  it("rejects a MultiKey of two Ed25519 keys", () => {
    const twoEd25519 = new MultiKey({
      publicKeys: [ed25519PublicKey, publicKeysOf(vector2).ed25519PublicKey],
      signaturesRequired: 2,
    });
    expect(isHybridMultiKey(twoEd25519)).toBe(false);
  });

  it("rejects a key labelled SLH-DSA-SHA2-128s that is not one", () => {
    // AnyPublicKey takes its variant from the caller, so the variant alone proves nothing.
    const secp256k1PublicKey = new Secp256k1PrivateKey(new Uint8Array(32).fill(1), false).publicKey();
    const mislabelled = new MultiKey({
      publicKeys: [ed25519PublicKey, new AnyPublicKey(secp256k1PublicKey, AnyPublicKeyVariant.SlhDsaSha2_128s)],
      signaturesRequired: 2,
    });
    expect(isHybridMultiKey(mislabelled)).toBe(false);
  });
});

describe("deriveHybridAccount", () => {
  it.each(fixture.vectors)("derives the account created at its MultiKey's address: $description", (vector) => {
    const account = deriveHybridAccount({ ed25519PrivateKey: ed25519PrivateKeyOf(vector) });

    expect(hex(account.publicKey.publicKeys[1].publicKey.toUint8Array())).toBe(vector.slh_dsa_public_key_hex);
    expect(hex(account.publicKey.bcsToBytes())).toBe(vector.bcs_multi_key_hex);
    expect(account.accountAddress.toStringLong()).toBe(vector.address);
  });

  it("keeps the address of an account rotated to the MultiKey", () => {
    const [vector] = fixture.vectors;

    const account = deriveHybridAccount({
      ed25519PrivateKey: ed25519PrivateKeyOf(vector),
      address: vector.legacy_ed25519_address,
    });

    expect(account.accountAddress.toStringLong()).toBe(vector.legacy_ed25519_address);
    expect(hex(account.publicKey.bcsToBytes())).toBe(vector.bcs_multi_key_hex);
  });

  it(
    "signs with both keys under the one-byte bitmap 0xc0",
    () => {
      const [vector] = fixture.vectors;
      const account = deriveHybridAccount({ ed25519PrivateKey: ed25519PrivateKeyOf(vector) });
      const message = new TextEncoder().encode("hybrid account");

      const signature = account.sign(message);

      expect(signature.signatures.map(({ variant }) => variant)).toEqual([
        AnySignatureVariant.Ed25519,
        AnySignatureVariant.SlhDsaSha2_128s,
      ]);
      // A 4-byte bitmap (04 c0 00 00 00) is also valid on chain, but costs 3 bytes per transaction.
      expect(hex(signature.bcsToBytes()).endsWith("01c0")).toBe(true);
      expect(account.publicKey.verifySignature({ message, signature })).toBe(true);
    },
    longTestTimeout,
  );
});

describe("getHybridAccountCandidates", () => {
  it.each(fixture.vectors)(
    "lists A_H, A_L and A_S with the auth key each holds as a hybrid: $description",
    (vector) => {
      const candidates = getHybridAccountCandidates(createHybridMultiKey(publicKeysOf(vector)));

      expect(
        candidates.map(({ address, authenticationKey, ...origin }) => ({
          ...origin,
          address: address.toStringLong(),
          authenticationKey: hex(authenticationKey.toUint8Array()),
        })),
      ).toEqual([
        { origin: "created", address: vector.address, authenticationKey: vector.auth_key_hex },
        {
          origin: "rotated",
          previousScheme: SigningScheme.Ed25519,
          address: vector.legacy_ed25519_address,
          authenticationKey: vector.auth_key_hex,
        },
        {
          origin: "rotated",
          previousScheme: SigningScheme.SingleKey,
          address: vector.single_key_ed25519_address,
          authenticationKey: vector.auth_key_hex,
        },
      ]);
    },
  );

  it("refuses a MultiKey that is not a hybrid's", () => {
    const { ed25519PublicKey, slhDsaPublicKey } = publicKeysOf(fixture.vectors[0]);
    const otherOrder = new MultiKey({ publicKeys: [slhDsaPublicKey, ed25519PublicKey], signaturesRequired: 2 });

    expect(() => getHybridAccountCandidates(otherOrder)).toThrow("not a hybrid");
  });
});
