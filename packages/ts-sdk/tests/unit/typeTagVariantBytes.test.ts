// Copyright © Aptos Foundation
// SPDX-License-Identifier: Apache-2.0

import {
  AccountAddress,
  Deserializer,
  EntryFunction,
  Hex,
  parseTypeTag,
  ScriptTransactionArgumentVariants,
  Serializer,
  TypeTag,
  TypeTagI8,
  TypeTagI16,
  TypeTagI32,
  TypeTagI64,
  TypeTagI128,
  TypeTagI256,
  TypeTagVariants,
} from "../../src/index.js";

/**
 * Golden BCS variant indices for `TypeTag`, taken from aptos-core
 * `third_party/move/move-core/types/src/language_storage.rs` (`enum TypeTag`):
 *
 *   0 Bool, 1 U8, 2 U64, 3 U128, 4 Address, 5 Signer, 6 Vector, 7 Struct,
 *   8 U16, 9 U32, 10 U256, 11 Function, 12 I8, 13 I16, 14 I32, 15 I64, 16 I128, 17 I256
 *
 * These are hardcoded on purpose (rather than read from `TypeTagVariants`) so that a
 * wrong enum value cannot make the test agree with itself.
 */
const SIGNED_INT_TYPE_TAGS = [
  { str: "i8", byte: 12, cls: TypeTagI8 },
  { str: "i16", byte: 13, cls: TypeTagI16 },
  { str: "i32", byte: 14, cls: TypeTagI32 },
  { str: "i64", byte: 15, cls: TypeTagI64 },
  { str: "i128", byte: 16, cls: TypeTagI128 },
  { str: "i256", byte: 17, cls: TypeTagI256 },
] as const;

describe("TypeTag variant bytes match aptos-core", () => {
  test("TypeTagVariants enum values match the Rust TypeTag enum", () => {
    expect(TypeTagVariants.U256).toBe(10);
    expect(TypeTagVariants.Function).toBe(11);
    expect(TypeTagVariants.I8).toBe(12);
    expect(TypeTagVariants.I16).toBe(13);
    expect(TypeTagVariants.I32).toBe(14);
    expect(TypeTagVariants.I64).toBe(15);
    expect(TypeTagVariants.I128).toBe(16);
    expect(TypeTagVariants.I256).toBe(17);
  });

  test.each(SIGNED_INT_TYPE_TAGS)("$str serializes to variant byte $byte", ({ str, byte, cls }) => {
    expect(parseTypeTag(str).bcsToBytes()).toEqual(new Uint8Array([byte]));
    expect(new cls().bcsToBytes()).toEqual(new Uint8Array([byte]));
  });

  test.each(SIGNED_INT_TYPE_TAGS)("variant byte $byte deserializes to $str", ({ str, byte, cls }) => {
    const tag = TypeTag.deserialize(new Deserializer(new Uint8Array([byte])));
    expect(tag).toBeInstanceOf(cls);
    expect(tag.toString()).toBe(str);
  });

  test("signed ints nested in vector and struct type args use the correct bytes", () => {
    // vector<i16> => Vector(6) + I16(13)
    expect(parseTypeTag("vector<i16>").bcsToBytes()).toEqual(new Uint8Array([6, 13]));
    const struct = parseTypeTag("0x1::m::S<i256>");
    const bytes = struct.bcsToBytes();
    // Struct(7) + 32-byte address + "m" + "S" + vec len 1 + I256(17)
    expect(bytes[0]).toBe(7);
    expect(bytes.slice(bytes.length - 2)).toEqual(new Uint8Array([1, 17]));
    expect(TypeTag.deserialize(new Deserializer(bytes)).toString()).toBe("0x1::m::S<i256>");
  });

  test("variant 11 (Function) is rejected with a clear error instead of being read as i8", () => {
    expect(() => TypeTag.deserialize(new Deserializer(new Uint8Array([11])))).toThrow(
      /Function type tags .* are not supported/,
    );
  });

  test("unknown variant 18 is still rejected", () => {
    expect(() => TypeTag.deserialize(new Deserializer(new Uint8Array([18])))).toThrow(
      "Unknown variant index for TypeTag: 18",
    );
  });

  test("EntryFunction with an i16 type argument encodes the I16 type tag as 13", () => {
    const entryFunction = EntryFunction.build("0x1::m", "f", [parseTypeTag("i16")], []);
    const serializer = new Serializer();
    entryFunction.serialize(serializer);
    const expected =
      // ModuleId: address 0x1, name "m"
      `0x${"00".repeat(31)}01` +
      "016d" +
      // function name "f"
      "0166" +
      // type args: len 1, I16
      "010d" +
      // args: len 0
      "00";
    expect(Hex.fromHexInput(serializer.toUint8Array()).toString()).toBe(expected);

    const roundTripped = EntryFunction.deserialize(new Deserializer(serializer.toUint8Array()));
    expect(roundTripped.module_name.address.equals(AccountAddress.ONE)).toBe(true);
    expect(roundTripped.type_args.map((t) => t.toString())).toEqual(["i16"]);
  });

  test("ScriptTransactionArgumentVariants keep the Rust TransactionArgument numbering", () => {
    // aptos-core third_party/move/move-core/types/src/transaction_argument.rs (enum TransactionArgument)
    expect(ScriptTransactionArgumentVariants.Serialized).toBe(9);
    expect(ScriptTransactionArgumentVariants.I8).toBe(10);
    expect(ScriptTransactionArgumentVariants.I16).toBe(11);
    expect(ScriptTransactionArgumentVariants.I32).toBe(12);
    expect(ScriptTransactionArgumentVariants.I64).toBe(13);
    expect(ScriptTransactionArgumentVariants.I128).toBe(14);
    expect(ScriptTransactionArgumentVariants.I256).toBe(15);
  });
});
