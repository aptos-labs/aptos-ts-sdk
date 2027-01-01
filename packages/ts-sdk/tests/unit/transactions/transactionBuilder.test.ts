// Copyright © Aptos Foundation
// SPDX-License-Identifier: Apache-2.0

/**
 * Offline coverage for src/transactions/transactionBuilder/transactionBuilder.ts
 * helpers that do not require a live fullnode when sequence/gas options are supplied.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import { AptosConfig } from "../../../src/api/aptosConfig.js";
import { Network } from "../../../src/utils/apiEndpoints.js";
import { Account } from "../../../src/account/Account.js";
import { Deserializer } from "../../../src/bcs/deserializer.js";
import { Serializer } from "../../../src/bcs/serializer.js";
import { MoveVector, Serialized } from "../../../src/bcs/serializable/moveStructs.js";
import { AccountAddress } from "../../../src/core/index.js";
import { Ed25519PrivateKey, Ed25519PublicKey, Ed25519Signature } from "../../../src/core/crypto/ed25519.js";
import { Secp256k1PrivateKey } from "../../../src/core/crypto/secp256k1.js";
import { KeylessPublicKey } from "../../../src/core/crypto/keyless.js";
import { MultiKey, MultiKeySignature } from "../../../src/core/crypto/multiKey.js";
import { MultiEd25519PublicKey, MultiEd25519Signature } from "../../../src/core/crypto/multiEd25519.js";
import { AnyPublicKey, AnySignature } from "../../../src/core/crypto/singleKey.js";
import { MlDsa44PublicKey, MlDsa44Signature } from "../../../src/ml-dsa-44.js";
import { SlhDsaSha2128sPublicKey, SlhDsaSha2128sSignature } from "../../../src/slh-dsa-sha2-128s.js";
import { U64 } from "../../../src/bcs/serializable/movePrimitives.js";
import { AnyPublicKeyVariant } from "../../../src/types/types.js";
import { keylessTestObject } from "../helper.js";
import {
  AccountAuthenticatorEd25519,
  AccountAuthenticatorMultiEd25519,
  AccountAuthenticatorMultiKey,
  AccountAuthenticatorSingleKey,
} from "../../../src/transactions/authenticator/account.js";
import {
  buildTransaction,
  convertPayloadToInnerPayload,
  generateRawTransaction,
  generateSignedTransaction,
  generateSignedTransactionForSimulation,
  generateTransactionPayload,
  generateUserTransactionHash,
  generateViewFunctionPayloadWithABI,
  getAuthenticatorForSimulation,
  hashValues,
} from "../../../src/transactions/transactionBuilder/transactionBuilder.js";
import {
  EntryFunction,
  MultiSig,
  MultiSigTransactionPayload,
  Script,
  TransactionPayload,
  TransactionPayloadEntryFunction,
  TransactionPayloadMultiSig,
  TransactionPayloadScript,
  TransactionExecutableEntryFunction,
  TransactionInnerPayloadV1,
  deserializeFromScriptArgument,
} from "../../../src/transactions/instances/transactionPayload.js";
import {
  generateTransactionPayloadWithABI,
  generateViewFunctionPayload,
} from "../../../src/transactions/transactionBuilder/transactionBuilder.js";
import type { FunctionABI, ViewFunctionABI } from "../../../src/transactions/types.js";
import { TypeTagAddress, TypeTagU64 } from "../../../src/transactions/typeTag/index.js";
import { ModuleId } from "../../../src/transactions/instances/moduleId.js";
import { Identifier } from "../../../src/transactions/instances/identifier.js";
import { SimpleTransaction } from "../../../src/transactions/instances/simpleTransaction.js";
import { MultiAgentTransaction } from "../../../src/transactions/instances/multiAgentTransaction.js";
import { RawTransaction } from "../../../src/transactions/instances/rawTransaction.js";
import { ChainId } from "../../../src/transactions/instances/chainId.js";
import { createMockClient } from "../../helpers/mockClient.js";
import { clearMemoizeCache } from "../../../src/utils/memoize.js";

const aptosConfig = new AptosConfig({ network: Network.LOCAL });
const sender = Account.generate();
const COIN_TRANSFER_SCRIPT =
  "a11ceb0b060000000701000202020603080c04140405181a07321b084d2000000001040100010002030101000003040501000002010203060c0305010b0001090001090002060c0302050b000109000004636f696e04436f696e087769746864726177076465706f736974000000000000000000000000000000000000000000000000000000000000000101000001080b000b0138000c030b020b03380102";
const VECTOR_U64_SCRIPT = new Uint8Array([
  0xa1, 0x1c, 0xeb, 0x0b, 6, 0, 0, 0, 1, 5, 0, 4, 1, 0x0a, 0x03, 0, 0, 0, 1, 1, 2,
]);
const GENERIC_VECTOR_SCRIPT = new Uint8Array([
  0xa1, 0x1c, 0xeb, 0x0b, 6, 0, 0, 0, 1, 5, 0, 5, 1, 0x0a, 0x09, 0, 0, 1, 0, 0, 1, 1, 2,
]);

function customStructScript(): Uint8Array {
  const tables = [
    { kind: 1, bytes: [0, 0] },
    { kind: 2, bytes: [0, 1, 0, 0] },
    { kind: 5, bytes: [1, 8, 0] },
    { kind: 7, bytes: [1, "m".charCodeAt(0), 1, "S".charCodeAt(0)] },
    { kind: 8, bytes: [...new Uint8Array(31), 1] },
  ];
  let offset = 0;
  const headers = tables.flatMap(({ kind, bytes }) => {
    const header = [kind, offset, bytes.length];
    offset += bytes.length;
    return header;
  });
  return new Uint8Array([
    0xa1,
    0x1c,
    0xeb,
    0x0b,
    6,
    0,
    0,
    0,
    tables.length,
    ...headers,
    ...tables.flatMap(({ bytes }) => bytes),
    0,
    0,
    0,
    1,
    2,
  ]);
}

function serializeScriptArgument(payload: TransactionPayloadScript): {
  bytes: Uint8Array;
  argument: ReturnType<typeof deserializeFromScriptArgument>;
} {
  const serializer = new Serializer();
  payload.script.args[0].serializeForScriptFunction(serializer);
  const bytes = serializer.toUint8Array();
  return {
    bytes,
    argument: deserializeFromScriptArgument(new Deserializer(bytes)),
  };
}

function makeEntryPayload(): TransactionPayloadEntryFunction {
  const moduleId = new ModuleId(AccountAddress.ONE, new Identifier("aptos_account"));
  return new TransactionPayloadEntryFunction(new EntryFunction(moduleId, new Identifier("transfer"), [], []));
}

function makeRaw(seq = 1n): RawTransaction {
  return new RawTransaction(
    sender.accountAddress,
    seq,
    makeEntryPayload(),
    200000n,
    100n,
    9_999_999_999n,
    new ChainId(4),
  );
}

describe("transactionBuilder/transactionBuilder", () => {
  beforeEach(() => {
    clearMemoizeCache();
    vi.restoreAllMocks();
  });

  describe("hashValues + generateUserTransactionHash", () => {
    it("hashValues concatenates sha3 inputs in order", () => {
      const a = hashValues(["hello", new Uint8Array([1, 2])]);
      const b = hashValues(["hello", new Uint8Array([1, 2])]);
      expect(a).toEqual(b);
      expect(a.length).toBe(32);
    });

    it("generateUserTransactionHash returns a 0x-prefixed hex digest", () => {
      const simple = new SimpleTransaction(makeRaw());
      const sk = new Ed25519PrivateKey(new Uint8Array(32).fill(7));
      const auth = new AccountAuthenticatorEd25519(sk.publicKey(), sk.sign(new Uint8Array([1])));

      const hash = generateUserTransactionHash({
        transaction: simple,
        senderAuthenticator: auth,
      });

      expect(hash).toMatch(/^0x[0-9a-f]{64}$/);
    });
  });

  describe("convertPayloadToInnerPayload", () => {
    it("wraps an entry-function payload with replay protection nonce", () => {
      const inner = convertPayloadToInnerPayload(makeEntryPayload(), 42n);
      expect(inner).toBeInstanceOf(TransactionInnerPayloadV1);
      expect((inner as TransactionInnerPayloadV1).executable).toBeInstanceOf(TransactionExecutableEntryFunction);
    });

    it("wraps script and multisig payload variants", () => {
      const scriptPayload = new TransactionPayloadScript(new Script(new Uint8Array([1]), [], []));
      const scriptInner = convertPayloadToInnerPayload(scriptPayload, 1n);
      expect(scriptInner).toBeInstanceOf(TransactionInnerPayloadV1);

      const entry = makeEntryPayload();
      const msPayload = new TransactionPayloadMultiSig(
        new MultiSig(AccountAddress.A, new MultiSigTransactionPayload(entry.entryFunction)),
      );
      const msInner = convertPayloadToInnerPayload(msPayload, 2n);
      expect(msInner).toBeInstanceOf(TransactionInnerPayloadV1);

      const scriptMsPayload = new TransactionPayloadMultiSig(
        new MultiSig(AccountAddress.A, new MultiSigTransactionPayload(new Script(new Uint8Array([2]), [], []))),
      );
      expect(convertPayloadToInnerPayload(scriptMsPayload)).toBeInstanceOf(TransactionInnerPayloadV1);

      const emptyMsPayload = new TransactionPayloadMultiSig(new MultiSig(AccountAddress.A));
      expect(convertPayloadToInnerPayload(emptyMsPayload)).toBeInstanceOf(TransactionInnerPayloadV1);
    });

    it("throws for unsupported payload instances", () => {
      expect(() => convertPayloadToInnerPayload({} as never)).toThrow(/Unsupported payload type/);
    });
  });

  describe("generateRawTransaction", () => {
    it("uses accountSequenceNumber from options without hitting the network", async () => {
      const raw = await generateRawTransaction({
        aptosConfig,
        sender: sender.accountAddress,
        payload: makeEntryPayload(),
        options: { accountSequenceNumber: 99, gasUnitPrice: 100, maxGasAmount: 50000 },
      });

      expect(raw.sequence_number).toBe(99n);
      expect(raw.gas_unit_price).toBe(100n);
      expect(raw.max_gas_amount).toBe(50000n);
      expect(raw.chain_id.chainId).toBe(4);
    });

    it("throws when both replayProtectionNonce and accountSequenceNumber are set", async () => {
      await expect(
        generateRawTransaction({
          aptosConfig,
          sender: sender.accountAddress,
          payload: makeEntryPayload(),
          options: { replayProtectionNonce: 1, accountSequenceNumber: 2 } as never,
        }),
      ).rejects.toThrow(/Cannot specify both replayProtectionNonce and accountSequenceNumber/);
    });

    it("uses sequence u64::MAX for orderless replayProtectionNonce", async () => {
      const raw = await generateRawTransaction({
        aptosConfig,
        sender: sender.accountAddress,
        payload: makeEntryPayload(),
        options: { replayProtectionNonce: 7, gasUnitPrice: 100 },
      });

      expect(raw.sequence_number).toBe(18_446_744_073_709_551_615n);
    });

    it("fetches sequence_number from fullnode when not provided in options", async () => {
      const mock = createMockClient();
      mock.enqueue({ data: { sequence_number: "12", authentication_key: "0x1" } });

      const raw = await generateRawTransaction({
        aptosConfig: mock.config,
        sender: sender.accountAddress,
        payload: makeEntryPayload(),
        options: { gasUnitPrice: 50 },
      });

      expect(raw.sequence_number).toBe(12n);
    });
  });

  describe("buildTransaction", () => {
    it("returns SimpleTransaction for single-signer args", async () => {
      const txn = await buildTransaction({
        aptosConfig,
        sender: sender.accountAddress,
        payload: makeEntryPayload(),
        options: { accountSequenceNumber: 1, gasUnitPrice: 100 },
      });

      expect(txn).toBeInstanceOf(SimpleTransaction);
      expect(txn.feePayerAddress).toBeUndefined();
    });

    it("returns MultiAgentTransaction when secondary signers are provided", async () => {
      const secondary = Account.generate().accountAddress;
      const txn = await buildTransaction({
        aptosConfig,
        sender: sender.accountAddress,
        payload: makeEntryPayload(),
        secondarySignerAddresses: [secondary],
        feePayerAddress: AccountAddress.ZERO,
        options: { accountSequenceNumber: 1, gasUnitPrice: 100 },
      });

      expect(txn).toBeInstanceOf(MultiAgentTransaction);
      expect(txn.secondarySignerAddresses).toHaveLength(1);
      expect(txn.feePayerAddress?.toString()).toBe(AccountAddress.ZERO.toString());
    });
  });

  describe("generateTransactionPayload (script)", () => {
    it("builds a script payload from bytecode", async () => {
      const payload = await generateTransactionPayload({
        bytecode: "0x00",
        typeArguments: [],
        functionArguments: [],
      });

      expect(payload).toBeInstanceOf(TransactionPayloadScript);
    });

    it("converts plain script arguments from the bytecode ABI", async () => {
      const payload = await generateTransactionPayload({
        bytecode: COIN_TRANSFER_SCRIPT,
        typeArguments: ["0x1::aptos_coin::AptosCoin"],
        functionArguments: [627, "0x1"],
      });

      expect(payload).toBeInstanceOf(TransactionPayloadScript);
      expect(payload.script.args[0]).toEqual(new U64(627));
      expect(payload.script.args[1]).toEqual(AccountAddress.ONE);
    });

    it("preserves wrapper-only script arguments without parsing", async () => {
      const amount = new U64(627);
      const payload = await generateTransactionPayload({
        bytecode: "0x00",
        typeArguments: [],
        functionArguments: [amount],
      });
      expect(payload.script.args[0]).toBe(amount);
    });

    it("converts mixed plain and wrapper script arguments", async () => {
      const amount = new U64(627);
      const payload = await generateTransactionPayload({
        bytecode: COIN_TRANSFER_SCRIPT,
        typeArguments: ["0x1::aptos_coin::AptosCoin"],
        functionArguments: [amount, "0x1"],
      });
      expect(payload.script.args[0]).toBe(amount);
      expect(payload.script.args[1]).toEqual(AccountAddress.ONE);
    });

    it("serializes a plain empty vector<u64> with the Serialized variant", async () => {
      const payload = await generateTransactionPayload({
        bytecode: VECTOR_U64_SCRIPT,
        typeArguments: [],
        functionArguments: [[]],
      });

      const argumentSerializer = new Serializer();
      payload.script.args[0].serializeForScriptFunction(argumentSerializer);
      const argument = deserializeFromScriptArgument(new Deserializer(argumentSerializer.toUint8Array()));
      expect(argument).toBeInstanceOf(Serialized);

      const restored = TransactionPayload.deserialize(new Deserializer(payload.bcsToBytes()));
      expect(restored).toBeInstanceOf(TransactionPayloadScript);
      expect((restored as TransactionPayloadScript).script.args[0]).toBeInstanceOf(Serialized);
    });

    it.each([
      ["array", [1, 2], new Uint8Array([4, 2, 1, 2])],
      ["string", "hi", new Uint8Array([4, 2, 104, 105])],
      ["Uint8Array", new Uint8Array([3, 4]), new Uint8Array([4, 2, 3, 4])],
    ])("instantiates generic vector<u8> for the %s shorthand", async (_name, input, expectedBytes) => {
      const payload = await generateTransactionPayload({
        bytecode: GENERIC_VECTOR_SCRIPT,
        typeArguments: ["u8"],
        functionArguments: [input],
      });

      const { bytes, argument } = serializeScriptArgument(payload);
      expect(bytes).toEqual(expectedBytes);
      expect(argument).toBeInstanceOf(MoveVector);
      expect(argument).not.toBeInstanceOf(Serialized);
    });

    it("instantiates a generic vector with non-native elements as Serialized BCS bytes", async () => {
      const payload = await generateTransactionPayload({
        bytecode: GENERIC_VECTOR_SCRIPT,
        typeArguments: ["0x1::string::String"],
        functionArguments: [["a", "b"]],
      });

      const { bytes, argument } = serializeScriptArgument(payload);
      expect(bytes).toEqual(new Uint8Array([9, 5, 2, 1, 97, 1, 98]));
      expect(argument).toBeInstanceOf(Serialized);
    });

    it("directs plain custom script structs to Serialized BCS bytes", async () => {
      await expect(
        generateTransactionPayload({
          bytecode: customStructScript(),
          typeArguments: [],
          functionArguments: [{ field: 7 } as never],
        }),
      ).rejects.toThrow(
        "Script custom struct/enum arguments must be passed as Serialized containing the BCS-encoded bytes",
      );
    });

    it("validates parsed script argument counts", async () => {
      await expect(
        generateTransactionPayload({
          bytecode: COIN_TRANSFER_SCRIPT,
          typeArguments: [],
          functionArguments: [627, "0x1"],
        }),
      ).rejects.toThrow(/Type argument count mismatch/);

      await expect(
        generateTransactionPayload({
          bytecode: COIN_TRANSFER_SCRIPT,
          typeArguments: ["0x1::aptos_coin::AptosCoin"],
          functionArguments: [627],
        }),
      ).rejects.toThrow(/argument count mismatch/);
    });
  });

  describe("generateTransactionPayload (multisig script)", () => {
    it("wraps script bytecode in a multisig payload when multisigAddress is set", async () => {
      const payload = await generateTransactionPayload({
        bytecode: "0x00",
        typeArguments: [],
        functionArguments: [],
        multisigAddress: AccountAddress.A,
      });

      expect(payload).toBeInstanceOf(TransactionPayloadMultiSig);
    });

    it("converts plain arguments before wrapping a multisig script", async () => {
      const payload = await generateTransactionPayload({
        bytecode: COIN_TRANSFER_SCRIPT,
        typeArguments: ["0x1::aptos_coin::AptosCoin"],
        functionArguments: [627, "0x1"],
        multisigAddress: AccountAddress.A,
      });
      expect(payload).toBeInstanceOf(TransactionPayloadMultiSig);
      const script = payload.multiSig.transaction_payload?.transaction_payload;
      expect(script).toBeInstanceOf(Script);
      expect((script as Script).args[0]).toEqual(new U64(627));
    });
  });

  describe("generateTransactionPayloadWithABI", () => {
    const transferAbi: FunctionABI = {
      typeParameters: [],
      parameters: [new TypeTagAddress(), new TypeTagU64()],
    };

    it("throws when type argument count mismatches the ABI", () => {
      expect(() =>
        generateTransactionPayloadWithABI({
          function: "0x1::aptos_account::transfer",
          typeArguments: ["0x1::aptos_coin::AptosCoin"],
          functionArguments: [Account.generate().accountAddress, 1],
          abi: transferAbi,
        }),
      ).toThrow(/Type argument count mismatch, expected 0, received 1/);
    });

    it("builds a multisig entry-function payload when multisigAddress is provided", () => {
      const payload = generateTransactionPayloadWithABI({
        function: "0x1::aptos_account::transfer",
        typeArguments: [],
        functionArguments: [Account.generate().accountAddress, 1],
        abi: transferAbi,
        multisigAddress: AccountAddress.A,
      });

      expect(payload).toBeInstanceOf(TransactionPayloadMultiSig);
    });
  });

  describe("generateViewFunctionPayload", () => {
    beforeEach(() => clearMemoizeCache());

    it("fetches a view ABI and returns an EntryFunction", async () => {
      const mock = createMockClient();
      mock.enqueue({
        data: {
          abi: {
            address: "0x1",
            name: "chain_id",
            friends: [],
            exposed_functions: [
              {
                name: "get",
                visibility: "public",
                is_entry: false,
                is_view: true,
                generic_type_params: [],
                params: [],
                return: ["u8"],
              },
            ],
            structs: [],
          },
        },
      });

      const entry = await generateViewFunctionPayload({
        aptosConfig: mock.config,
        function: "0x1::chain_id::get",
      });

      expect(entry).toBeInstanceOf(EntryFunction);
    });
  });

  describe("generateViewFunctionPayloadWithABI", () => {
    const viewAbi: ViewFunctionABI = {
      typeParameters: [],
      parameters: [],
      returnTypes: [],
    };

    it("throws on type-argument and function-argument mismatches", () => {
      expect(() =>
        generateViewFunctionPayloadWithABI({
          function: "0x1::chain_id::get",
          typeArguments: ["0x1::aptos_coin::AptosCoin"],
          abi: viewAbi,
        }),
      ).toThrow(/Type argument count mismatch/);

      expect(() =>
        generateViewFunctionPayloadWithABI({
          function: "0x1::chain_id::get",
          typeArguments: [],
          functionArguments: [1],
          abi: viewAbi,
        }),
      ).toThrow(/Too many arguments/);
    });

    it("builds an EntryFunction for a zero-arg view ABI", () => {
      const entry = generateViewFunctionPayloadWithABI({
        function: "0x1::chain_id::get",
        typeArguments: [],
        abi: viewAbi,
      });
      expect(entry).toBeInstanceOf(EntryFunction);
    });
  });

  describe("generateRawTransaction — network lookups", () => {
    it("fetches gas price estimation when gasUnitPrice is omitted on non-local networks", async () => {
      const mock = createMockClient({ network: Network.TESTNET });
      mock.enqueue({ data: { gas_estimate: 77 } });
      mock.enqueue({ data: { sequence_number: "3", authentication_key: "0x1" } });

      const raw = await generateRawTransaction({
        aptosConfig: mock.config,
        sender: sender.accountAddress,
        payload: makeEntryPayload(),
        options: {},
      });

      expect(raw.gas_unit_price).toBe(77n);
    });

    it("uses sequence number 0 for sponsored transactions when the sender account is missing", async () => {
      const mock = createMockClient();
      mock.enqueue({
        status: 404,
        statusText: "Not Found",
        data: { message: "Account not found", error_code: "account_not_found", vm_error_code: null },
      });

      const raw = await generateRawTransaction({
        aptosConfig: mock.config,
        sender: sender.accountAddress,
        payload: makeEntryPayload(),
        feePayerAddress: AccountAddress.ZERO,
        options: { gasUnitPrice: 100 },
      });

      expect(raw.sequence_number).toBe(0n);
    });

    it.each([
      ["a network error", () => new Error("socket hang up")],
      ["a 500 response", null],
    ])("does not fall back to sequence number 0 for sponsored transactions on %s", async (_name, makeError) => {
      const mock = createMockClient();
      // The account exists with sequence number 57, but the lookup fails transiently.
      if (makeError) {
        mock.enqueueError(makeError());
      } else {
        mock.enqueue({ status: 500, statusText: "Internal Server Error", data: { message: "boom" } });
      }
      mock.setDefault({ data: { sequence_number: "57", authentication_key: "0x00" } });

      await expect(
        generateRawTransaction({
          aptosConfig: mock.config,
          sender: sender.accountAddress,
          payload: makeEntryPayload(),
          feePayerAddress: AccountAddress.ZERO,
          options: { gasUnitPrice: 100 },
        }),
      ).rejects.toThrow();
    });
  });

  describe("generateTransactionPayload (entry function via remote ABI)", () => {
    beforeEach(() => clearMemoizeCache());

    it("fetches ABI and builds an entry-function payload", async () => {
      const mock = createMockClient();
      mock.enqueue({
        data: {
          abi: {
            address: "0x1",
            name: "aptos_account",
            friends: [],
            exposed_functions: [
              {
                name: "transfer",
                visibility: "public",
                is_entry: true,
                is_view: false,
                generic_type_params: [],
                params: ["address", "u64"],
                return: [],
              },
            ],
            structs: [],
          },
        },
      });

      const payload = await generateTransactionPayload({
        aptosConfig: mock.config,
        function: "0x1::aptos_account::transfer",
        functionArguments: [Account.generate().accountAddress, 1],
        typeArguments: [],
      });

      expect(payload).toBeInstanceOf(TransactionPayloadEntryFunction);
    });
  });

  describe("generateSignedTransaction", () => {
    const simple = new SimpleTransaction(makeRaw());
    const sk = new Ed25519PrivateKey(new Uint8Array(32).fill(3));
    const edAuth = new AccountAuthenticatorEd25519(sk.publicKey(), sk.sign(new Uint8Array([2])));

    it("serializes a single-signer ed25519 transaction", () => {
      const bytes = generateSignedTransaction({ transaction: simple, senderAuthenticator: edAuth });
      expect(bytes).toBeInstanceOf(Uint8Array);
      expect(bytes.length).toBeGreaterThan(0);
    });

    it("throws when fee payer authenticator is missing", () => {
      const feePayerTxn = new SimpleTransaction(makeRaw(), AccountAddress.A);
      expect(() => generateSignedTransaction({ transaction: feePayerTxn, senderAuthenticator: edAuth })).toThrow(
        /Must provide a feePayerAuthenticator/,
      );
    });

    it("throws when multi-agent additional authenticators are missing", () => {
      const multi = new MultiAgentTransaction(makeRaw(), [AccountAddress.A]);
      expect(() => generateSignedTransaction({ transaction: multi, senderAuthenticator: edAuth })).toThrow(
        /Must provide a additionalSignersAuthenticators/,
      );
    });
  });

  describe("getAuthenticatorForSimulation + generateSignedTransactionForSimulation", () => {
    it("returns a no-op authenticator when public key is omitted", async () => {
      const auth = await getAuthenticatorForSimulation(undefined);
      expect(auth).toBeDefined();
    });

    it("builds signed bytes for a simple transaction simulation", async () => {
      const simple = new SimpleTransaction(makeRaw());
      const bytes = await generateSignedTransactionForSimulation({
        transaction: simple,
        signerPublicKey: sender.publicKey,
      });
      expect(bytes).toBeInstanceOf(Uint8Array);
      expect(bytes.length).toBeGreaterThan(0);
    });

    it("builds signed bytes for a fee-payer simple transaction without secondary signers", async () => {
      const feePayerTxn = new SimpleTransaction(makeRaw(), AccountAddress.A);
      const bytes = await generateSignedTransactionForSimulation({
        transaction: feePayerTxn,
        signerPublicKey: sender.publicKey,
        feePayerPublicKey: Account.generate().publicKey,
      });
      expect(bytes.length).toBeGreaterThan(0);
    });

    it("builds signed bytes for a fee-payer multi-agent simulation", async () => {
      const secondary = Account.generate().accountAddress;
      const multi = new MultiAgentTransaction(makeRaw(), [secondary], AccountAddress.A);
      const bytes = await generateSignedTransactionForSimulation({
        transaction: multi,
        signerPublicKey: sender.publicKey,
        feePayerPublicKey: Account.generate().publicKey,
        secondarySignersPublicKeys: [Account.generate().publicKey],
      });
      expect(bytes.length).toBeGreaterThan(0);
    });

    it("uses placeholder secondary authenticators when secondary signer keys are omitted", async () => {
      const secondary = Account.generate().accountAddress;
      const multi = new MultiAgentTransaction(makeRaw(), [secondary]);
      const bytes = await generateSignedTransactionForSimulation({
        transaction: multi,
        signerPublicKey: sender.publicKey,
      });
      expect(bytes.length).toBeGreaterThan(0);
    });

    it("wraps Secp256k1 and keyless public keys for simulation", async () => {
      const secp = new Secp256k1PrivateKey(new Uint8Array(32).fill(8));
      const secpAuth = await getAuthenticatorForSimulation(secp.publicKey());
      expect(secpAuth).toBeDefined();

      const keylessPk = new KeylessPublicKey(keylessTestObject.iss, keylessTestObject.idCommitment);
      const keylessAuth = await getAuthenticatorForSimulation(keylessPk);
      expect(keylessAuth).toBeDefined();
    });

    it("builds a multi-key simulation authenticator with mixed key types", async () => {
      const ed = Account.generate();
      const keylessPk = new AnyPublicKey(new KeylessPublicKey(keylessTestObject.iss, keylessTestObject.idCommitment));
      const slhPk = new AnyPublicKey(
        new SlhDsaSha2128sPublicKey(new Uint8Array(SlhDsaSha2128sPublicKey.LENGTH).fill(3)),
      );
      const mlDsaPk = new AnyPublicKey(new MlDsa44PublicKey(new Uint8Array(MlDsa44PublicKey.LENGTH).fill(4)));
      const mk = new MultiKey({
        publicKeys: [ed.publicKey, keylessPk, slhPk, mlDsaPk],
        signaturesRequired: 4,
      });
      const auth = await getAuthenticatorForSimulation(mk);
      expect(auth).toBeInstanceOf(AccountAuthenticatorMultiKey);
      const multiKeyAuth = auth as AccountAuthenticatorMultiKey;
      expect(multiKeyAuth.signatures.signatures).toHaveLength(4);
      expect(multiKeyAuth.signatures.signatures[0].signature).toBeInstanceOf(Ed25519Signature);
      expect(multiKeyAuth.signatures.signatures[2].signature).toBeInstanceOf(SlhDsaSha2128sSignature);
      expect(multiKeyAuth.signatures.signatures[2].signature.toUint8Array()).toHaveLength(
        SlhDsaSha2128sSignature.LENGTH,
      );
      expect(multiKeyAuth.signatures.signatures[3].signature).toBeInstanceOf(MlDsa44Signature);
      expect(multiKeyAuth.signatures.signatures[3].signature.toUint8Array()).toHaveLength(MlDsa44Signature.LENGTH);
    });

    it("emits only signaturesRequired dummy signatures for M-of-N ML-DSA-44 MultiKey simulation (2-of-20)", async () => {
      const publicKeys = Array.from({ length: 20 }, (_, i) => {
        const bytes = new Uint8Array(MlDsa44PublicKey.LENGTH);
        bytes[0] = i + 1;
        return new AnyPublicKey(new MlDsa44PublicKey(bytes));
      });
      const mk = new MultiKey({ publicKeys, signaturesRequired: 2 });

      const auth = await getAuthenticatorForSimulation(mk);
      expect(auth).toBeInstanceOf(AccountAuthenticatorMultiKey);
      const multiKeyAuth = auth as AccountAuthenticatorMultiKey;
      expect(multiKeyAuth.signatures.signatures).toHaveLength(2);
      expect(multiKeyAuth.signatures.bitMapToSignerIndices()).toEqual([0, 1]);
      expect(multiKeyAuth.signatures.bitmap).toEqual(mk.createBitmap({ bits: [0, 1] }));
      for (const sig of multiKeyAuth.signatures.signatures) {
        expect(sig.signature).toBeInstanceOf(MlDsa44Signature);
        expect(sig.signature.toUint8Array()).toHaveLength(MlDsa44Signature.LENGTH);
      }

      const simple = new SimpleTransaction(makeRaw());
      const simulatedBytes = await generateSignedTransactionForSimulation({
        transaction: simple,
        signerPublicKey: mk,
      });
      const signedAuth = new AccountAuthenticatorMultiKey(
        mk,
        new MultiKeySignature({
          signatures: [
            new AnySignature(new MlDsa44Signature(new Uint8Array(MlDsa44Signature.LENGTH).fill(0x11))),
            new AnySignature(new MlDsa44Signature(new Uint8Array(MlDsa44Signature.LENGTH).fill(0x22))),
          ],
          bitmap: mk.createBitmap({ bits: [0, 1] }),
        }),
      );
      const signedBytes = generateSignedTransaction({
        transaction: simple,
        senderAuthenticator: signedAuth,
      });
      expect(simulatedBytes.length).toBe(signedBytes.length);
      expect(simulatedBytes.length).toBeLessThanOrEqual(65_536);
    });

    it("selects smallest simulation signatures in ascending index order for mixed [SLH-DSA, ML-DSA-44] MultiKey", async () => {
      const slhPk = new AnyPublicKey(
        new SlhDsaSha2128sPublicKey(new Uint8Array(SlhDsaSha2128sPublicKey.LENGTH).fill(3)),
      );
      const mlDsaPk = new AnyPublicKey(new MlDsa44PublicKey(new Uint8Array(MlDsa44PublicKey.LENGTH).fill(4)));
      const ed = Account.generate();

      // 1-of-2 [SLH-DSA, ML-DSA-44]: must pick index 1 (ML-DSA-44, 2,420B) over index 0 (SLH-DSA, 7,856B)
      const mkPq = new MultiKey({ publicKeys: [slhPk, mlDsaPk], signaturesRequired: 1 });
      const authPq = (await getAuthenticatorForSimulation(mkPq)) as AccountAuthenticatorMultiKey;
      expect(authPq).toBeInstanceOf(AccountAuthenticatorMultiKey);
      expect(authPq.signatures.signatures).toHaveLength(1);
      expect(authPq.signatures.bitMapToSignerIndices()).toEqual([1]);
      expect(authPq.signatures.bitmap).toEqual(mkPq.createBitmap({ bits: [1] }));
      expect(authPq.signatures.signatures[0].signature).toBeInstanceOf(MlDsa44Signature);
      expect(authPq.signatures.signatures[0].signature.toUint8Array()).toHaveLength(MlDsa44Signature.LENGTH);

      // 2-of-3 [SLH-DSA, ML-DSA-44, Ed25519]: must pick indices [1, 2] sorted ascending (ML-DSA-44 then Ed25519)
      const mkMixed = new MultiKey({ publicKeys: [slhPk, mlDsaPk, ed.publicKey], signaturesRequired: 2 });
      const authMixed = (await getAuthenticatorForSimulation(mkMixed)) as AccountAuthenticatorMultiKey;
      expect(authMixed).toBeInstanceOf(AccountAuthenticatorMultiKey);
      expect(authMixed.signatures.signatures).toHaveLength(2);
      expect(authMixed.signatures.bitMapToSignerIndices()).toEqual([1, 2]);
      expect(authMixed.signatures.bitmap).toEqual(mkMixed.createBitmap({ bits: [1, 2] }));
      expect(authMixed.signatures.signatures[0].signature).toBeInstanceOf(MlDsa44Signature);
      expect(authMixed.signatures.signatures[1].signature).toBeInstanceOf(Ed25519Signature);
    });

    it("uses a 2,420-byte ML-DSA-44 placeholder signature for AnyPublicKey and bare MlDsa44PublicKey", async () => {
      const bareMlDsaPublicKey = new MlDsa44PublicKey(new Uint8Array(MlDsa44PublicKey.LENGTH).fill(7));
      const anyMlDsaPublicKey = new AnyPublicKey(bareMlDsaPublicKey);

      expect(Ed25519PublicKey.isInstance(bareMlDsaPublicKey)).toBe(false);

      const authFromAny = await getAuthenticatorForSimulation(anyMlDsaPublicKey);
      expect(authFromAny).toBeInstanceOf(AccountAuthenticatorSingleKey);
      const singleFromAny = authFromAny as AccountAuthenticatorSingleKey;
      expect(singleFromAny.public_key.variant).toBe(AnyPublicKeyVariant.MlDsa44);
      expect(singleFromAny.signature.signature).toBeInstanceOf(MlDsa44Signature);
      expect(singleFromAny.signature.signature.toUint8Array()).toHaveLength(MlDsa44Signature.LENGTH);

      const authFromBare = await getAuthenticatorForSimulation(bareMlDsaPublicKey);
      expect(authFromBare).toBeInstanceOf(AccountAuthenticatorSingleKey);
      expect(authFromBare.bcsToBytes()).toEqual(authFromAny.bcsToBytes());

      // Serialized simulated SignedTransaction matches the exact byte size of an ML-DSA-44 SignedTransaction
      const simple = new SimpleTransaction(makeRaw());
      const simulatedBytes = await generateSignedTransactionForSimulation({
        transaction: simple,
        signerPublicKey: anyMlDsaPublicKey,
      });
      const signedAuth = new AccountAuthenticatorSingleKey(
        anyMlDsaPublicKey,
        new AnySignature(new MlDsa44Signature(new Uint8Array(MlDsa44Signature.LENGTH).fill(0xab))),
      );
      const signedBytes = generateSignedTransaction({
        transaction: simple,
        senderAuthenticator: signedAuth,
      });
      expect(simulatedBytes.length).toBe(signedBytes.length);
    });

    it("uses a 7,856-byte SLH-DSA placeholder signature for AnyPublicKey and bare SlhDsaSha2128sPublicKey", async () => {
      const bareSlhPublicKey = new SlhDsaSha2128sPublicKey(new Uint8Array(SlhDsaSha2128sPublicKey.LENGTH).fill(7));
      const anySlhPublicKey = new AnyPublicKey(bareSlhPublicKey);

      // Bare SLH-DSA public key must not be misclassified as Ed25519, while Ed25519 (with or without keyType: "ed25519") still matches
      expect(Ed25519PublicKey.isInstance(bareSlhPublicKey)).toBe(false);
      const edPublicKey = Ed25519PrivateKey.generate().publicKey();
      expect(Ed25519PublicKey.isInstance(edPublicKey)).toBe(true);
      expect(Ed25519PublicKey.isInstance(Object.assign(Object.create(edPublicKey), { keyType: "ed25519" }))).toBe(true);

      const authFromAny = await getAuthenticatorForSimulation(anySlhPublicKey);
      expect(authFromAny).toBeInstanceOf(AccountAuthenticatorSingleKey);
      const singleFromAny = authFromAny as AccountAuthenticatorSingleKey;
      expect(singleFromAny.public_key.variant).toBe(AnyPublicKeyVariant.SlhDsaSha2_128s);
      expect(singleFromAny.signature.signature).toBeInstanceOf(SlhDsaSha2128sSignature);
      expect(singleFromAny.signature.signature.toUint8Array()).toHaveLength(SlhDsaSha2128sSignature.LENGTH);

      const authFromBare = await getAuthenticatorForSimulation(bareSlhPublicKey);
      expect(authFromBare).toBeInstanceOf(AccountAuthenticatorSingleKey);
      expect(authFromBare.bcsToBytes()).toEqual(authFromAny.bcsToBytes());

      // Serialized simulated SignedTransaction matches the exact byte size of an SLH-DSA SignedTransaction
      const simple = new SimpleTransaction(makeRaw());
      const simulatedBytes = await generateSignedTransactionForSimulation({
        transaction: simple,
        signerPublicKey: anySlhPublicKey,
      });
      const signedAuth = new AccountAuthenticatorSingleKey(
        anySlhPublicKey,
        new AnySignature(new SlhDsaSha2128sSignature(new Uint8Array(SlhDsaSha2128sSignature.LENGTH).fill(0xab))),
      );
      const signedBytes = generateSignedTransaction({
        transaction: simple,
        senderAuthenticator: signedAuth,
      });
      expect(simulatedBytes.length).toBe(signedBytes.length);
    });

    it("throws for unsupported public key types in simulation", async () => {
      class FakePublicKey {
        toUint8Array() {
          return new Uint8Array(32);
        }
      }
      await expect(getAuthenticatorForSimulation(new FakePublicKey() as never)).rejects.toThrow(
        /Unsupported PublicKey used for simulations/,
      );
    });

    it("serializes a no-account-authenticator simple simulation", async () => {
      const simple = new SimpleTransaction(makeRaw());
      const bytes = await generateSignedTransactionForSimulation({
        transaction: simple,
        signerPublicKey: undefined,
      });
      expect(bytes.length).toBeGreaterThan(0);
    });
  });

  describe("generateSignedTransaction — success paths", () => {
    const simple = new SimpleTransaction(makeRaw());
    const sk = new Ed25519PrivateKey(new Uint8Array(32).fill(3));
    const edAuth = new AccountAuthenticatorEd25519(sk.publicKey(), sk.sign(new Uint8Array([2])));

    it("serializes a fee-payer transaction when feePayerAuthenticator is supplied", () => {
      const feePayerTxn = new SimpleTransaction(makeRaw(), AccountAddress.A);
      const feePayerSk = new Ed25519PrivateKey(new Uint8Array(32).fill(4));
      const feePayerAuth = new AccountAuthenticatorEd25519(
        feePayerSk.publicKey(),
        feePayerSk.sign(new Uint8Array([3])),
      );

      const bytes = generateSignedTransaction({
        transaction: feePayerTxn,
        senderAuthenticator: edAuth,
        feePayerAuthenticator: feePayerAuth,
      });
      expect(bytes.length).toBeGreaterThan(0);
    });

    it("serializes a multi-agent transaction when additional authenticators are supplied", () => {
      const multi = new MultiAgentTransaction(makeRaw(), [AccountAddress.A]);
      const secondarySk = new Ed25519PrivateKey(new Uint8Array(32).fill(5));
      const secondaryAuth = new AccountAuthenticatorEd25519(
        secondarySk.publicKey(),
        secondarySk.sign(new Uint8Array([4])),
      );

      const bytes = generateSignedTransaction({
        transaction: multi,
        senderAuthenticator: edAuth,
        additionalSignersAuthenticators: [secondaryAuth],
      });
      expect(bytes.length).toBeGreaterThan(0);
    });

    it("serializes legacy multi-ed25519 and single-key sender authenticators", () => {
      const k1 = new Ed25519PrivateKey(new Uint8Array(32).fill(10));
      const k2 = new Ed25519PrivateKey(new Uint8Array(32).fill(11));
      const multiPub = new MultiEd25519PublicKey({
        publicKeys: [k1.publicKey(), k2.publicKey()],
        threshold: 2,
      });
      const msg = new Uint8Array([9]);
      const multiAuth = new AccountAuthenticatorMultiEd25519(
        multiPub,
        new MultiEd25519Signature({ signatures: [k1.sign(msg), k2.sign(msg)], bitmap: [0, 1] }),
      );

      const multiBytes = generateSignedTransaction({
        transaction: simple,
        senderAuthenticator: multiAuth,
      });
      expect(multiBytes.length).toBeGreaterThan(0);

      const secp = new Secp256k1PrivateKey(new Uint8Array(32).fill(12));
      const anyPk = new AnyPublicKey(secp.publicKey(), AnyPublicKeyVariant.Secp256k1);
      const singleKeyAuth = new AccountAuthenticatorSingleKey(anyPk, new AnySignature(secp.sign(msg)));
      const singleKeyBytes = generateSignedTransaction({
        transaction: simple,
        senderAuthenticator: singleKeyAuth,
      });
      expect(singleKeyBytes.length).toBeGreaterThan(0);
    });
  });
});
