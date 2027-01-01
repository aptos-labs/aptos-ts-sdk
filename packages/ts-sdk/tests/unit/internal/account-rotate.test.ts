// Copyright © Aptos Foundation
// SPDX-License-Identifier: Apache-2.0

import { beforeEach, describe, expect, it, vi, type MockedFunction } from "vitest";
import { createMockClient } from "../../helpers/mockClient.js";
import { Account } from "../../../src/account/Account.js";
import { Ed25519PrivateKey } from "../../../src/core/crypto/ed25519.js";
import { MultiEd25519PublicKey } from "../../../src/core/crypto/multiEd25519.js";
import { MultiEd25519Account } from "../../../src/account/MultiEd25519Account.js";
import { SimpleTransaction } from "../../../src/transactions/instances/simpleTransaction.js";
import { rotateAuthKey, rotateAuthKeyUnverified } from "../../../src/internal/account.js";

vi.mock("../../../src/internal/transactionSubmission.js", () => ({
  generateTransaction: vi.fn(),
}));

import { generateTransaction } from "../../../src/internal/transactionSubmission.js";

const mockedGenerateTransaction = generateTransaction as MockedFunction<typeof generateTransaction>;

describe("internal/account rotateAuthKey*", () => {
  beforeEach(() => {
    mockedGenerateTransaction.mockReset();
    mockedGenerateTransaction.mockResolvedValue(new SimpleTransaction({} as never) as never);
  });

  it("rotateAuthKey with toNewPrivateKey builds a rotate_authentication_key transaction", async () => {
    const mock = createMockClient();
    const fromAccount = Account.generate();
    const toKey = new Ed25519PrivateKey(new Uint8Array(32).fill(9));
    mock.enqueue({
      data: {
        sequence_number: "3",
        authentication_key: fromAccount.accountAddress.toString(),
      },
    });

    const txn = await rotateAuthKey({
      aptosConfig: mock.config,
      fromAccount,
      toNewPrivateKey: toKey,
      withFeePayer: true,
    });

    expect(txn).toBeInstanceOf(SimpleTransaction);
    expect(mockedGenerateTransaction).toHaveBeenCalledWith(
      expect.objectContaining({
        aptosConfig: mock.config,
        sender: fromAccount.accountAddress,
        withFeePayer: true,
        data: expect.objectContaining({
          function: "0x1::account::rotate_authentication_key",
        }),
      }),
    );
  });

  it("rotateAuthKey with toAccount (MultiEd25519Account) builds rotate_authentication_key", async () => {
    const mock = createMockClient();
    const fromAccount = Account.generate();
    const k1 = new Ed25519PrivateKey(new Uint8Array(32).fill(1));
    const k2 = new Ed25519PrivateKey(new Uint8Array(32).fill(2));
    const multiPub = new MultiEd25519PublicKey({
      publicKeys: [k1.publicKey(), k2.publicKey()],
      threshold: 2,
    });
    const toAccount = new MultiEd25519Account({ publicKey: multiPub, signers: [k1, k2] });
    mock.enqueue({
      data: {
        sequence_number: "2",
        authentication_key: fromAccount.accountAddress.toString(),
      },
    });

    await rotateAuthKey({
      aptosConfig: mock.config,
      fromAccount,
      toAccount,
      withFeePayer: true,
    });

    expect(mockedGenerateTransaction).toHaveBeenCalledWith(
      expect.objectContaining({
        withFeePayer: true,
        data: expect.objectContaining({ function: "0x1::account::rotate_authentication_key" }),
      }),
    );
  });

  it("rotateAuthKey with toAccount (Ed25519Account) reuses the account private key path", async () => {
    const mock = createMockClient();
    const fromAccount = Account.generate();
    const toAccount = Account.generate();
    mock.enqueue({
      data: {
        sequence_number: "1",
        authentication_key: fromAccount.accountAddress.toString(),
      },
    });

    await rotateAuthKey({
      aptosConfig: mock.config,
      fromAccount,
      toAccount,
      withFeePayer: true,
    });

    expect(mockedGenerateTransaction).toHaveBeenCalledWith(
      expect.objectContaining({
        withFeePayer: true,
        data: expect.objectContaining({ function: "0x1::account::rotate_authentication_key" }),
      }),
    );
  });

  it("rotateAuthKey signs the proof over an explicit accountSequenceNumber", async () => {
    const proofFor = async (sequenceOnChain: string, accountSequenceNumber?: number) => {
      const mock = createMockClient();
      mockedGenerateTransaction.mockClear();
      mock.enqueue({
        data: { sequence_number: sequenceOnChain, authentication_key: fromAccount.accountAddress.toString() },
      });
      await rotateAuthKey({
        aptosConfig: mock.config,
        fromAccount,
        toNewPrivateKey: new Ed25519PrivateKey(new Uint8Array(32).fill(9)),
        options: { accountSequenceNumber },
      });
      const data = mockedGenerateTransaction.mock.calls[0][0].data as { functionArguments: unknown[] };
      return JSON.stringify(data.functionArguments);
    };
    const fromAccount = Account.fromPrivateKey({ privateKey: new Ed25519PrivateKey(new Uint8Array(32).fill(8)) });

    // The transaction executes with sequence number 5 in both cases, so the proof must be the same.
    expect(await proofFor("3", 5)).toBe(await proofFor("5"));
    expect(await proofFor("3", 0)).toBe(await proofFor("0"));
    expect(await proofFor("3", 5)).not.toBe(await proofFor("3"));
  });

  it("rotateAuthKey throws on invalid arguments", async () => {
    const mock = createMockClient();
    await expect(
      rotateAuthKey({
        aptosConfig: mock.config,
        fromAccount: Account.generate(),
      } as never),
    ).rejects.toThrow(/Invalid arguments/);
  });

  it("rotateAuthKeyUnverified targets rotate_authentication_key_from_public_key", async () => {
    const fromAccount = Account.generate();
    const toNewPublicKey = Account.generate().publicKey;
    const mock = createMockClient();

    await rotateAuthKeyUnverified({
      aptosConfig: mock.config,
      fromAccount,
      toNewPublicKey,
      withFeePayer: true,
    });

    expect(mockedGenerateTransaction).toHaveBeenCalledWith(
      expect.objectContaining({
        withFeePayer: true,
        data: expect.objectContaining({
          function: "0x1::account::rotate_authentication_key_from_public_key",
        }),
      }),
    );
  });
});
