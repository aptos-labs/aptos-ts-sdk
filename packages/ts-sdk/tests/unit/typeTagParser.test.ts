// Copyright © Aptos Foundation
// SPDX-License-Identifier: Apache-2.0

import {
  AccountAddress,
  objectStructTag,
  optionStructTag,
  parseTypeTag,
  stringStructTag,
  StructTag,
  TypeTag,
  TypeTagAddress,
  TypeTagBool,
  TypeTagGeneric,
  TypeTagSigner,
  TypeTagStruct,
  TypeTagU128,
  TypeTagU16,
  TypeTagU256,
  TypeTagU32,
  TypeTagU64,
  TypeTagU8,
  TypeTagI8,
  TypeTagI16,
  TypeTagI32,
  TypeTagI64,
  TypeTagI128,
  TypeTagI256,
  TypeTagVector,
  TypeTagParserError,
  TypeTagParserErrorType,
  TypeTagReference,
  aptosCoinStructTag,
  Identifier,
  APTOS_COIN,
} from "../../src/index.js";

const TAG_STRUCT_NAME = "0x1::tag::Tag";

const MODULE_NAME = new Identifier("tag");
const STRUCT_NAME = new Identifier("Tag");

const structTagType = (typeTags?: Array<TypeTag>) =>
  new TypeTagStruct(new StructTag(AccountAddress.ONE, MODULE_NAME, STRUCT_NAME, typeTags ?? []));

const typeTagParserError = (str: string, errorType: TypeTagParserErrorType, subStr?: string) => {
  expect(() => parseTypeTag(str)).toThrow(new TypeTagParserError(subStr ?? str, errorType));
};

/**
 * These types are primitives, and we ignore casing on them
 */
const primitives = [
  { str: "signer", type: new TypeTagSigner() },
  { str: "address", type: new TypeTagAddress() },
  { str: "bool", type: new TypeTagBool() },
  { str: "u8", type: new TypeTagU8() },
  { str: "u16", type: new TypeTagU16() },
  { str: "u32", type: new TypeTagU32() },
  { str: "u64", type: new TypeTagU64() },
  { str: "u128", type: new TypeTagU128() },
  { str: "u256", type: new TypeTagU256() },
  { str: "i8", type: new TypeTagI8() },
  { str: "i16", type: new TypeTagI16() },
  { str: "i32", type: new TypeTagI32() },
  { str: "i64", type: new TypeTagI64() },
  { str: "i128", type: new TypeTagI128() },
  { str: "i256", type: new TypeTagI256() },
];

/**
 * Known struct types without inner arguments
 */
const structTypes = [
  { str: "0x1::string::String", type: new TypeTagStruct(stringStructTag()) },
  { str: APTOS_COIN, type: new TypeTagStruct(aptosCoinStructTag()) },
  { str: "0x1::option::Option<u8>", type: new TypeTagStruct(optionStructTag(new TypeTagU8())) },
  { str: "0x1::object::Object<u8>", type: new TypeTagStruct(objectStructTag(new TypeTagU8())) },
  { str: TAG_STRUCT_NAME, type: structTagType() },
  { str: `${TAG_STRUCT_NAME}<u8>`, type: structTagType([new TypeTagU8()]) },
  { str: `${TAG_STRUCT_NAME}<u8, u8>`, type: structTagType([new TypeTagU8(), new TypeTagU8()]) },
  { str: `${TAG_STRUCT_NAME}<u64, u8>`, type: structTagType([new TypeTagU64(), new TypeTagU8()]) },
  {
    str: `${TAG_STRUCT_NAME}<${TAG_STRUCT_NAME}<u8>, u8>`,
    type: structTagType([structTagType([new TypeTagU8()]), new TypeTagU8()]),
  },
  {
    str: `${TAG_STRUCT_NAME}<u8, ${TAG_STRUCT_NAME}<u8>>`,
    type: structTagType([new TypeTagU8(), structTagType([new TypeTagU8()])]),
  },
];

/**
 * Some examples with generics
 */
const generics = [
  { str: "T0", type: new TypeTagGeneric(0) },
  { str: "T1", type: new TypeTagGeneric(1) },
  { str: "T1337", type: new TypeTagGeneric(1337) },
  { str: `${TAG_STRUCT_NAME}<T0>`, type: structTagType([new TypeTagGeneric(0)]) },
  { str: `${TAG_STRUCT_NAME}<T0, T1>`, type: structTagType([new TypeTagGeneric(0), new TypeTagGeneric(1)]) },
];

/**
 * These types have no inner types
 */
const combinedTypes = [...primitives, ...structTypes];
const combinedTypesWithGeneric = [...primitives, ...structTypes, ...generics];

describe("TypeTagParser", () => {
  test("invalid types", () => {
    // Missing 8
    typeTagParserError("8", TypeTagParserErrorType.InvalidTypeTag);

    // Addr isn't a type
    typeTagParserError("addr", TypeTagParserErrorType.InvalidTypeTag);

    // Standalone generic (with allow generics off)
    typeTagParserError("T1", TypeTagParserErrorType.UnexpectedGenericType);

    // Not enough colons
    typeTagParserError("0x1:tag::Tag", TypeTagParserErrorType.UnexpectedStructFormat);
    typeTagParserError("0x1::tag:Tag", TypeTagParserErrorType.UnexpectedStructFormat);

    // Invalid inner type
    typeTagParserError("0x1::tag::Tag<8>", TypeTagParserErrorType.InvalidTypeTag, "8");

    // Invalid address
    // TODO: We may want to consider a more friendly address message
    // TODO: Do we want to be specific on 0x input for address
    // expect(() => parseTypeTag("1::tag::Tag")).toThrow("Hex string must start with a leading 0x.");
    // expect(() => parseTypeTag("1::tag::Tag<u8>")).toThrow("Hex string must start with a leading 0x.");

    // Invalid spacing around type arguments
    typeTagParserError("0x1::tag::Tag <u8>", TypeTagParserErrorType.UnexpectedWhitespaceCharacter);

    // Invalid type argument combinations
    typeTagParserError("0x1::tag::Tag<<u8>", TypeTagParserErrorType.MissingTypeArgumentClose);
    typeTagParserError("0x1::tag::Tag<<u8 u8>", TypeTagParserErrorType.UnexpectedWhitespaceCharacter);
    typeTagParserError("0x1::tag::Tag<u8>>", TypeTagParserErrorType.UnexpectedTypeArgumentClose);

    // Comma separated arguments not in type arguments
    typeTagParserError("u8, u8", TypeTagParserErrorType.UnexpectedComma);
    typeTagParserError("u8,u8", TypeTagParserErrorType.UnexpectedComma);
    typeTagParserError("u8 ,u8", TypeTagParserErrorType.UnexpectedComma);
    typeTagParserError("0x1::tag::Tag<u8>,0x1::tag::Tag", TypeTagParserErrorType.UnexpectedComma);
    typeTagParserError("0x1::tag::Tag<u8>, 0x1::tag::Tag", TypeTagParserErrorType.UnexpectedComma);
    typeTagParserError("0x1::tag::Tag<u8> ,0x1::tag::Tag", TypeTagParserErrorType.UnexpectedComma);
    typeTagParserError("0x1::tag::Tag<u8> , 0x1::tag::Tag", TypeTagParserErrorType.UnexpectedComma);

    typeTagParserError("0x1::tag::Tag<u8<u8>>", TypeTagParserErrorType.UnexpectedPrimitiveTypeArguments, "u8");

    // Nothing but ',' or '>' may follow a closing '>'
    typeTagParserError("0x1::tag::Tag<u8><u8>", TypeTagParserErrorType.UnexpectedCharacterAfterTypeArguments);
    typeTagParserError("0x1<u8>::tag::Tag<u8>", TypeTagParserErrorType.UnexpectedCharacterAfterTypeArguments);
    typeTagParserError("0x1::tag<u8>::Tag<u8>", TypeTagParserErrorType.UnexpectedCharacterAfterTypeArguments);

    // Invalid type tags without arguments
    // TODO: Message could be clearer
    typeTagParserError("0x1::tag::Tag<>", TypeTagParserErrorType.TypeArgumentCountMismatch);
    typeTagParserError("0x1::tag::Tag<,>", TypeTagParserErrorType.MissingTypeArgument);
    typeTagParserError("0x1::tag::Tag<, >", TypeTagParserErrorType.MissingTypeArgument);
    typeTagParserError("0x1::tag::Tag< ,>", TypeTagParserErrorType.MissingTypeArgument);
    typeTagParserError("0x1::tag::Tag< , >", TypeTagParserErrorType.MissingTypeArgument);
    typeTagParserError("0x1::tag::Tag<u8,>", TypeTagParserErrorType.TypeArgumentCountMismatch);
    typeTagParserError("0x1::tag::Tag<0x1::tag::Tag<>>>", TypeTagParserErrorType.TypeArgumentCountMismatch);
    typeTagParserError("0x1::tag::Tag<0x1::tag::Tag<u8,>>>", TypeTagParserErrorType.TypeArgumentCountMismatch);
    typeTagParserError("0x1::tag::Tag<0x1::tag::Tag<,u8>>>", TypeTagParserErrorType.MissingTypeArgument);
    typeTagParserError("0x1::tag::Tag<,u8>", TypeTagParserErrorType.MissingTypeArgument);
  });

  test("invalid struct types", () => {
    expect(() => parseTypeTag("notAnAddress::tag::Tag<u8>")).toThrow(TypeTagParserErrorType.InvalidAddress);
    expect(() => parseTypeTag("0x1::not-a-module::Tag<u8>")).toThrow(TypeTagParserErrorType.InvalidModuleNameCharacter);
    expect(() => parseTypeTag("0x1::tag::Not-A-Name<u8>")).toThrow(TypeTagParserErrorType.InvalidStructNameCharacter);
  });

  test("standard types", () => {
    for (let i = 0; i < combinedTypes.length; i += 1) {
      const combinedType = combinedTypes[i];
      expect(parseTypeTag(combinedType.str)).toEqual(combinedType.type);
      expect(parseTypeTag(` ${combinedType.str}`)).toEqual(combinedType.type);
      expect(parseTypeTag(`${combinedType.str} `)).toEqual(combinedType.type);
      expect(parseTypeTag(` ${combinedType.str} `)).toEqual(combinedType.type);
    }
  });

  test("capitalized primitive types", () => {
    for (let i = 0; i < primitives.length; i += 1) {
      const primitive = primitives[i];
      expect(parseTypeTag(primitive.str.toUpperCase())).toEqual(primitive.type);
    }
  });

  test("reference types", () => {
    for (let i = 0; i < combinedTypes.length; i += 1) {
      const combinedType = combinedTypes[i];
      expect(parseTypeTag(`&${combinedType.str}`)).toEqual(new TypeTagReference(combinedType.type));
    }
  });

  test("generic types with allow generics on", () => {
    for (let i = 0; i < combinedTypesWithGeneric.length; i += 1) {
      const combinedType = combinedTypesWithGeneric[i];
      expect(parseTypeTag(combinedType.str, { allowGenerics: true })).toEqual(combinedType.type);
      expect(parseTypeTag(`&${combinedType.str}`, { allowGenerics: true })).toEqual(
        new TypeTagReference(combinedType.type),
      );
      expect(parseTypeTag(`vector<${combinedType.str}>`, { allowGenerics: true })).toEqual(
        new TypeTagVector(combinedType.type),
      );
      expect(parseTypeTag(`0x1::tag::Tag<${combinedType.str}, ${combinedType.str}>`, { allowGenerics: true })).toEqual(
        structTagType([combinedType.type, combinedType.type]),
      );
    }
  });

  test("vector", () => {
    for (let i = 0; i < combinedTypes.length; i += 1) {
      const combinedType = combinedTypes[i];
      expect(parseTypeTag(`vector<${combinedType.str}>`)).toEqual(new TypeTagVector(combinedType.type));
      expect(parseTypeTag(`vector< ${combinedType.str}>`)).toEqual(new TypeTagVector(combinedType.type));
      expect(parseTypeTag(`vector<${combinedType.str} >`)).toEqual(new TypeTagVector(combinedType.type));
      expect(parseTypeTag(`vector< ${combinedType.str} >`)).toEqual(new TypeTagVector(combinedType.type));
    }
  });

  test("nested vector", () => {
    for (let i = 0; i < combinedTypes.length; i += 1) {
      const combinedType = combinedTypes[i];
      expect(parseTypeTag(`vector<vector<${combinedType.str}>>`)).toEqual(
        new TypeTagVector(new TypeTagVector(combinedType.type)),
      );
    }
  });

  test("object", () => {
    // TODO: Do we block primitives from object type?  Technically it isn't possible
    for (let i = 0; i < structTypes.length; i += 1) {
      const structType = structTypes[i];
      expect(parseTypeTag(`0x1::object::Object<${structType.str}>`)).toEqual(
        new TypeTagStruct(objectStructTag(structType.type)),
      );
    }
  });

  test("option", () => {
    for (let i = 0; i < combinedTypes.length; i += 1) {
      const combinedType = combinedTypes[i];
      expect(parseTypeTag(`0x1::option::Option<${combinedType.str}>`)).toEqual(
        new TypeTagStruct(optionStructTag(combinedType.type)),
      );
    }
  });

  test("0x1::tag::Tag<0x1::tag::Tag<u8>, u8>", () => {
    expect(parseTypeTag("0x1::tag::Tag<0x1::tag::Tag<u8>, u8>")).toEqual(
      structTagType([structTagType([new TypeTagU8()]), new TypeTagU8()]),
    );
  });

  test("0x1::tag::Tag<0x1::tag::Tag<0x1::tag::Tag<u8>>, u8>", () => {
    expect(parseTypeTag("0x1::tag::Tag<0x1::tag::Tag<0x1::tag::Tag<u8>>, u8>")).toEqual(
      structTagType([structTagType([structTagType([new TypeTagU8()])]), new TypeTagU8()]),
    );
  });

  test("Invalid type args", () => {
    for (let i = 0; i < primitives.length; i += 1) {
      const primitiveType = primitives[i];
      expect(() => parseTypeTag(`${primitiveType.str}<u8>`)).toThrow(
        TypeTagParserErrorType.UnexpectedPrimitiveTypeArguments,
      );
    }
    // TODO: This could be a better message
    expect(() => parseTypeTag("vector<>")).toThrow(TypeTagParserErrorType.TypeArgumentCountMismatch);
    expect(() => parseTypeTag("vector<u8, u8>")).toThrow(TypeTagParserErrorType.UnexpectedVectorTypeArgumentCount);
  });

  /* These are debatable on whether they are valid or not */
  test("edge case invalid types", () => {
    expect(() => parseTypeTag("0x1::tag::Tag< , u8>")).toThrow();
    expect(() => parseTypeTag("0x1::tag::Tag<,u8>")).toThrow();
  });

  test("signed integer types", () => {
    // Test basic parsing
    expect(parseTypeTag("i8")).toEqual(new TypeTagI8());
    expect(parseTypeTag("i16")).toEqual(new TypeTagI16());
    expect(parseTypeTag("i32")).toEqual(new TypeTagI32());
    expect(parseTypeTag("i64")).toEqual(new TypeTagI64());
    expect(parseTypeTag("i128")).toEqual(new TypeTagI128());
    expect(parseTypeTag("i256")).toEqual(new TypeTagI256());

    // Test case insensitivity
    expect(parseTypeTag("I8")).toEqual(new TypeTagI8());
    expect(parseTypeTag("I16")).toEqual(new TypeTagI16());
    expect(parseTypeTag("I32")).toEqual(new TypeTagI32());
    expect(parseTypeTag("I64")).toEqual(new TypeTagI64());
    expect(parseTypeTag("I128")).toEqual(new TypeTagI128());
    expect(parseTypeTag("I256")).toEqual(new TypeTagI256());

    // Test with whitespace
    expect(parseTypeTag(" i8 ")).toEqual(new TypeTagI8());
    expect(parseTypeTag(" i64 ")).toEqual(new TypeTagI64());
  });

  test("signed integers in vectors", () => {
    expect(parseTypeTag("vector<i8>")).toEqual(new TypeTagVector(new TypeTagI8()));
    expect(parseTypeTag("vector<i16>")).toEqual(new TypeTagVector(new TypeTagI16()));
    expect(parseTypeTag("vector<i32>")).toEqual(new TypeTagVector(new TypeTagI32()));
    expect(parseTypeTag("vector<i64>")).toEqual(new TypeTagVector(new TypeTagI64()));
    expect(parseTypeTag("vector<i128>")).toEqual(new TypeTagVector(new TypeTagI128()));
    expect(parseTypeTag("vector<i256>")).toEqual(new TypeTagVector(new TypeTagI256()));
  });

  test("signed integers in struct type arguments", () => {
    expect(parseTypeTag(`${TAG_STRUCT_NAME}<i8>`)).toEqual(structTagType([new TypeTagI8()]));
    expect(parseTypeTag(`${TAG_STRUCT_NAME}<i8, i16>`)).toEqual(structTagType([new TypeTagI8(), new TypeTagI16()]));
    expect(parseTypeTag(`${TAG_STRUCT_NAME}<i64, u64>`)).toEqual(structTagType([new TypeTagI64(), new TypeTagU64()]));
    expect(parseTypeTag(`${TAG_STRUCT_NAME}<${TAG_STRUCT_NAME}<i32>, i64>`)).toEqual(
      structTagType([structTagType([new TypeTagI32()]), new TypeTagI64()]),
    );
  });

  test("signed integers with references", () => {
    expect(parseTypeTag("&i8")).toEqual(new TypeTagReference(new TypeTagI8()));
    expect(parseTypeTag("&i64")).toEqual(new TypeTagReference(new TypeTagI64()));
    expect(parseTypeTag("&i128")).toEqual(new TypeTagReference(new TypeTagI128()));
  });

  test("signed integers in option and object", () => {
    expect(parseTypeTag("0x1::option::Option<i8>")).toEqual(new TypeTagStruct(optionStructTag(new TypeTagI8())));
    expect(parseTypeTag("0x1::option::Option<i64>")).toEqual(new TypeTagStruct(optionStructTag(new TypeTagI64())));
    expect(parseTypeTag("0x1::object::Object<0x1::tag::Tag<i32>>")).toEqual(
      new TypeTagStruct(objectStructTag(structTagType([new TypeTagI32()]))),
    );
  });

  test("mixed unsigned and signed integers", () => {
    expect(parseTypeTag(`${TAG_STRUCT_NAME}<u8, i8>`)).toEqual(structTagType([new TypeTagU8(), new TypeTagI8()]));
    expect(parseTypeTag(`${TAG_STRUCT_NAME}<i16, u16, i32, u32>`)).toEqual(
      structTagType([new TypeTagI16(), new TypeTagU16(), new TypeTagI32(), new TypeTagU32()]),
    );
    expect(parseTypeTag(`vector<${TAG_STRUCT_NAME}<u64, i64>>`)).toEqual(
      new TypeTagVector(structTagType([new TypeTagU64(), new TypeTagI64()])),
    );
  });

  test("signed integers cannot have type arguments", () => {
    expect(() => parseTypeTag("i8<u8>")).toThrow(TypeTagParserErrorType.UnexpectedPrimitiveTypeArguments);
    expect(() => parseTypeTag("i64<i32>")).toThrow(TypeTagParserErrorType.UnexpectedPrimitiveTypeArguments);
    expect(() => parseTypeTag("i128<u128>")).toThrow(TypeTagParserErrorType.UnexpectedPrimitiveTypeArguments);
  });

  describe("matches aptos-core's type grammar", () => {
    test("rejects text after a closing '>'", () => {
      typeTagParserError("0x1::coin::<u8>Coin", TypeTagParserErrorType.UnexpectedCharacterAfterTypeArguments);
      typeTagParserError("0x1::a::B<u8>C", TypeTagParserErrorType.UnexpectedCharacterAfterTypeArguments);
      typeTagParserError("vector<u8>u8", TypeTagParserErrorType.UnexpectedCharacterAfterTypeArguments);
      typeTagParserError("0x1::a::B<0x1::a::C<u8>D, u8>", TypeTagParserErrorType.UnexpectedCharacterAfterTypeArguments);
      // Whitespace, ',' and '>' after a closing '>' are still fine
      expect(parseTypeTag(`${TAG_STRUCT_NAME}<${TAG_STRUCT_NAME}<u8>, u8> `)).toEqual(
        structTagType([structTagType([new TypeTagU8()]), new TypeTagU8()]),
      );
    });

    test("accepts short struct addresses", () => {
      const expected = new TypeTagStruct(
        new StructTag(
          AccountAddress.fromString("0xcafe", { maxMissingChars: 63 }),
          new Identifier("m"),
          new Identifier("S"),
          [],
        ),
      );
      expect(parseTypeTag("0xcafe::m::S")).toEqual(expected);
      expect(parseTypeTag("vector<0xcafe::m::S>")).toEqual(new TypeTagVector(expected));
      expect(parseTypeTag(`0x${"00".repeat(30)}cafe::m::S`)).toEqual(expected);
      expect(() => parseTypeTag("cafe::m::S")).toThrow(TypeTagParserErrorType.InvalidAddress);
      expect(() => parseTypeTag("0xzz::m::S")).toThrow(TypeTagParserErrorType.InvalidAddress);
    });

    test("rejects invalid identifiers", () => {
      typeTagParserError("0x1::1abc::S", TypeTagParserErrorType.InvalidModuleNameCharacter);
      typeTagParserError("0x1::_::S", TypeTagParserErrorType.InvalidModuleNameCharacter);
      typeTagParserError("0x1::m::9S", TypeTagParserErrorType.InvalidStructNameCharacter);
      typeTagParserError("0x1::m::_", TypeTagParserErrorType.InvalidStructNameCharacter);
      typeTagParserError("0x1::m::", TypeTagParserErrorType.InvalidStructNameCharacter);
      // Valid identifiers per aptos-core
      for (const name of ["a", "A1", "_a", "__", "a_b_1", "$x", "a$"]) {
        expect(parseTypeTag(`0x1::${name}::${name}`).toString()).toEqual(`0x1::${name}::${name}`);
      }
    });

    test("only allows a single reference at the top level", () => {
      typeTagParserError("&&u8", TypeTagParserErrorType.UnexpectedReference, "&u8");
      typeTagParserError("vector<&u8>", TypeTagParserErrorType.UnexpectedReference, "&u8");
      typeTagParserError(`${TAG_STRUCT_NAME}<u8, &u8>`, TypeTagParserErrorType.UnexpectedReference, "&u8");
      typeTagParserError(`${TAG_STRUCT_NAME}<&&u8>`, TypeTagParserErrorType.UnexpectedReference, "&&u8");
      expect(parseTypeTag("&vector<u8>")).toEqual(new TypeTagReference(new TypeTagVector(new TypeTagU8())));
    });

    test("rejects type arguments on generic type parameters", () => {
      expect(() => parseTypeTag("T0<u8>", { allowGenerics: true })).toThrow(
        TypeTagParserErrorType.UnexpectedGenericTypeArguments,
      );
      expect(() => parseTypeTag(`${TAG_STRUCT_NAME}<T0<u8>>`, { allowGenerics: true })).toThrow(
        TypeTagParserErrorType.UnexpectedGenericTypeArguments,
      );
    });

    test("limits type argument nesting", () => {
      const nested = (depth: number) => `${"vector<".repeat(depth)}u8${">".repeat(depth)}`;
      expect(parseTypeTag(nested(64)).toString()).toEqual(nested(64));
      typeTagParserError(nested(65), TypeTagParserErrorType.ExceededMaxNesting);
      expect(() => parseTypeTag(nested(100_000))).toThrow(TypeTagParserErrorType.ExceededMaxNesting);
    });

    test("keeps accepting upper-case primitive keywords for backwards compatibility", () => {
      expect(parseTypeTag("U8")).toEqual(new TypeTagU8());
      expect(parseTypeTag("VECTOR<U8>")).toEqual(new TypeTagVector(new TypeTagU8()));
    });
  });
});
