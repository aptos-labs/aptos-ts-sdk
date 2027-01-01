// Copyright © Aptos Foundation
// SPDX-License-Identifier: Apache-2.0

/**
 * Struct and enum arguments given as plain objects, using the ABI shape that fullnodes return: enums have empty
 * `fields` and a `variants` list with a name and type for each field.
 */

import { beforeEach, describe, expect, it } from "vitest";
import { Aptos } from "../../../src/api/aptos.js";
import { TransactionPayloadEntryFunction } from "../../../src/transactions/instances/transactionPayload.js";
import { checkOrConvertArgumentWithABI } from "../../../src/transactions/transactionBuilder/remoteAbi.js";
import { generateViewFunctionPayload } from "../../../src/transactions/transactionBuilder/transactionBuilder.js";
import { parseTypeTag } from "../../../src/transactions/typeTag/parser.js";
import { MoveAbility, type MoveModule, type MoveStruct } from "../../../src/types/index.js";
import { clearMemoizeCache } from "../../../src/utils/memoize.js";
import { createMockClient } from "../../helpers/mockClient.js";

const struct = (name: string, rest: Partial<MoveStruct>): MoveStruct => ({
  name,
  is_native: false,
  is_event: false,
  is_enum: false,
  abilities: [MoveAbility.COPY, MoveAbility.DROP],
  generic_type_params: [],
  fields: [],
  ...rest,
});

const field = (name: string, type: string) => ({ name, type });

const MODULE = {
  address: "0x5",
  name: "shapes",
  friends: [],
  exposed_functions: [
    {
      name: "draw",
      visibility: "public",
      is_entry: true,
      is_view: false,
      generic_type_params: [],
      params: ["&signer", "u8", "0x5::shapes::Point", "0x5::shapes::Shape", "vector<0x5::shapes::Shape>"],
      return: [],
    },
    {
      name: "area",
      visibility: "public",
      is_entry: false,
      is_view: true,
      generic_type_params: [],
      params: ["0x5::shapes::Shape"],
      return: ["u64"],
    },
  ],
  structs: [
    struct("Point", { fields: [field("x", "u64"), field("y", "u8")] }),
    struct("Shape", {
      is_enum: true,
      variants: [
        { name: "Empty", fields: [] },
        { name: "Circle", fields: [field("radius", "u16")] },
        { name: "Rect", fields: [field("width", "u64"), field("filled", "bool")] },
        { name: "At", fields: [field("0", "0x5::shapes::Point"), field("1", "u8")] },
      ],
    }),
    struct("Box", {
      is_enum: true,
      generic_type_params: [{ constraints: [] }],
      variants: [{ name: "Full", fields: [field("item", "T0")] }],
    }),
  ],
} as MoveModule;

function mockNode() {
  const mock = createMockClient();
  mock.setResponder((req) =>
    req.url.includes("/module/shapes")
      ? { data: { bytecode: "0x00", abi: MODULE } }
      : { data: { chain_id: 4, sequence_number: "0", gas_estimate: 100 } },
  );
  return mock;
}

const encode = async (value: unknown, type = "0x5::shapes::Shape") =>
  Array.from(
    (await checkOrConvertArgumentWithABI(value as never, parseTypeTag(type), 0, [], mockNode().config)).bcsToBytes(),
  );

beforeEach(() => clearMemoizeCache());

describe("enum arguments with the fullnode's ABI", () => {
  it.each([
    ["a variant without fields", { Empty: {} }, [0]],
    ["a variant without fields, as null", { Empty: null }, [0]],
    ["named fields", { Circle: { radius: 258 } }, [1, 2, 1]],
    ["the value of a single field", { Circle: 258 }, [1, 2, 1]],
    ["fields of different types", { Rect: { width: 7, filled: true } }, [2, 7, 0, 0, 0, 0, 0, 0, 0, 1]],
    ["named fields in another order", { Rect: { filled: true, width: 7 } }, [2, 7, 0, 0, 0, 0, 0, 0, 0, 1]],
    ["fields by position", { Rect: { 0: 7, 1: true } }, [2, 7, 0, 0, 0, 0, 0, 0, 0, 1]],
    ["a nested struct", { At: { 0: { x: 1, y: 2 }, 1: 3 } }, [3, 1, 0, 0, 0, 0, 0, 0, 0, 2, 3]],
  ])("encodes %s", async (_, value, expected) => {
    expect(await encode(value)).toEqual(expected);
  });

  it("substitutes type parameters", async () => {
    expect(await encode({ Full: { item: 258 } }, "0x5::shapes::Box<u16>")).toEqual([0, 2, 1]);
  });

  it.each([
    ["an unknown variant", { Square: {} }, /Variant 'Square' not found.*Empty, Circle, Rect, At/],
    ["a missing field", { Rect: { width: 7 } }, /expects fields \[width, filled\], got \[width\]/],
    ["an extra field", { Circle: { radius: 1, color: 2 } }, /expects fields \[radius\], got \[radius, color\]/],
    ["a value for a variant without fields", { Empty: 1 }, /expects 0 field/],
    ["one value for two fields", { Rect: 7 }, /expects 2 field/],
  ])("rejects %s", async (_, value, message) => {
    await expect(encode(value)).rejects.toThrow(message);
  });
});

describe("struct and enum arguments through the public API", () => {
  it("transaction.build.simple encodes plain objects next to simple arguments", async () => {
    const aptos = new Aptos(mockNode().config);
    const transaction = await aptos.transaction.build.simple({
      sender: "0x1",
      data: {
        function: "0x5::shapes::draw",
        functionArguments: [9, { x: 1, y: 2 }, { Circle: { radius: 3 } }, [{ Empty: {} }, { Circle: 4 }]],
      },
    });
    const payload = transaction.rawTransaction.payload as TransactionPayloadEntryFunction;
    expect(payload.entryFunction.args.map((arg) => Array.from(arg.bcsToBytes()))).toEqual([
      [9],
      [1, 0, 0, 0, 0, 0, 0, 0, 2],
      [1, 3, 0],
      [2, 0, 1, 4, 0],
    ]);
  });

  it("view functions encode plain objects", async () => {
    const payload = await generateViewFunctionPayload({
      aptosConfig: mockNode().config,
      function: "0x5::shapes::area",
      functionArguments: [{ Circle: { radius: 3 } }],
    });
    expect(payload.args.map((arg) => Array.from(arg.bcsToBytes()))).toEqual([[1, 3, 0]]);
  });
});
