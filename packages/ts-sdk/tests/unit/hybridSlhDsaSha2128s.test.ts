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
 * Known answers computed without this SDK by fixtures/generate_hybrid_slh_dsa_sha2_128s_vectors.py:
 * Python's standard library for BIP-39, SLIP-0010, HKDF-SHA512, BCS and SHA3-256, and OpenSSL for
 * the Ed25519 public keys and seeded SLH-DSA-SHA2-128s key generation. Vectors 1 and 2 are Petra's,
 * which the Aptos CLI also checks.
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

describe("HYBRID_DERIVATION_SCHEME", () => {
  it("is the ID that wallets and the Aptos CLI record", () => {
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

  it("leaves the caller's key intact, even one that hands out its own buffer as SDKs before 8.1.0 did", () => {
    /** An `Ed25519PrivateKey` whose `toUint8Array()` returns its own buffer, as in ts-sdk 8.0.2. */
    class BufferSharingEd25519PrivateKey extends Ed25519PrivateKey {
      private readonly bytes = super.toUint8Array();

      override toUint8Array(): Uint8Array {
        return this.bytes;
      }
    }
    const [vector] = fixture.vectors;
    const ed25519PrivateKey = new BufferSharingEd25519PrivateKey(vector.ed25519_private_key_hex, false);

    const slhDsaPrivateKey = deriveHybridSlhDsaPrivateKey(ed25519PrivateKey);

    expect(hex(ed25519PrivateKey.toUint8Array())).toBe(vector.ed25519_private_key_hex);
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

/** Vector 1's keys in the other order, SLH-DSA-SHA2-128s first: not a hybrid MultiKey. */
const otherOrder = (() => {
  const { ed25519PublicKey, slhDsaPublicKey } = publicKeysOf(fixture.vectors[0]);
  return new MultiKey({ publicKeys: [slhDsaPublicKey, ed25519PublicKey], signaturesRequired: 2 });
})();

describe("createHybridMultiKey", () => {
  it.each(fixture.vectors)("encodes the 2-of-2 MultiKey and its auth key: $description", (vector) => {
    const multiKey = createHybridMultiKey(publicKeysOf(vector));

    expect(hex(multiKey.bcsToBytes())).toBe(vector.bcs_multi_key_hex);
    expect(hex(multiKey.authKey().toUint8Array())).toBe(vector.auth_key_hex);
    expect(multiKey.authKey().derivedAddress().toStringLong()).toBe(vector.address);
  });

  it("refuses the keys the other way round, which JavaScript callers can pass", () => {
    const { ed25519PublicKey, slhDsaPublicKey } = publicKeysOf(fixture.vectors[0]);
    const swapped = { ed25519PublicKey: slhDsaPublicKey, slhDsaPublicKey: ed25519PublicKey };

    expect(() => createHybridMultiKey(swapped as unknown as HybridPublicKeys)).toThrow(
      "takes an Ed25519PublicKey, then an SlhDsaSha2128sPublicKey",
    );
  });
});

describe("isHybridMultiKey", () => {
  const [vector1, vector2] = fixture.vectors;
  const { ed25519PublicKey, slhDsaPublicKey } = publicKeysOf(vector1);

  it("accepts the canonical 2-of-2 MultiKey", () => {
    expect(isHybridMultiKey(createHybridMultiKey({ ed25519PublicKey, slhDsaPublicKey }))).toBe(true);
  });

  it("rejects the keys in the other order, which has another address", () => {
    // Petra's appendix B value: the order changes the auth key.
    expect(hex(otherOrder.authKey().toUint8Array())).toBe(
      "846e3cbfbbff5282c80da9bca15bace91237eb3362da6d69f29fec2be179007e",
    );
    expect(isHybridMultiKey(otherOrder)).toBe(false);
  });

  const otherEd25519PublicKey = publicKeysOf(vector2).ed25519PublicKey;
  const secp256k1PublicKey = new Secp256k1PrivateKey(new Uint8Array(32).fill(1), false).publicKey();
  it.each([
    { name: "needs one signature", publicKeys: [ed25519PublicKey, slhDsaPublicKey], signaturesRequired: 1 },
    {
      name: "has a third key",
      publicKeys: [ed25519PublicKey, slhDsaPublicKey, otherEd25519PublicKey],
      signaturesRequired: 2,
    },
    { name: "has two Ed25519 keys", publicKeys: [ed25519PublicKey, otherEd25519PublicKey], signaturesRequired: 2 },
    {
      // AnyPublicKey takes its variant from the caller, so the variant alone proves nothing.
      name: "labels a Secp256k1 key SLH-DSA-SHA2-128s",
      publicKeys: [ed25519PublicKey, new AnyPublicKey(secp256k1PublicKey, AnyPublicKeyVariant.SlhDsaSha2_128s)],
      signaturesRequired: 2,
    },
  ])("rejects a MultiKey that $name", ({ publicKeys, signaturesRequired }) => {
    expect(isHybridMultiKey(new MultiKey({ publicKeys, signaturesRequired }))).toBe(false);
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
    "lists the created and both rotated addresses, and the auth key the hybrid holds there: $description",
    (vector) => {
      const { authenticationKey, candidates } = getHybridAccountCandidates(createHybridMultiKey(publicKeysOf(vector)));

      expect(hex(authenticationKey.toUint8Array())).toBe(vector.auth_key_hex);
      expect(candidates.map(({ address, ...origin }) => ({ ...origin, address: address.toStringLong() }))).toEqual([
        { origin: "created", address: vector.address },
        { origin: "rotated", previousScheme: SigningScheme.Ed25519, address: vector.legacy_ed25519_address },
        { origin: "rotated", previousScheme: SigningScheme.SingleKey, address: vector.single_key_ed25519_address },
      ]);
    },
  );

  it("refuses a MultiKey that is not a hybrid's", () => {
    expect(() => getHybridAccountCandidates(otherOrder)).toThrow("not a hybrid");
  });
});
