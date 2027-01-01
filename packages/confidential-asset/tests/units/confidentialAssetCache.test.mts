// Copyright © Aptos Foundation
// SPDX-License-Identifier: Apache-2.0

/**
 * ConfidentialAsset operations against a fake node: views, transaction building and submission are stubbed, while
 * encryption, decryption and proofs are real.
 */

import { Account, AccountAddress, AptosConfig, Network } from "@aptos-labs/ts-sdk";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  ConfidentialAsset,
  ConfidentialNormalization,
  EncryptedAmount,
  TwistedEd25519PrivateKey,
  TwistedElGamal,
  TwistedElGamalCiphertext,
} from "../../src/index.js";
import { getEncryptionKey } from "../../src/internal/viewFunctions.js";

const TOKEN = "0xa";
const OTHER = AccountAddress.from("0xb0b", { maxMissingChars: 63 });

const encrypt = (amount: bigint, key: TwistedEd25519PrivateKey, chunksCount: number) =>
  EncryptedAmount.fromAmountAndPublicKey({ amount, publicKey: key.publicKey(), opts: { chunksCount } }).getCipherText();

const toHex = (bytes: Uint8Array) => `0x${Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("")}`;

const toView = (cipherText: TwistedElGamalCiphertext[]) => [
  {
    P: cipherText.map((c) => ({ data: toHex(c.C.toBytes()) })),
    R: cipherText.map((c) => ({ data: toHex(c.D.toBytes()) })),
  },
];

function setup() {
  const signer = Account.generate();
  const key = TwistedEd25519PrivateKey.generate();
  const config = new AptosConfig({ network: Network.CUSTOM, fullnode: "http://localhost:1/v1" });
  const confidentialAsset = new ConfidentialAsset({ config });
  const { client } = confidentialAsset.transaction;
  const chain = {
    available: encrypt(70_000n, key, 8),
    pending: [0, 1, 2, 3].map(() => TwistedElGamal.encryptWithNoRandomness(0n)),
  };
  const views: Record<string, () => unknown[]> = {
    get_available_balance: () => toView(chain.available),
    get_pending_balance: () => toView(chain.pending),
    is_normalized: () => [true],
    incoming_transfers_paused: () => [true],
    get_effective_auditor_config: () => [{ config: { ek: { vec: [] }, epoch: "0" } }],
  };
  vi.spyOn(confidentialAsset.transaction, "getChainId").mockResolvedValue(4);
  vi.spyOn(client, "view").mockImplementation((async ({ payload }: { payload: { function: string } }) => {
    const name = payload.function.split("::")[2];
    if (!views[name]) throw new Error(`unexpected view ${name}`);
    return views[name]();
  }) as never);
  const build = vi.spyOn(client.transaction.build, "simple").mockResolvedValue({} as never);
  const submit = vi.fn().mockResolvedValue({ hash: "0x1" });
  (confidentialAsset as unknown as { submitTxn: typeof submit }).submitTxn = submit;
  return { signer, key, config, confidentialAsset, client, chain, views, build, submit };
}

afterEach(() => vi.restoreAllMocks());

describe("ConfidentialAsset.deposit recipient", () => {
  it("throws instead of silently depositing to the signer when the recipient is someone else", async () => {
    const { confidentialAsset, signer, build, submit } = setup();
    await expect(
      confidentialAsset.deposit({ signer, tokenAddress: TOKEN, amount: 100, recipient: OTHER }),
    ).rejects.toThrow("Cannot deposit to another account");
    expect(build).not.toHaveBeenCalled();
    expect(submit).not.toHaveBeenCalled();
  });

  it("still accepts the signer's own address in any form, or no recipient", async () => {
    const { confidentialAsset, signer, build } = setup();
    await confidentialAsset.deposit({ signer, tokenAddress: TOKEN, amount: 100 });
    await confidentialAsset.deposit({
      signer,
      tokenAddress: TOKEN,
      amount: 100,
      recipient: signer.accountAddress.toStringLong(),
    });
    expect(build).toHaveBeenCalledTimes(2);
    expect(build.mock.calls[1][0].data).toMatchObject({ functionArguments: [TOKEN, "100"] });
  });
});

describe("ConfidentialAsset caches", () => {
  it("caches the new public key after a rotation and drops balances encrypted under the old key", async () => {
    const { confidentialAsset, signer, key, client, chain } = setup();
    const newKey = TwistedEd25519PrivateKey.generate();
    await confidentialAsset.rotateEncryptionKey({
      signer,
      senderDecryptionKey: key,
      newSenderDecryptionKey: newKey,
      tokenAddress: TOKEN,
    });

    const cached = await getEncryptionKey({
      client,
      accountAddress: signer.accountAddress,
      tokenAddress: TOKEN,
      useCachedValue: true,
    });
    expect(cached).not.toBeInstanceOf(TwistedEd25519PrivateKey);
    expect(cached.toString()).toBe(newKey.publicKey().toString());

    chain.available = encrypt(70_000n, newKey, 8);
    const balance = await confidentialAsset.getBalance({
      accountAddress: signer.accountAddress,
      tokenAddress: TOKEN,
      decryptionKey: newKey,
      useCachedValue: true,
    });
    expect(balance.availableBalanceCipherText()[0].D.equals(chain.available[0].D)).toBe(true);
  });

  it("normalizeBalance proves against the on-chain ciphertext and leaves no stale balance behind", async () => {
    const { confidentialAsset, signer, key, chain } = setup();
    const read = () =>
      confidentialAsset.getBalance({
        accountAddress: signer.accountAddress,
        tokenAddress: TOKEN,
        decryptionKey: key,
        useCachedValue: true,
      });
    await read();
    chain.available = encrypt(90_000n, key, 8);

    const create = vi.spyOn(ConfidentialNormalization, "create");
    await confidentialAsset.normalizeBalance({ signer, senderDecryptionKey: key, tokenAddress: TOKEN });
    const used = create.mock.calls[0][0].unnormalizedAvailableBalance;
    expect(used.getAmount()).toBe(90_000n);
    expect(used.getCipherText()[0].D.equals(chain.available[0].D)).toBe(true);

    chain.available = encrypt(95_000n, key, 8);
    expect((await read()).availableBalance()).toBe(95_000n);
  });
});

describe("decryption work", () => {
  it("withdraw decrypts each available chunk once and the pending balance not at all", async () => {
    const { confidentialAsset, signer, key } = setup();
    const decrypt = vi.spyOn(TwistedElGamal, "decryptWithPK");
    await confidentialAsset.withdraw({ signer, senderDecryptionKey: key, tokenAddress: TOKEN, amount: 1 });
    expect(decrypt).toHaveBeenCalledTimes(8);
  });

  it("transfer decrypts each available chunk once and the pending balance not at all", async () => {
    const { confidentialAsset, signer, key, views } = setup();
    views.get_encryption_key = () => [{ data: TwistedEd25519PrivateKey.generate().publicKey().toString() }];
    views.incoming_transfers_paused = () => [false];
    views.get_max_memo_bytes = () => ["256"];
    const decrypt = vi.spyOn(TwistedElGamal, "decryptWithPK");
    await confidentialAsset.transfer({
      signer,
      senderDecryptionKey: key,
      tokenAddress: TOKEN,
      amount: 1,
      recipient: OTHER,
    });
    expect(decrypt).toHaveBeenCalledTimes(8);
  });
});

describe("EncryptedAmount randomness", () => {
  it("reports the randomness it actually encrypted with when none is given", () => {
    const publicKey = TwistedEd25519PrivateKey.generate().publicKey();
    const encrypted = EncryptedAmount.fromAmountAndPublicKey({ amount: 5n, publicKey });
    const again = new EncryptedAmount({
      chunkedAmount: encrypted.chunkedAmount,
      publicKey,
      randomness: encrypted.getRandomness(),
    });
    expect(encrypted.getCipherText().every((c, i) => c.C.equals(again.getCipherText()[i].C))).toBe(true);
  });
});
