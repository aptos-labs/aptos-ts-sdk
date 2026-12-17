// Copyright © Aptos Foundation
// SPDX-License-Identifier: Apache-2.0

import {
  Account,
  U64,
  Deserializer,
  SigningSchemeInput,
  MultiKey,
  MultiKeyAccount,
  RawTransaction,
  TransactionPayloadEntryFunction,
  Bool,
  MoveString,
  MultiEd25519PublicKey,
  Ed25519PrivateKey,
  Secp256r1PrivateKey,
  WebAuthnSignature,
  AnySignature,
  AnyPublicKey,
  AccountAuthenticatorSingleKey,
  generateSigningMessageForTransaction,
  Hex,
  base64UrlEncode,
} from "../../../src/index.js";
import "../../../src/slh-dsa-sha2-128s.js";
import { p256 } from "@noble/curves/nist.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { sha3_256 } from "@noble/hashes/sha3.js";
import { MAX_U64_BIG_INT } from "../../../src/bcs/consts.js";
import { FUND_AMOUNT, longTestTimeout } from "../../unit/helper.js";
import { getAptosClient } from "../helper.js";
import {
  fundAccounts,
  getTransferPackageBytecode,
  multiSignerScriptBytecode,
  publishTransferPackage,
  singleSignerScriptBytecode,
  TRANSFER_PACKAGE_METADATA,
} from "./helper.js";
import { AccountAuthenticatorNoAccountAuthenticator } from "../../../src/transactions/index.js";
import { MultiEd25519Account } from "../../../src/account/MultiEd25519Account.js";
import { fail } from "node:assert";

const { aptos } = getAptosClient();

describe("transaction submission", () => {
  const contractPublisherAccount = Account.generate();
  const singleSignerED25519SenderAccount = Account.generate({ scheme: SigningSchemeInput.Ed25519, legacy: false });
  const legacyED25519SenderAccount = Account.generate();
  const receiverAccounts = [Account.generate(), Account.generate()];
  const singleSignerSecp256k1Account = Account.generate({ scheme: SigningSchemeInput.Secp256k1Ecdsa });
  const singleSignerSlhDsaSha2128sAccount = Account.generate({ scheme: SigningSchemeInput.SlhDsaSha2128s });
  const secondarySignerAccount = Account.generate();
  const feePayerAccount = Account.generate();
  beforeAll(async () => {
    await fundAccounts(aptos, [
      contractPublisherAccount,
      singleSignerED25519SenderAccount,
      singleSignerSecp256k1Account,
      singleSignerSlhDsaSha2128sAccount,
      legacyED25519SenderAccount,
      ...receiverAccounts,
      secondarySignerAccount,
      feePayerAccount,
    ]);
    // Aptos CLI 9.7.0 adds a 1M-gas surcharge (~1 APT) per SLH-DSA transaction,
    // so fund both the SLH-DSA sender and the shared fee payer directly.
    await aptos.fundAccount({ accountAddress: singleSignerSlhDsaSha2128sAccount.accountAddress, amount: FUND_AMOUNT });
    await aptos.fundAccount({ accountAddress: feePayerAccount.accountAddress, amount: FUND_AMOUNT });
    await publishTransferPackage(aptos, contractPublisherAccount);
  }, longTestTimeout);
  describe("Single Sender ED25519", () => {
    describe("single signer", () => {
      test("with script payload", async () => {
        const transaction = await aptos.transaction.build.simple({
          sender: singleSignerED25519SenderAccount.accountAddress,
          data: {
            bytecode: singleSignerScriptBytecode,
            functionArguments: [new U64(1), receiverAccounts[0].accountAddress],
          },
        });
        const response = await aptos.signAndSubmitTransaction({
          signer: singleSignerED25519SenderAccount,
          transaction,
        });

        await aptos.waitForTransaction({
          transactionHash: response.hash,
        });

        expect(response.signature?.type).toBe("single_sender");
      });
      test("with entry function payload", async () => {
        const transaction = await aptos.transaction.build.simple({
          sender: singleSignerED25519SenderAccount.accountAddress,
          data: {
            function: `${contractPublisherAccount.accountAddress}::transfer::transfer`,
            functionArguments: [1, receiverAccounts[0].accountAddress],
          },
        });
        const response = await aptos.signAndSubmitTransaction({
          signer: singleSignerED25519SenderAccount,
          transaction,
        });
        await aptos.waitForTransaction({
          transactionHash: response.hash,
        });
        expect(response.signature?.type).toBe("single_sender");
      });
    });
    describe("multi agent", () => {
      test("with script payload", async () => {
        const transaction = await aptos.transaction.build.multiAgent({
          sender: singleSignerED25519SenderAccount.accountAddress,
          secondarySignerAddresses: [secondarySignerAccount.accountAddress],
          data: {
            bytecode: multiSignerScriptBytecode,
            functionArguments: [
              new U64(BigInt(100)),
              new U64(BigInt(200)),
              receiverAccounts[0].accountAddress,
              receiverAccounts[1].accountAddress,
              new U64(BigInt(50)),
            ],
          },
        });

        const senderAuthenticator = aptos.transaction.sign({ signer: singleSignerED25519SenderAccount, transaction });
        const secondarySignerAuthenticator = aptos.transaction.sign({ signer: secondarySignerAccount, transaction });

        const response = await aptos.transaction.submit.multiAgent({
          transaction,
          senderAuthenticator,
          additionalSignersAuthenticators: [secondarySignerAuthenticator],
        });

        await aptos.waitForTransaction({
          transactionHash: response.hash,
        });
        expect(response.signature?.type).toBe("multi_agent_signature");
      });

      test(
        "with entry function payload",
        async () => {
          const transaction = await aptos.transaction.build.multiAgent({
            sender: singleSignerED25519SenderAccount.accountAddress,
            secondarySignerAddresses: [secondarySignerAccount.accountAddress],
            data: {
              function: `${contractPublisherAccount.accountAddress}::transfer::two_by_two`,
              functionArguments: [100, 200, receiverAccounts[0].accountAddress, receiverAccounts[1].accountAddress, 50],
            },
          });

          const senderAuthenticator = aptos.transaction.sign({ signer: singleSignerED25519SenderAccount, transaction });
          const secondarySignerAuthenticator = aptos.transaction.sign({ signer: secondarySignerAccount, transaction });

          const response = await aptos.transaction.submit.multiAgent({
            transaction,
            senderAuthenticator,
            additionalSignersAuthenticators: [secondarySignerAuthenticator],
          });

          await aptos.waitForTransaction({
            transactionHash: response.hash,
          });
          expect(response.signature?.type).toBe("multi_agent_signature");
        },
        longTestTimeout,
      );
    });
    describe("fee payer", () => {
      test("with script payload", async () => {
        const transaction = await aptos.transaction.build.simple({
          sender: singleSignerED25519SenderAccount.accountAddress,
          data: {
            bytecode: singleSignerScriptBytecode,
            functionArguments: [new U64(1), receiverAccounts[0].accountAddress],
          },
          withFeePayer: true,
        });

        const senderAuthenticator = aptos.transaction.sign({ signer: singleSignerED25519SenderAccount, transaction });
        const feePayerSignerAuthenticator = aptos.transaction.signAsFeePayer({
          signer: feePayerAccount,
          transaction,
        });

        const response = await aptos.transaction.submit.simple({
          transaction,
          senderAuthenticator,
          feePayerAuthenticator: feePayerSignerAuthenticator,
        });

        await aptos.waitForTransaction({
          transactionHash: response.hash,
        });
        expect(response.signature?.type).toBe("fee_payer_signature");
      });
      test("with entry function payload", async () => {
        const transaction = await aptos.transaction.build.simple({
          sender: singleSignerED25519SenderAccount.accountAddress,
          data: {
            function: `${contractPublisherAccount.accountAddress}::transfer::transfer`,
            functionArguments: [1, receiverAccounts[0].accountAddress],
          },
          withFeePayer: true,
        });
        const senderAuthenticator = aptos.transaction.sign({ signer: singleSignerED25519SenderAccount, transaction });
        const feePayerSignerAuthenticator = aptos.transaction.signAsFeePayer({
          signer: feePayerAccount,
          transaction,
        });

        const response = await aptos.transaction.submit.simple({
          transaction,
          senderAuthenticator,
          feePayerAuthenticator: feePayerSignerAuthenticator,
        });

        await aptos.waitForTransaction({
          transactionHash: response.hash,
        });
        expect(response.signature?.type).toBe("fee_payer_signature");
      });
      test("with multi agent transaction", async () => {
        const transaction = await aptos.transaction.build.multiAgent({
          sender: singleSignerED25519SenderAccount.accountAddress,
          secondarySignerAddresses: [secondarySignerAccount.accountAddress],
          data: {
            function: `${contractPublisherAccount.accountAddress}::transfer::two_by_two`,
            functionArguments: [100, 200, receiverAccounts[0].accountAddress, receiverAccounts[1].accountAddress, 50],
          },
          withFeePayer: true,
        });

        const senderAuthenticator = aptos.transaction.sign({ signer: singleSignerED25519SenderAccount, transaction });
        const secondarySignerAuthenticator = aptos.transaction.sign({ signer: secondarySignerAccount, transaction });
        const feePayerSignerAuthenticator = aptos.transaction.signAsFeePayer({
          signer: feePayerAccount,
          transaction,
        });

        const response = await aptos.transaction.submit.multiAgent({
          transaction,
          senderAuthenticator,
          additionalSignersAuthenticators: [secondarySignerAuthenticator],
          feePayerAuthenticator: feePayerSignerAuthenticator,
        });

        await aptos.waitForTransaction({
          transactionHash: response.hash,
        });
        expect(response.signature?.type).toBe("fee_payer_signature");
      });
    });
  });
  describe("Single Sender Secp256k1", () => {
    describe("single signer", () => {
      test("with script payload", async () => {
        const transaction = await aptos.transaction.build.simple({
          sender: singleSignerSecp256k1Account.accountAddress,
          data: {
            bytecode: singleSignerScriptBytecode,
            functionArguments: [new U64(1), receiverAccounts[0].accountAddress],
          },
        });
        const response = await aptos.signAndSubmitTransaction({
          signer: singleSignerSecp256k1Account,
          transaction,
        });
        await aptos.waitForTransaction({
          transactionHash: response.hash,
        });
        expect(response.signature?.type).toBe("single_sender");
      });
      test("with entry function payload", async () => {
        const transaction = await aptos.transaction.build.simple({
          sender: singleSignerSecp256k1Account.accountAddress,
          data: {
            function: `${contractPublisherAccount.accountAddress}::transfer::transfer`,
            functionArguments: [1, receiverAccounts[0].accountAddress],
          },
        });
        const response = await aptos.signAndSubmitTransaction({
          signer: singleSignerSecp256k1Account,
          transaction,
        });
        await aptos.waitForTransaction({
          transactionHash: response.hash,
        });
        expect(response.signature?.type).toBe("single_sender");
      });
    });
    describe("multi agent", () => {
      test("with script payload", async () => {
        const transaction = await aptos.transaction.build.multiAgent({
          sender: singleSignerSecp256k1Account.accountAddress,
          secondarySignerAddresses: [secondarySignerAccount.accountAddress],
          data: {
            bytecode: multiSignerScriptBytecode,
            functionArguments: [
              new U64(BigInt(100)),
              new U64(BigInt(200)),
              receiverAccounts[0].accountAddress,
              receiverAccounts[1].accountAddress,
              new U64(BigInt(50)),
            ],
          },
        });

        const senderAuthenticator = aptos.transaction.sign({ signer: singleSignerSecp256k1Account, transaction });
        const secondarySignerAuthenticator = aptos.transaction.sign({ signer: secondarySignerAccount, transaction });

        const response = await aptos.transaction.submit.multiAgent({
          transaction,
          senderAuthenticator,
          additionalSignersAuthenticators: [secondarySignerAuthenticator],
        });

        await aptos.waitForTransaction({
          transactionHash: response.hash,
        });
        expect(response.signature?.type).toBe("multi_agent_signature");
      });

      test(
        "with entry function payload",
        async () => {
          const transaction = await aptos.transaction.build.multiAgent({
            sender: singleSignerSecp256k1Account.accountAddress,
            secondarySignerAddresses: [secondarySignerAccount.accountAddress],
            data: {
              function: `${contractPublisherAccount.accountAddress}::transfer::two_by_two`,
              functionArguments: [100, 200, receiverAccounts[0].accountAddress, receiverAccounts[1].accountAddress, 50],
            },
          });

          const senderAuthenticator = aptos.transaction.sign({ signer: singleSignerSecp256k1Account, transaction });
          const secondarySignerAuthenticator = aptos.transaction.sign({ signer: secondarySignerAccount, transaction });

          const response = await aptos.transaction.submit.multiAgent({
            transaction,
            senderAuthenticator,
            additionalSignersAuthenticators: [secondarySignerAuthenticator],
          });

          await aptos.waitForTransaction({
            transactionHash: response.hash,
          });
          expect(response.signature?.type).toBe("multi_agent_signature");
        },
        longTestTimeout,
      );
    });
    describe("fee payer", () => {
      test("with script payload", async () => {
        const transaction = await aptos.transaction.build.simple({
          sender: singleSignerSecp256k1Account.accountAddress,
          data: {
            bytecode: singleSignerScriptBytecode,
            functionArguments: [new U64(1), receiverAccounts[0].accountAddress],
          },
          withFeePayer: true,
        });

        const senderAuthenticator = aptos.transaction.sign({ signer: singleSignerSecp256k1Account, transaction });
        const feePayerSignerAuthenticator = aptos.transaction.signAsFeePayer({
          signer: feePayerAccount,
          transaction,
        });

        const response = await aptos.transaction.submit.simple({
          transaction,
          senderAuthenticator,
          feePayerAuthenticator: feePayerSignerAuthenticator,
        });

        await aptos.waitForTransaction({
          transactionHash: response.hash,
        });
        expect(response.signature?.type).toBe("fee_payer_signature");
      });
      test("with entry function payload", async () => {
        const transaction = await aptos.transaction.build.simple({
          sender: singleSignerSecp256k1Account.accountAddress,
          data: {
            function: `${contractPublisherAccount.accountAddress}::transfer::transfer`,
            functionArguments: [1, receiverAccounts[0].accountAddress],
          },
          withFeePayer: true,
        });
        const senderAuthenticator = aptos.transaction.sign({ signer: singleSignerSecp256k1Account, transaction });
        const feePayerSignerAuthenticator = aptos.transaction.signAsFeePayer({
          signer: feePayerAccount,
          transaction,
        });

        const response = await aptos.transaction.submit.simple({
          transaction,
          senderAuthenticator,
          feePayerAuthenticator: feePayerSignerAuthenticator,
        });

        await aptos.waitForTransaction({
          transactionHash: response.hash,
        });
        expect(response.signature?.type).toBe("fee_payer_signature");
      });
      test("with multi agent transaction", async () => {
        const transaction = await aptos.transaction.build.multiAgent({
          sender: singleSignerSecp256k1Account.accountAddress,
          secondarySignerAddresses: [secondarySignerAccount.accountAddress],
          data: {
            function: `${contractPublisherAccount.accountAddress}::transfer::two_by_two`,
            functionArguments: [100, 200, receiverAccounts[0].accountAddress, receiverAccounts[1].accountAddress, 50],
          },
          withFeePayer: true,
        });

        const senderAuthenticator = aptos.transaction.sign({ signer: singleSignerSecp256k1Account, transaction });
        const secondarySignerAuthenticator = aptos.transaction.sign({ signer: secondarySignerAccount, transaction });
        const feePayerSignerAuthenticator = aptos.transaction.signAsFeePayer({
          signer: feePayerAccount,
          transaction,
        });

        const response = await aptos.transaction.submit.multiAgent({
          transaction,
          senderAuthenticator,
          additionalSignersAuthenticators: [secondarySignerAuthenticator],
          feePayerAuthenticator: feePayerSignerAuthenticator,
        });

        await aptos.waitForTransaction({
          transactionHash: response.hash,
        });
        expect(response.signature?.type).toBe("fee_payer_signature");
      });
    });
  });
  describe("Single Sender SLH-DSA-SHA2-128s", () => {
    describe("single signer", () => {
      test("with script payload", async () => {
        const transaction = await aptos.transaction.build.simple({
          sender: singleSignerSlhDsaSha2128sAccount.accountAddress,
          data: {
            bytecode: singleSignerScriptBytecode,
            functionArguments: [new U64(1), receiverAccounts[0].accountAddress],
          },
        });
        const response = await aptos.signAndSubmitTransaction({
          signer: singleSignerSlhDsaSha2128sAccount,
          transaction,
        });
        await aptos.waitForTransaction({
          transactionHash: response.hash,
        });
        expect(response.signature?.type).toBe("single_sender");
      });
      test("with entry function payload", async () => {
        const transaction = await aptos.transaction.build.simple({
          sender: singleSignerSlhDsaSha2128sAccount.accountAddress,
          data: {
            function: `${contractPublisherAccount.accountAddress}::transfer::transfer`,
            functionArguments: [1, receiverAccounts[0].accountAddress],
          },
        });
        const response = await aptos.signAndSubmitTransaction({
          signer: singleSignerSlhDsaSha2128sAccount,
          transaction,
        });
        await aptos.waitForTransaction({
          transactionHash: response.hash,
        });
        expect(response.signature?.type).toBe("single_sender");
      });
    });
    describe("multi agent", () => {
      test("with script payload", async () => {
        const transaction = await aptos.transaction.build.multiAgent({
          sender: singleSignerSlhDsaSha2128sAccount.accountAddress,
          secondarySignerAddresses: [secondarySignerAccount.accountAddress],
          data: {
            bytecode: multiSignerScriptBytecode,
            functionArguments: [
              new U64(BigInt(100)),
              new U64(BigInt(200)),
              receiverAccounts[0].accountAddress,
              receiverAccounts[1].accountAddress,
              new U64(BigInt(50)),
            ],
          },
        });

        const senderAuthenticator = aptos.transaction.sign({ signer: singleSignerSlhDsaSha2128sAccount, transaction });
        const secondarySignerAuthenticator = aptos.transaction.sign({ signer: secondarySignerAccount, transaction });

        const response = await aptos.transaction.submit.multiAgent({
          transaction,
          senderAuthenticator,
          additionalSignersAuthenticators: [secondarySignerAuthenticator],
        });

        await aptos.waitForTransaction({
          transactionHash: response.hash,
        });
        expect(response.signature?.type).toBe("multi_agent_signature");
      });

      test(
        "with entry function payload",
        async () => {
          const transaction = await aptos.transaction.build.multiAgent({
            sender: singleSignerSlhDsaSha2128sAccount.accountAddress,
            secondarySignerAddresses: [secondarySignerAccount.accountAddress],
            data: {
              function: `${contractPublisherAccount.accountAddress}::transfer::two_by_two`,
              functionArguments: [100, 200, receiverAccounts[0].accountAddress, receiverAccounts[1].accountAddress, 50],
            },
          });

          const senderAuthenticator = aptos.transaction.sign({
            signer: singleSignerSlhDsaSha2128sAccount,
            transaction,
          });
          const secondarySignerAuthenticator = aptos.transaction.sign({ signer: secondarySignerAccount, transaction });

          const response = await aptos.transaction.submit.multiAgent({
            transaction,
            senderAuthenticator,
            additionalSignersAuthenticators: [secondarySignerAuthenticator],
          });

          await aptos.waitForTransaction({
            transactionHash: response.hash,
          });
          expect(response.signature?.type).toBe("multi_agent_signature");
        },
        longTestTimeout,
      );
    });
    describe("fee payer", () => {
      test("with script payload", async () => {
        const transaction = await aptos.transaction.build.simple({
          sender: singleSignerSlhDsaSha2128sAccount.accountAddress,
          data: {
            bytecode: singleSignerScriptBytecode,
            functionArguments: [new U64(1), receiverAccounts[0].accountAddress],
          },
          withFeePayer: true,
        });

        const senderAuthenticator = aptos.transaction.sign({ signer: singleSignerSlhDsaSha2128sAccount, transaction });
        const feePayerSignerAuthenticator = aptos.transaction.signAsFeePayer({
          signer: feePayerAccount,
          transaction,
        });

        const response = await aptos.transaction.submit.simple({
          transaction,
          senderAuthenticator,
          feePayerAuthenticator: feePayerSignerAuthenticator,
        });

        await aptos.waitForTransaction({
          transactionHash: response.hash,
        });
        expect(response.signature?.type).toBe("fee_payer_signature");
      });
      test("with entry function payload", async () => {
        const transaction = await aptos.transaction.build.simple({
          sender: singleSignerSlhDsaSha2128sAccount.accountAddress,
          data: {
            function: `${contractPublisherAccount.accountAddress}::transfer::transfer`,
            functionArguments: [1, receiverAccounts[0].accountAddress],
          },
          withFeePayer: true,
        });
        const senderAuthenticator = aptos.transaction.sign({ signer: singleSignerSlhDsaSha2128sAccount, transaction });
        const feePayerSignerAuthenticator = aptos.transaction.signAsFeePayer({
          signer: feePayerAccount,
          transaction,
        });

        const response = await aptos.transaction.submit.simple({
          transaction,
          senderAuthenticator,
          feePayerAuthenticator: feePayerSignerAuthenticator,
        });

        await aptos.waitForTransaction({
          transactionHash: response.hash,
        });
        expect(response.signature?.type).toBe("fee_payer_signature");
      });
      test("with multi agent transaction", async () => {
        const transaction = await aptos.transaction.build.multiAgent({
          sender: singleSignerSlhDsaSha2128sAccount.accountAddress,
          secondarySignerAddresses: [secondarySignerAccount.accountAddress],
          data: {
            function: `${contractPublisherAccount.accountAddress}::transfer::two_by_two`,
            functionArguments: [100, 200, receiverAccounts[0].accountAddress, receiverAccounts[1].accountAddress, 50],
          },
          withFeePayer: true,
        });

        const senderAuthenticator = aptos.transaction.sign({ signer: singleSignerSlhDsaSha2128sAccount, transaction });
        const secondarySignerAuthenticator = aptos.transaction.sign({ signer: secondarySignerAccount, transaction });
        const feePayerSignerAuthenticator = aptos.transaction.signAsFeePayer({
          signer: feePayerAccount,
          transaction,
        });

        const response = await aptos.transaction.submit.multiAgent({
          transaction,
          senderAuthenticator,
          additionalSignersAuthenticators: [secondarySignerAuthenticator],
          feePayerAuthenticator: feePayerSignerAuthenticator,
        });

        await aptos.waitForTransaction({
          transactionHash: response.hash,
        });
        expect(response.signature?.type).toBe("fee_payer_signature");
      });
    });
  });
  describe("Legacy ED25519", () => {
    describe("single signer", () => {
      test("with script payload", async () => {
        const transaction = await aptos.transaction.build.simple({
          sender: legacyED25519SenderAccount.accountAddress,
          data: {
            bytecode: singleSignerScriptBytecode,
            functionArguments: [new U64(1), receiverAccounts[0].accountAddress],
          },
        });
        const response = await aptos.signAndSubmitTransaction({
          signer: legacyED25519SenderAccount,
          transaction,
        });
        await aptos.waitForTransaction({
          transactionHash: response.hash,
        });
        expect(response.signature?.type).toBe("ed25519_signature");
      });
      test("with entry function payload", async () => {
        const transaction = await aptos.transaction.build.simple({
          sender: legacyED25519SenderAccount.accountAddress,
          data: {
            function: `${contractPublisherAccount.accountAddress}::transfer::transfer`,
            functionArguments: [1, receiverAccounts[0].accountAddress],
          },
        });
        const response = await aptos.signAndSubmitTransaction({
          signer: legacyED25519SenderAccount,
          transaction,
        });
        await aptos.waitForTransaction({
          transactionHash: response.hash,
        });
        expect(response.signature?.type).toBe("ed25519_signature");
      });
    });
    describe("multi agent", () => {
      test("with script payload", async () => {
        const transaction = await aptos.transaction.build.multiAgent({
          sender: legacyED25519SenderAccount.accountAddress,
          secondarySignerAddresses: [secondarySignerAccount.accountAddress],
          data: {
            bytecode: multiSignerScriptBytecode,
            functionArguments: [
              new U64(BigInt(100)),
              new U64(BigInt(200)),
              receiverAccounts[0].accountAddress,
              receiverAccounts[1].accountAddress,
              new U64(BigInt(50)),
            ],
          },
        });
        const senderAuthenticator = aptos.transaction.sign({ signer: legacyED25519SenderAccount, transaction });
        const secondarySignerAuthenticator = aptos.transaction.sign({ signer: secondarySignerAccount, transaction });

        const response = await aptos.transaction.submit.multiAgent({
          transaction,
          senderAuthenticator,
          additionalSignersAuthenticators: [secondarySignerAuthenticator],
        });

        await aptos.waitForTransaction({
          transactionHash: response.hash,
        });
        expect(response.signature?.type).toBe("multi_agent_signature");
      });

      test(
        "with entry function payload",
        async () => {
          const transaction = await aptos.transaction.build.multiAgent({
            sender: legacyED25519SenderAccount.accountAddress,
            secondarySignerAddresses: [secondarySignerAccount.accountAddress],
            data: {
              function: `${contractPublisherAccount.accountAddress}::transfer::two_by_two`,
              functionArguments: [100, 200, receiverAccounts[0].accountAddress, receiverAccounts[1].accountAddress, 50],
            },
          });

          const senderAuthenticator = aptos.transaction.sign({ signer: legacyED25519SenderAccount, transaction });
          const secondarySignerAuthenticator = aptos.transaction.sign({ signer: secondarySignerAccount, transaction });

          const response = await aptos.transaction.submit.multiAgent({
            transaction,
            senderAuthenticator,
            additionalSignersAuthenticators: [secondarySignerAuthenticator],
          });

          await aptos.waitForTransaction({
            transactionHash: response.hash,
          });
          expect(response.signature?.type).toBe("multi_agent_signature");
        },
        longTestTimeout,
      );
    });
    describe("fee payer", () => {
      test("with script payload", async () => {
        const transaction = await aptos.transaction.build.simple({
          sender: legacyED25519SenderAccount.accountAddress,
          data: {
            bytecode: singleSignerScriptBytecode,
            functionArguments: [new U64(1), receiverAccounts[0].accountAddress],
          },
          withFeePayer: true,
        });
        const senderAuthenticator = aptos.transaction.sign({ signer: legacyED25519SenderAccount, transaction });
        const feePayerSignerAuthenticator = aptos.transaction.signAsFeePayer({
          signer: feePayerAccount,
          transaction,
        });

        const response = await aptos.transaction.submit.simple({
          transaction,
          senderAuthenticator,
          feePayerAuthenticator: feePayerSignerAuthenticator,
        });

        await aptos.waitForTransaction({
          transactionHash: response.hash,
        });
        expect(response.signature?.type).toBe("fee_payer_signature");
      });
      test("with entry function payload", async () => {
        const transaction = await aptos.transaction.build.simple({
          sender: legacyED25519SenderAccount.accountAddress,
          data: {
            function: `${contractPublisherAccount.accountAddress}::transfer::transfer`,
            functionArguments: [1, receiverAccounts[0].accountAddress],
          },
          withFeePayer: true,
        });
        const senderAuthenticator = aptos.transaction.sign({ signer: legacyED25519SenderAccount, transaction });
        const feePayerSignerAuthenticator = aptos.transaction.signAsFeePayer({
          signer: feePayerAccount,
          transaction,
        });

        const response = await aptos.transaction.submit.simple({
          transaction,
          senderAuthenticator,
          feePayerAuthenticator: feePayerSignerAuthenticator,
        });

        await aptos.waitForTransaction({
          transactionHash: response.hash,
        });
        expect(response.signature?.type).toBe("fee_payer_signature");
      });
      test("with multi agent transaction", async () => {
        const transaction = await aptos.transaction.build.multiAgent({
          sender: legacyED25519SenderAccount.accountAddress,
          secondarySignerAddresses: [secondarySignerAccount.accountAddress],
          data: {
            function: `${contractPublisherAccount.accountAddress}::transfer::two_by_two`,
            functionArguments: [100, 200, receiverAccounts[0].accountAddress, receiverAccounts[1].accountAddress, 50],
          },
          withFeePayer: true,
        });

        const senderAuthenticator = aptos.transaction.sign({ signer: legacyED25519SenderAccount, transaction });
        const secondarySignerAuthenticator = aptos.transaction.sign({ signer: secondarySignerAccount, transaction });
        const feePayerSignerAuthenticator = aptos.transaction.signAsFeePayer({
          signer: feePayerAccount,
          transaction,
        });

        const response = await aptos.transaction.submit.multiAgent({
          transaction,
          senderAuthenticator,
          additionalSignersAuthenticators: [secondarySignerAuthenticator],
          feePayerAuthenticator: feePayerSignerAuthenticator,
        });

        await aptos.waitForTransaction({
          transactionHash: response.hash,
        });
        expect(response.signature?.type).toBe("fee_payer_signature");
      });
    });
  });
  describe("Multi Key", () => {
    test("it submits a multi key transaction", async () => {
      const multiKey = new MultiKey({
        publicKeys: [
          singleSignerED25519SenderAccount.publicKey,
          legacyED25519SenderAccount.publicKey,
          singleSignerSecp256k1Account.publicKey,
        ],
        signaturesRequired: 2,
      });

      const account = new MultiKeyAccount({
        multiKey,
        signers: [singleSignerED25519SenderAccount, singleSignerSecp256k1Account],
      });

      await aptos.fundAccount({ accountAddress: account.accountAddress, amount: 1_000_000_000 });

      const transaction = await aptos.transaction.build.simple({
        sender: account.accountAddress,
        data: {
          function: `0x${contractPublisherAccount.accountAddress.toStringWithoutPrefix()}::transfer::transfer`,
          functionArguments: [1, receiverAccounts[0].accountAddress],
        },
      });

      const senderAuthenticator = aptos.transaction.sign({ signer: account, transaction });

      const response = await aptos.transaction.submit.simple({ transaction, senderAuthenticator });
      await aptos.waitForTransaction({
        transactionHash: response.hash,
      });
      expect(response.signature?.type).toBe("single_sender");
    });

    test("it submits a multi key transaction with misordered signers", async () => {
      const multiKey = new MultiKey({
        publicKeys: [
          singleSignerED25519SenderAccount.publicKey,
          legacyED25519SenderAccount.publicKey,
          singleSignerSecp256k1Account.publicKey,
        ],
        signaturesRequired: 2,
      });

      const account = new MultiKeyAccount({
        multiKey,
        // the input to signers does not maintain ordering
        signers: [singleSignerSecp256k1Account, singleSignerED25519SenderAccount],
      });

      await aptos.fundAccount({ accountAddress: account.accountAddress, amount: 1_000_000_000 });

      const transaction = await aptos.transaction.build.simple({
        sender: account.accountAddress,
        data: {
          function: `0x${contractPublisherAccount.accountAddress.toStringWithoutPrefix()}::transfer::transfer`,
          functionArguments: [1, receiverAccounts[0].accountAddress],
        },
      });

      const senderAuthenticator = aptos.transaction.sign({ signer: account, transaction });

      const response = await aptos.transaction.submit.simple({ transaction, senderAuthenticator });
      await aptos.waitForTransaction({
        transactionHash: response.hash,
      });
      expect(response.signature?.type).toBe("single_sender");
    });
    test("constructing a multi key account with insufficient signers fails", async () => {
      const multiKey = new MultiKey({
        publicKeys: [
          singleSignerED25519SenderAccount.publicKey,
          legacyED25519SenderAccount.publicKey,
          singleSignerSecp256k1Account.publicKey,
        ],
        signaturesRequired: 2,
      });
      expect(() => new MultiKeyAccount({ multiKey, signers: [singleSignerED25519SenderAccount] })).toThrow();
    });
  });

  describe("MultiEd25519", () => {
    const ed25519PrivateKey1 = Ed25519PrivateKey.generate();
    const ed25519PrivateKey2 = Ed25519PrivateKey.generate();
    const ed25519PrivateKey3 = Ed25519PrivateKey.generate();
    const multiKey = new MultiEd25519PublicKey({
      publicKeys: [ed25519PrivateKey1.publicKey(), ed25519PrivateKey2.publicKey(), ed25519PrivateKey3.publicKey()],
      threshold: 2,
    });

    test("it submits a multi ed25519 transaction", async () => {
      const account = new MultiEd25519Account({
        publicKey: multiKey,
        signers: [ed25519PrivateKey1, ed25519PrivateKey3],
      });

      await aptos.fundAccount({ accountAddress: account.accountAddress, amount: 1_000_000_000 });

      const transaction = await aptos.transaction.build.simple({
        sender: account.accountAddress,
        data: {
          function: `0x${contractPublisherAccount.accountAddress.toStringWithoutPrefix()}::transfer::transfer`,
          functionArguments: [1, receiverAccounts[0].accountAddress],
        },
      });

      const senderAuthenticator = aptos.transaction.sign({ signer: account, transaction });

      const response = await aptos.transaction.submit.simple({ transaction, senderAuthenticator });
      await aptos.waitForTransaction({
        transactionHash: response.hash,
      });
      expect(response.signature?.type).toBe("multi_ed25519_signature");
    });

    test("it submits a multi ed25519 transaction with misordered signers", async () => {
      const account = new MultiEd25519Account({
        publicKey: multiKey,
        // the input to signers does not maintain ordering
        signers: [ed25519PrivateKey3, ed25519PrivateKey1],
      });

      await aptos.fundAccount({ accountAddress: account.accountAddress, amount: 1_000_000_000 });

      const transaction = await aptos.transaction.build.simple({
        sender: account.accountAddress,
        data: {
          function: `0x${contractPublisherAccount.accountAddress.toStringWithoutPrefix()}::transfer::transfer`,
          functionArguments: [1, receiverAccounts[0].accountAddress],
        },
      });

      const senderAuthenticator = aptos.transaction.sign({ signer: account, transaction });

      const response = await aptos.transaction.submit.simple({ transaction, senderAuthenticator });
      await aptos.waitForTransaction({
        transactionHash: response.hash,
      });
      expect(response.signature?.type).toBe("multi_ed25519_signature");
    });
  });
  describe("publish move module", () => {
    const account = Account.generate();
    const metadataBytes = TRANSFER_PACKAGE_METADATA;
    const byteCode = getTransferPackageBytecode(account.accountAddress);
    beforeAll(async () => {
      await aptos.fundAccount({ accountAddress: account.accountAddress, amount: 1_000_000_000 });
    });

    test("it generates a publish move module transaction successfully", async () => {
      const transaction = await aptos.publishPackageTransaction({
        account: account.accountAddress,

        metadataBytes,
        moduleBytecode: [byteCode],
      });
      expect(transaction.rawTransaction instanceof RawTransaction).toBeTruthy();
      const deserializer = new Deserializer(transaction.rawTransaction.bcsToBytes());
      const deserializedTransaction = RawTransaction.deserialize(deserializer);
      expect(deserializedTransaction instanceof RawTransaction).toBeTruthy();
      expect(deserializedTransaction.payload instanceof TransactionPayloadEntryFunction).toBeTruthy();
    });

    test("it submits a publish move module transaction successfully", async () => {
      const transaction = await aptos.publishPackageTransaction({
        account: account.accountAddress,

        metadataBytes,
        moduleBytecode: [byteCode],
      });
      const response = await aptos.signAndSubmitTransaction({
        signer: account,
        transaction,
      });
      await aptos.waitForTransaction({
        transactionHash: response.hash,
      });
      const accountModules = await aptos.getAccountModules({ accountAddress: account.accountAddress });
      expect(accountModules[0].bytecode).toEqual(byteCode);
    });
  });
  describe("validate fee payer data on transaction submission", () => {
    test("it throws when trying to simluate a fee payer transaction without the feePayerAuthenticator", async () => {
      const transaction = await aptos.transaction.build.simple({
        sender: legacyED25519SenderAccount.accountAddress,
        data: {
          function: `${contractPublisherAccount.accountAddress}::transfer::transfer`,
          functionArguments: [1, receiverAccounts[0].accountAddress],
        },
        withFeePayer: true,
      });
      const senderAuthenticator = aptos.transaction.sign({ signer: legacyED25519SenderAccount, transaction });

      await expect(
        aptos.transaction.submit.simple({
          transaction,
          senderAuthenticator,
        }),
      ).rejects.toThrow();
    });

    test("it throws when trying to simluate a multi agent fee payer transaction without the feePayerPublicKey", async () => {
      const transaction = await aptos.transaction.build.multiAgent({
        sender: legacyED25519SenderAccount.accountAddress,
        secondarySignerAddresses: [secondarySignerAccount.accountAddress],
        data: {
          function: `${contractPublisherAccount.accountAddress}::transfer::transfer`,
          functionArguments: [1, receiverAccounts[0].accountAddress],
        },
        withFeePayer: true,
      });
      const senderAuthenticator = aptos.transaction.sign({ signer: legacyED25519SenderAccount, transaction });
      const secondarySignerAuthenticator = aptos.transaction.sign({ signer: secondarySignerAccount, transaction });

      await expect(
        aptos.transaction.submit.multiAgent({
          transaction,
          senderAuthenticator,
          additionalSignersAuthenticators: [secondarySignerAuthenticator],
        }),
      ).rejects.toThrow();
    });
  });
  describe("sponsor transactions", () => {
    // TODO add local move entry function to support this test
    const createTransaction = async (uncreatedAccount: Account) =>
      aptos.transaction.build.simple({
        sender: uncreatedAccount.accountAddress,
        data: {
          function: "0x4::aptos_token::create_collection",
          functionArguments: [
            // Do not change the order
            new MoveString("args.description"),
            new U64(MAX_U64_BIG_INT),
            new MoveString("args.name"),
            new MoveString("args.uri"),
            new Bool(true),
            new Bool(true),
            new Bool(true),
            new Bool(true),
            new Bool(true),
            new Bool(true),
            new Bool(true),
            new Bool(true),
            new Bool(true),
            new U64(0),
            new U64(1),
          ],
        },
        withFeePayer: true,
      });

    test("submits simple sponsored transaction for an uncreated main signer account", async () => {
      const uncreatedAccount = Account.generate();

      const transaction = await createTransaction(uncreatedAccount);

      const response = await aptos.signAndSubmitTransaction({
        signer: uncreatedAccount,
        feePayer: feePayerAccount,
        transaction,
      });

      await aptos.waitForTransaction({
        transactionHash: response.hash,
      });
      // expect transaction is a sponsored transaction
      expect(response.signature?.type).toBe("fee_payer_signature");

      const uncreatedAccountInfo = await aptos.account.getAccountInfo({
        accountAddress: uncreatedAccount.accountAddress,
      });
      // expect uncreatedAccount' created on chain and sequence number is 1 since there was a transaction
      expect(uncreatedAccountInfo.sequence_number).toEqual("1");
    });

    test("submits simple sponsored transaction by the fee payer", async () => {
      const uncreatedAccount = Account.generate();

      const transaction = await createTransaction(uncreatedAccount);

      const senderAuthenticator = aptos.transaction.sign({ signer: uncreatedAccount, transaction });

      const response = await aptos.signAndSubmitAsFeePayer({
        transaction,
        senderAuthenticator,
        feePayer: feePayerAccount,
      });

      await aptos.waitForTransaction({
        transactionHash: response.hash,
      });
      // expect transaction is a sponsored transaction
      expect(response.signature?.type).toBe("fee_payer_signature");

      const uncreatedAccountInfo = await aptos.account.getAccountInfo({
        accountAddress: uncreatedAccount.accountAddress,
      });
      // expect uncreatedAccount' created on chain and sequence number is 1 since there was a transaction
      expect(uncreatedAccountInfo.sequence_number).toEqual("1");
    });

    test("submits a sponsored transaction by with a fee payer authenticator", async () => {
      const uncreatedAccount = Account.generate();

      const transaction = await createTransaction(uncreatedAccount);

      const feePayerSignerAuthenticator = aptos.transaction.signAsFeePayer({
        signer: feePayerAccount,
        transaction,
      });
      const response = await aptos.signAndSubmitTransaction({
        transaction,
        signer: uncreatedAccount,
        feePayerAuthenticator: feePayerSignerAuthenticator,
      });

      await aptos.waitForTransaction({
        transactionHash: response.hash,
      });
      // expect transaction is a sponsored transaction
      expect(response.signature?.type).toBe("fee_payer_signature");

      const uncreatedAccountInfo = await aptos.account.getAccountInfo({
        accountAddress: uncreatedAccount.accountAddress,
      });
      // expect uncreatedAccount' created on chain and sequence number is 1 since there was a transaction
      expect(uncreatedAccountInfo.sequence_number).toEqual("1");
    });
  });

  describe("transactions with loose types for SDK v1 compatibility", () => {
    it("submits transactions with loose types successfully", async () => {
      const transaction = await aptos.transaction.build.simple({
        sender: singleSignerED25519SenderAccount.accountAddress,
        data: {
          function: `${contractPublisherAccount.accountAddress}::transfer::transfer`,
          functionArguments: ["1", receiverAccounts[0].accountAddress],
        },
      });
      const response = await aptos.signAndSubmitTransaction({
        signer: singleSignerED25519SenderAccount,
        transaction,
      });
      const submittedTransaction = await aptos.waitForTransaction({
        transactionHash: response.hash,
      });

      expect(submittedTransaction.success).toBe(true);
    });
  });

  describe("transactions with no account authenticator", () => {
    test("it fails to submit a transaction when authenticator in not provided", async () => {
      const transaction = await aptos.transaction.build.simple({
        sender: singleSignerED25519SenderAccount.accountAddress,
        data: {
          bytecode: singleSignerScriptBytecode,
          functionArguments: [new U64(1), receiverAccounts[0].accountAddress],
        },
      });
      const authenticator = new AccountAuthenticatorNoAccountAuthenticator();
      try {
        const response = await aptos.transaction.submit.simple({
          transaction,
          senderAuthenticator: authenticator,
        });
        await aptos.waitForTransaction({
          transactionHash: response.hash,
        });
        fail("Expected an error to be thrown");
      } catch (error: any) {
        const errorStr = error.toString();
        expect(errorStr).toContain("Invalid transaction");
        expect(errorStr).toContain("INVALID_SIGNATURE");
        expect(errorStr).toContain("vm_error");
      }
    });
  });
  describe("orderless transactions", () => {
    test("it submits a orderless transaction with an entry function payload", async () => {
      const transaction = await aptos.transaction.build.simple({
        sender: legacyED25519SenderAccount.accountAddress,
        data: {
          function: `${contractPublisherAccount.accountAddress}::transfer::transfer`,
          functionArguments: [1, receiverAccounts[0].accountAddress],
        },
        options: {
          replayProtectionNonce: 0xcafebabedeadbeefn,
        },
      });
      const response = await aptos.signAndSubmitTransaction({
        signer: legacyED25519SenderAccount,
        transaction,
      });
      await aptos.waitForTransaction({
        transactionHash: response.hash,
      });
      expect(response.signature?.type).toBe("ed25519_signature");
    });
  });
  test("it submits a orderless transaction with a script payload", async () => {
    const transaction = await aptos.transaction.build.simple({
      sender: legacyED25519SenderAccount.accountAddress,
      data: {
        bytecode: singleSignerScriptBytecode,
        functionArguments: [new U64(1), receiverAccounts[0].accountAddress],
      },
      options: {
        replayProtectionNonce: 101,
      },
    });
    const response = await aptos.signAndSubmitTransaction({
      signer: legacyED25519SenderAccount,
      transaction,
    });
    await aptos.waitForTransaction({
      transactionHash: response.hash,
    });
    expect(response.signature?.type).toBe("ed25519_signature");
  });

  describe("WebAuthn Transaction Submission", () => {
    test("submits transaction with WebAuthn signature", async () => {
      // Generate Secp256r1 key pair
      const privateKey = Secp256r1PrivateKey.generate();
      const publicKey = privateKey.publicKey();
      const senderAddress = publicKey.authKey().derivedAddress();

      // Fund the account
      await aptos.fundAccount({ accountAddress: senderAddress, amount: 1_000_000_000 });

      // Build transaction
      const transaction = await aptos.transaction.build.simple({
        sender: senderAddress,
        data: {
          function: "0x1::aptos_account::transfer",
          functionArguments: ["0x1", 1],
        },
        options: {
          gasUnitPrice: 100,
        },
      });

      // Create WebAuthn signature components
      const message = generateSigningMessageForTransaction(transaction);
      const challenge = sha3_256(message);
      const clientDataObj = {
        type: "webauthn.get",
        challenge: base64UrlEncode(challenge),
        origin: "http://localhost:5173",
        crossOrigin: false,
      } as const;
      const clientDataJSON = new TextEncoder().encode(JSON.stringify(clientDataObj));
      const authenticatorData = new Uint8Array([
        73, 150, 13, 229, 136, 14, 140, 104, 116, 52, 23, 15, 100, 118, 96, 91, 143, 228, 174, 185, 162, 134, 50, 199,
        153, 92, 243, 186, 131, 29, 151, 99, 29, 0, 0, 0, 0,
      ]);

      // Real WebAuthn signature
      const clientHash = sha256(clientDataJSON);
      const toBeSigned = new Uint8Array(authenticatorData.length + clientHash.length);
      toBeSigned.set(authenticatorData, 0);
      toBeSigned.set(clientHash, authenticatorData.length);
      const webauthnDigest = sha256(toBeSigned);
      const privBytes = Hex.fromHexInput(privateKey.toHexString()).toUint8Array();
      const signatureBytes = p256.sign(webauthnDigest, privBytes, { prehash: false });
      const webAuthnSignature = new WebAuthnSignature(signatureBytes, authenticatorData, clientDataJSON);

      // Create account authenticator
      const anySignature = new AnySignature(webAuthnSignature);
      const anyPublicKey = new AnyPublicKey(publicKey);
      const senderAuthenticator = new AccountAuthenticatorSingleKey(anyPublicKey, anySignature);

      // Submit transaction
      const pendingTransaction = await aptos.transaction.submit.simple({
        transaction,
        senderAuthenticator,
      });

      // Wait for transaction to be committed
      const committedTransaction = await aptos.waitForTransaction({
        transactionHash: pendingTransaction.hash,
      });

      expect(committedTransaction.success).toBe(true);
      expect(committedTransaction.hash).toBe(pendingTransaction.hash);
    });

    test("submits entry function transaction with WebAuthn signature", async () => {
      const privateKey = Secp256r1PrivateKey.generate();
      const publicKey = privateKey.publicKey();
      const senderAddress = publicKey.authKey().derivedAddress();

      await aptos.fundAccount({ accountAddress: senderAddress, amount: 1_000_000_000 });

      const transaction = await aptos.transaction.build.simple({
        sender: senderAddress,
        data: {
          function: `${contractPublisherAccount.accountAddress}::transfer::transfer`,
          functionArguments: [1, receiverAccounts[0].accountAddress],
        },
      });

      // Create WebAuthn signature
      const message = generateSigningMessageForTransaction(transaction);
      const challenge = sha3_256(message);
      const clientDataObj = {
        type: "webauthn.get",
        challenge: base64UrlEncode(challenge),
        origin: "http://localhost:5173",
        crossOrigin: false,
      } as const;
      const clientDataJSON = new TextEncoder().encode(JSON.stringify(clientDataObj));
      const authenticatorData = new Uint8Array([
        73, 150, 13, 229, 136, 14, 140, 104, 116, 52, 23, 15, 100, 118, 96, 91, 143, 228, 174, 185, 162, 134, 50, 199,
        153, 92, 243, 186, 131, 29, 151, 99, 29, 0, 0, 0, 0,
      ]);

      const clientHash = sha256(clientDataJSON);
      const toBeSigned = new Uint8Array(authenticatorData.length + clientHash.length);
      toBeSigned.set(authenticatorData, 0);
      toBeSigned.set(clientHash, authenticatorData.length);
      const webauthnDigest = sha256(toBeSigned);
      const privBytes = Hex.fromHexInput(privateKey.toHexString()).toUint8Array();
      const signatureBytes = p256.sign(webauthnDigest, privBytes, { prehash: false });
      const webAuthnSignature = new WebAuthnSignature(signatureBytes, authenticatorData, clientDataJSON);

      const anySignature = new AnySignature(webAuthnSignature);
      const anyPublicKey = new AnyPublicKey(publicKey);
      const senderAuthenticator = new AccountAuthenticatorSingleKey(anyPublicKey, anySignature);

      const response = await aptos.transaction.submit.simple({
        transaction,
        senderAuthenticator,
      });

      await aptos.waitForTransaction({
        transactionHash: response.hash,
      });

      expect(response.hash).toBeDefined();
    });
  });
});
