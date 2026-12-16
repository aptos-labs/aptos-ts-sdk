// Copyright © Aptos Foundation
// SPDX-License-Identifier: Apache-2.0

// Covers the MultiKey verification + lookup branches not exercised by
// `multiKey.test.ts`: `getIndex` (hit + miss), `verifySignature`
// (success / count-mismatch throw / sub-signature failure), and
// `verifySignatureAsync` (success / non-MultiKeySignature handling with and
// without throwErrorWithReason).

import { describe, expect, it } from "vitest";
import { Account } from "../../src/account/Account.js";
import { MultiKeyAccount } from "../../src/account/MultiKeyAccount.js";
import { MultiKey, MultiKeySignature } from "../../src/core/crypto/multiKey.js";
import { AnySignature } from "../../src/core/crypto/singleKey.js";
import { Ed25519Signature } from "../../src/core/crypto/ed25519.js";
import { AptosConfig } from "../../src/api/aptosConfig.js";
import { Network } from "../../src/utils/apiEndpoints.js";

const config = new AptosConfig({ network: Network.LOCAL });
const MESSAGE = "deadbeef00";

function build() {
  const signer1 = Account.generate();
  const signer2 = Account.generate();
  const signer3 = Account.generate();
  const publicKeys = [signer1.publicKey, signer2.publicKey, signer3.publicKey];
  const multiKey = new MultiKey({ publicKeys, signaturesRequired: 2 });
  const account = MultiKeyAccount.fromPublicKeysAndSigners({
    publicKeys,
    signaturesRequired: 2,
    signers: [signer1, signer2],
  });
  return { signer1, signer2, signer3, multiKey, account };
}

describe("MultiKey.getIndex", () => {
  it("returns the index of a contained public key", () => {
    const { signer1, signer2, multiKey } = build();
    expect(multiKey.getIndex(signer1.publicKey)).toBe(0);
    expect(multiKey.getIndex(signer2.publicKey)).toBe(1);
  });

  it("throws when the public key is not in the set", () => {
    const { multiKey } = build();
    const stranger = Account.generate();
    expect(() => multiKey.getIndex(stranger.publicKey)).toThrow(/not found in multi key set/);
  });
});

describe("MultiKey.verifySignature", () => {
  it("returns true for a valid 2-of-3 signature", () => {
    const { account, multiKey } = build();
    const signature = account.sign(MESSAGE);
    expect(multiKey.verifySignature({ message: MESSAGE, signature })).toBe(true);
  });

  it("throws when there are fewer signatures than signaturesRequired", () => {
    const { account, multiKey } = build();
    const signature = account.sign(MESSAGE);
    const stricter = new MultiKey({ publicKeys: multiKey.publicKeys, signaturesRequired: 3 });
    expect(() => stricter.verifySignature({ message: MESSAGE, signature })).toThrow(
      "Expected at least 3 signatures, but got 2",
    );
  });

  // aptos-core (`MultiKeyAuthenticator::to_single_key_authenticators`) accepts
  // `signatures.len() >= signatures_required`.
  it("accepts more signatures than signaturesRequired", () => {
    const { account, multiKey } = build();
    const signature = account.sign(MESSAGE);
    const looser = new MultiKey({ publicKeys: multiKey.publicKeys, signaturesRequired: 1 });
    expect(looser.verifySignature({ message: MESSAGE, signature })).toBe(true);
  });

  it("returns false (does not throw) when a bitmap bit is past the public key list", () => {
    const { signer1, signer2 } = build();
    const multiKey = new MultiKey({ publicKeys: [signer1.publicKey, signer2.publicKey], signaturesRequired: 1 });
    const inner = new AnySignature(signer1.sign(MESSAGE));
    // Bit index 5 is set, but this MultiKey only has 2 public keys.
    const signature = new MultiKeySignature({ signatures: [inner], bitmap: new Uint8Array([0b00000100]) });
    expect(() => multiKey.verifySignature({ message: MESSAGE, signature })).not.toThrow();
    expect(multiKey.verifySignature({ message: MESSAGE, signature })).toBe(false);
  });

  it("returns false when the bitmap popcount does not match the number of signatures", () => {
    const { account, multiKey } = build();
    const valid = account.sign(MESSAGE);
    // Bypass the constructor check by mutating a valid signature's bitmap (3 bits set, 2 signatures).
    const signature = new MultiKeySignature({ signatures: valid.signatures, bitmap: valid.bitmap.slice() });
    signature.bitmap[0] = 0b11100000;
    expect(multiKey.verifySignature({ message: MESSAGE, signature })).toBe(false);
  });

  it("returns false for a non-MultiKeySignature", () => {
    const { multiKey } = build();
    const wrongSignature = new Ed25519Signature(new Uint8Array(64)) as unknown as MultiKeySignature;
    expect(multiKey.verifySignature({ message: MESSAGE, signature: wrongSignature })).toBe(false);
  });

  it("returns false when a sub-signature does not match the message", () => {
    const { account, multiKey } = build();
    const signature = account.sign(MESSAGE);
    expect(multiKey.verifySignature({ message: "0badc0de00", signature })).toBe(false);
  });

  it("returns false for zero-padded or short non-canonical bitmap lengths", () => {
    const { account, multiKey } = build();
    const valid = account.sign(MESSAGE);
    expect(valid.bitmap).toEqual(new Uint8Array([0xc0]));

    for (const paddedBitmap of [
      new Uint8Array([0xc0, 0x00]),
      new Uint8Array([0xc0, 0x00, 0x00]),
      new Uint8Array([0xc0, 0x00, 0x00, 0x00]),
    ]) {
      const padded = new MultiKeySignature({ signatures: valid.signatures, bitmap: paddedBitmap });
      expect(multiKey.verifySignature({ message: MESSAGE, signature: padded })).toBe(false);
    }

    // 9-key MultiKey requires a 2-byte bitmap; a 1-byte bitmap must be rejected.
    const signers9 = Array.from({ length: 9 }, () => Account.generate());
    const multiKey9 = new MultiKey({ publicKeys: signers9.map((s) => s.publicKey), signaturesRequired: 1 });
    const sig0 = new AnySignature(signers9[0].sign(MESSAGE));
    const canonical = new MultiKeySignature({ signatures: [sig0], bitmap: multiKey9.createBitmap({ bits: [0] }) });
    const shortBitmap = new MultiKeySignature({ signatures: [sig0], bitmap: new Uint8Array([0x80]) });
    expect(multiKey9.verifySignature({ message: MESSAGE, signature: canonical })).toBe(true);
    expect(multiKey9.verifySignature({ message: MESSAGE, signature: shortBitmap })).toBe(false);
  });
});

describe("MultiKey.verifySignatureAsync", () => {
  it("verifies a valid signature asynchronously", async () => {
    const { account, multiKey } = build();
    const signature = account.sign(MESSAGE);
    await expect(multiKey.verifySignatureAsync({ aptosConfig: config, message: MESSAGE, signature })).resolves.toBe(
      true,
    );
  });

  it("accepts more signatures than signaturesRequired", async () => {
    const { account, multiKey } = build();
    const signature = account.sign(MESSAGE);
    const looser = new MultiKey({ publicKeys: multiKey.publicKeys, signaturesRequired: 1 });
    await expect(looser.verifySignatureAsync({ aptosConfig: config, message: MESSAGE, signature })).resolves.toBe(true);
  });

  it("returns false for too few signatures", async () => {
    const { account, multiKey } = build();
    const signature = account.sign(MESSAGE);
    const stricter = new MultiKey({ publicKeys: multiKey.publicKeys, signaturesRequired: 3 });
    await expect(stricter.verifySignatureAsync({ aptosConfig: config, message: MESSAGE, signature })).resolves.toBe(
      false,
    );
  });

  it("returns false when a bitmap bit is past the public key list", async () => {
    const { signer1, signer2 } = build();
    const multiKey = new MultiKey({ publicKeys: [signer1.publicKey, signer2.publicKey], signaturesRequired: 1 });
    const inner = new AnySignature(signer1.sign(MESSAGE));
    const signature = new MultiKeySignature({ signatures: [inner], bitmap: new Uint8Array([0b00000100]) });
    await expect(multiKey.verifySignatureAsync({ aptosConfig: config, message: MESSAGE, signature })).resolves.toBe(
      false,
    );
  });

  it("returns false when the bitmap popcount does not match the number of signatures", async () => {
    const { account, multiKey } = build();
    const valid = account.sign(MESSAGE);
    const signature = new MultiKeySignature({ signatures: valid.signatures, bitmap: valid.bitmap.slice() });
    signature.bitmap[0] = 0b11100000;
    await expect(multiKey.verifySignatureAsync({ aptosConfig: config, message: MESSAGE, signature })).resolves.toBe(
      false,
    );
  });

  it("returns false for a non-MultiKeySignature (and rethrows with throwErrorWithReason)", async () => {
    const { multiKey } = build();
    const wrongSignature = new Ed25519Signature(new Uint8Array(64));

    await expect(
      multiKey.verifySignatureAsync({ aptosConfig: config, message: MESSAGE, signature: wrongSignature }),
    ).resolves.toBe(false);

    await expect(
      multiKey.verifySignatureAsync({
        aptosConfig: config,
        message: MESSAGE,
        signature: wrongSignature,
        options: { throwErrorWithReason: true },
      }),
    ).rejects.toThrow("Signature is not a MultiKeySignature");
  });

  it("returns false for zero-padded non-canonical bitmap lengths", async () => {
    const { account, multiKey } = build();
    const valid = account.sign(MESSAGE);
    for (const paddedBitmap of [
      new Uint8Array([0xc0, 0x00]),
      new Uint8Array([0xc0, 0x00, 0x00]),
      new Uint8Array([0xc0, 0x00, 0x00, 0x00]),
    ]) {
      const padded = new MultiKeySignature({ signatures: valid.signatures, bitmap: paddedBitmap });
      await expect(
        multiKey.verifySignatureAsync({ aptosConfig: config, message: MESSAGE, signature: padded }),
      ).resolves.toBe(false);
    }
  });
});
