// Copyright © Aptos Foundation
// SPDX-License-Identifier: Apache-2.0

import {
  AptosConfig,
  checkOrConvertArgument,
  checkOrConvertArgumentWithABI,
  Ed25519PrivateKey,
  Hex,
  MoveVector,
  MultiEd25519PublicKey,
  Network,
  parseTypeTag,
  U64,
  U8,
} from "../../src/index.js";
import {
  generateSignedTransactionForSimulation,
  getAuthenticatorForSimulation,
} from "../../src/transactions/transactionBuilder/transactionBuilder.js";
import { TransactionAuthenticatorMultiEd25519 } from "../../src/transactions/authenticator/transaction.js";
import {
  AccountAddress,
  ChainId,
  Deserializer,
  EntryFunction,
  Identifier,
  ModuleId,
  RawTransaction,
  SignedTransaction,
  SimpleTransaction,
  TransactionPayloadEntryFunction,
} from "../../src/index.js";
import { AccountAuthenticatorMultiEd25519 } from "../../src/transactions/authenticator/account.js";
import { parseJsonArgument } from "../../src/transactions/transactionBuilder/helpers.js";
import { StructEnumArgumentParser } from "../../src/transactions/transactionBuilder/structEnumParser.js";

const config = new AptosConfig({ network: Network.LOCAL });

const toHex = (arg: { bcsToBytes(): Uint8Array }) => Hex.fromHexInput(arg.bcsToBytes()).toString();

// Run every case through both the sync and async conversion paths.
const convert = {
  sync: async (arg: any, type: string, typeArgs: string[] = []) =>
    checkOrConvertArgument(
      arg,
      parseTypeTag(type, { allowGenerics: true }),
      0,
      typeArgs.map((t) => parseTypeTag(t)),
    ),
  async: async (arg: any, type: string, typeArgs: string[] = []) =>
    checkOrConvertArgumentWithABI(
      arg,
      parseTypeTag(type, { allowGenerics: true }),
      0,
      typeArgs.map((t) => parseTypeTag(t)),
      config,
    ),
};

describe.each(Object.entries(convert))("argument conversion (%s)", (_name, conv) => {
  describe("integer strings", () => {
    it.each(["12abc", "1e3", "1.5", "-0x5", "", " ", "abc"])("rejects %j for narrow integer types", async (value) => {
      for (const type of ["u8", "u16", "u32", "i8", "i16", "i32"]) {
        await expect(conv(value, type)).rejects.toThrow();
      }
    });

    it.each(["", " ", "12abc", "1e3", "1.5"])("rejects %j for wide integer types", async (value) => {
      for (const type of ["u64", "u128", "u256", "i64", "i128", "i256"]) {
        await expect(conv(value, type)).rejects.toThrow();
      }
    });

    it("parses hex strings the same way for every width", async () => {
      expect(toHex(await conv("0x10", "u8"))).toEqual(toHex(new U8(16)));
      expect(toHex(await conv("0x10", "u64"))).toEqual(toHex(new U64(16)));
    });

    it("rejects values too large to represent with a range error", async () => {
      const huge = "9".repeat(400);
      for (const type of ["u8", "u16", "u32", "i8", "i16", "i32"]) {
        await expect(conv(huge, type)).rejects.toThrow(/out of range/);
        await expect(conv(`-${huge}`, type)).rejects.toThrow(/out of range/);
        await expect(conv("18446744073709551616", type)).rejects.toThrow(/out of range/);
      }
    });

    it("still parses decimal strings", async () => {
      expect(toHex(await conv("255", "u8"))).toEqual(toHex(new U8(255)));
      expect(toHex(await conv("-128", "i8"))).toEqual("0x80");
      expect(toHex(await conv("18446744073709551615", "u64"))).toEqual(toHex(new U64(18446744073709551615n)));
    });
  });

  describe("JSON-encoded vectors", () => {
    it("keeps precision for integers above 2^53", async () => {
      const result = await conv("[9007199254740993, 1]", "vector<u64>");
      expect(toHex(result)).toEqual(toHex(MoveVector.U64([9007199254740993n, 1n])));
    });

    it("still parses small integers and strings", async () => {
      expect(toHex(await conv("[1, 2]", "vector<u64>"))).toEqual(toHex(MoveVector.U64([1, 2])));
      expect(toHex(await conv('["a]9007199254740993", "b"]', "vector<0x1::string::String>"))).toEqual(
        toHex(MoveVector.MoveString(["a]9007199254740993", "b"])),
      );
    });

    it("does not turn unsafe integer JSON literals into strings for string/bytes vectors", async () => {
      await expect(conv("[9007199254740993]", "vector<0x1::string::String>")).rejects.toThrow(/Type mismatch/);
      await expect(conv("[9007199254740993]", "vector<vector<u8>>")).rejects.toThrow(/Type mismatch/);
    });
  });

  describe("pre-encoded arguments for generic parameters", () => {
    it("accepts a BCS value for T", async () => {
      const arg = new U64(5);
      expect(await conv(arg, "T0", ["u64"])).toBe(arg);
    });

    it("accepts a BCS vector for vector<T>", async () => {
      const arg = MoveVector.U64([5]);
      expect(await conv(arg, "vector<T0>", ["u64"])).toBe(arg);
    });

    it("rejects a BCS value that does not match the type argument", async () => {
      await expect(conv(new U8(5), "T0", ["u64"])).rejects.toThrow(/Type mismatch/);
      await expect(conv(MoveVector.U8([5]), "vector<T0>", ["u64"])).rejects.toThrow(/Type mismatch/);
    });

    it("rejects an out-of-range generic index", async () => {
      await expect(conv(new U64(5), "T1", ["u64"])).rejects.toThrow(/invalid/);
    });
  });
});

describe("parseJsonArgument", () => {
  it("turns unsafe integer literals into bigints and leaves everything else alone", () => {
    expect(
      parseJsonArgument(
        '[9007199254740993, -9007199254740993, 5, 1.5, "9007199254740993\\"", true, {"k": 9007199254740995}]',
      ),
    ).toEqual([9007199254740993n, -9007199254740993n, 5, 1.5, '9007199254740993"', true, { k: 9007199254740995n }]);
  });

  it("rejects invalid JSON syntax even when it contains large numbers", () => {
    expect(() => parseJsonArgument("[09007199254740993]")).toThrow(SyntaxError);
    expect(() => parseJsonArgument("{9007199254740993: 1}")).toThrow(SyntaxError);
  });
});

describe("StructEnumArgumentParser integer parsing", () => {
  const parser = new StructEnumArgumentParser(config) as any;
  const encode = (type: string, value: any) => parser.encodeValueByType(parseTypeTag(type), value, 0);

  it("rejects partially numeric strings instead of truncating them", async () => {
    for (const value of ["12abc", "1e3", "-0x5", ""]) {
      await expect(encode("u8", value)).rejects.toThrow(/Invalid u8 value/);
      await expect(encode("u64", value)).rejects.toThrow(/Invalid u64 value/);
    }
  });

  it("rejects values too large to represent with a range error", async () => {
    for (const type of ["u8", "u16", "u32", "i8", "i16", "i32"]) {
      await expect(encode(type, "9".repeat(400))).rejects.toThrow(/out of range/);
      await expect(encode(type, "4294967296")).rejects.toThrow(/out of range/);
    }
  });

  it("parses hex strings the same way for every width", async () => {
    expect(await encode("u8", "0x10")).toEqual(new U8(16).bcsToBytes());
    expect(await encode("u64", "0x10")).toEqual(new U64(16).bcsToBytes());
  });
});

describe("simulation with a MultiEd25519 signer", () => {
  const publicKeys = [1, 2, 3].map((i) => new Ed25519PrivateKey(`0x${`0${i}`.repeat(32)}`).publicKey());
  const publicKey = new MultiEd25519PublicKey({ publicKeys, threshold: 2 });

  it("builds a simulation authenticator", async () => {
    const authenticator = await getAuthenticatorForSimulation(publicKey);
    expect(authenticator).toBeInstanceOf(AccountAuthenticatorMultiEd25519);
    const { signature } = authenticator as AccountAuthenticatorMultiEd25519;
    expect(signature.signatures).toHaveLength(2);
    expect(signature.bitmap).toEqual(new Uint8Array([0b11000000, 0, 0, 0]));
  });

  it("builds a single-sender simulation transaction", async () => {
    const entry = new EntryFunction(new ModuleId(AccountAddress.ONE, new Identifier("m")), new Identifier("f"), [], []);
    const rawTransaction = new RawTransaction(
      publicKey.authKey().derivedAddress(),
      0n,
      new TransactionPayloadEntryFunction(entry),
      1000n,
      100n,
      999999n,
      new ChainId(4),
    );
    const bytes = await generateSignedTransactionForSimulation({
      transaction: new SimpleTransaction(rawTransaction),
      signerPublicKey: publicKey,
    });
    const signed = SignedTransaction.deserialize(new Deserializer(bytes));
    expect(signed.authenticator).toBeInstanceOf(TransactionAuthenticatorMultiEd25519);
  });
});
