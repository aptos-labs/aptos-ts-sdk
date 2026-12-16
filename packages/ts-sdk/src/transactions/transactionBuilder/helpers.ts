// Copyright © Aptos Foundation
// SPDX-License-Identifier: Apache-2.0

import {
  EntryFunctionArgumentTypes,
  InputGenerateTransactionPayloadData,
  InputGenerateTransactionPayloadDataWithRemoteABI,
  InputScriptData,
  SimpleEntryFunctionArgumentTypes,
} from "../types.js";
import {
  Bool,
  FixedBytes,
  I128,
  I16,
  I256,
  I32,
  I64,
  I8,
  MoveOption,
  MoveString,
  MoveVector,
  U128,
  U16,
  U256,
  U32,
  U64,
  U8,
} from "../../bcs/index.js";
import { AccountAddress } from "../../core/index.js";
import { MoveFunction } from "../../types/index.js";
import { MoveEnumArgument, MoveStructArgument } from "./structEnumParser.js";

/**
 * Determines if the provided argument is of type boolean.
 * This can help in validating input types before processing them further.
 *
 * @param arg - The argument to check, which can be of various types.
 * @returns A boolean indicating whether the argument is a boolean.
 * @group Implementation
 * @category Transactions
 */
export function isBool(arg: SimpleEntryFunctionArgumentTypes): arg is boolean {
  return typeof arg === "boolean";
}

/**
 * Checks if the provided argument is of type string.
 *
 * @param arg - The value to be checked for string type.
 * @returns A boolean indicating whether the argument is a string.
 * @group Implementation
 * @category Transactions
 */
export function isString(arg: any): arg is string {
  return typeof arg === "string";
}

/**
 * Determines if the provided argument is of type number.
 *
 * @param arg - The argument to check, which can be of various types.
 * @returns A boolean indicating whether the argument is a number.
 * @group Implementation
 * @category Transactions
 */
export function isNumber(arg: SimpleEntryFunctionArgumentTypes): arg is number {
  return typeof arg === "number";
}

/**
 * Converts a number or a string representation of a number into a number type.
 * This function is useful for ensuring that the input is in a consistent numeric format,
 * which can help prevent type mismatches in further processing.
 *
 * @param arg - The input value to be converted. This can be a number, a string representing a number, or any other type.
 * @returns Returns the converted number if the input is valid; otherwise, it returns undefined.
 * @group Implementation
 * @category Transactions
 */
export function convertNumber(arg: SimpleEntryFunctionArgumentTypes): number | undefined {
  if (isNumber(arg)) {
    return arg;
  }
  if (isString(arg)) {
    const parsed = parseIntegerString(arg);
    if (parsed === undefined) {
      return undefined;
    }
    // Callers only use this for types of 32 bits or fewer, so anything outside the safe-integer range is out of
    // range; reject it here rather than letting it become a rounded number or `Infinity`.
    if (parsed > BigInt(Number.MAX_SAFE_INTEGER) || parsed < BigInt(Number.MIN_SAFE_INTEGER)) {
      throw new Error(`Integer "${arg}" is out of range`);
    }
    return Number(parsed);
  }

  return undefined;
}

/**
 * Strictly parses a string as an integer.
 *
 * Accepts exactly what `BigInt(string)` accepts (an optionally signed decimal integer, or a `0x` / `0o` / `0b`
 * prefixed non-negative integer, with optional surrounding whitespace), except that empty or whitespace-only strings
 * are rejected instead of being read as `0`. Strings such as `"12abc"`, `"1e3"` or `"1.5"` are rejected rather than
 * being truncated.
 *
 * This is used for every integer width so that e.g. `"0x10"` means 16 for both `u8` and `u64` arguments.
 *
 * @param arg - The string to parse.
 * @returns The parsed integer, or `undefined` if the string is not a valid integer.
 * @group Implementation
 * @category Transactions
 */
export function parseIntegerString(arg: string): bigint | undefined {
  if (arg.trim() === "") {
    return undefined;
  }
  try {
    return BigInt(arg);
  } catch {
    return undefined;
  }
}

/**
 * Converts a number, bigint or integer string to a bigint, rejecting strings that are not valid integers
 * (including the empty string, which `BigInt("")` would otherwise read as `0`).
 *
 * @param arg - The value to convert.
 * @param position - The argument position, used for error messages.
 * @group Implementation
 * @category Transactions
 */
export function convertBigInt(arg: number | bigint | string, position: number): bigint {
  if (isString(arg)) {
    const parsed = parseIntegerString(arg);
    if (parsed === undefined) {
      throw new Error(`Invalid integer string "${arg}" for argument ${position}`);
    }
    return parsed;
  }
  return BigInt(arg);
}

const JSON_NUMBER_LITERAL = /-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/y;

function hasUnsafeJsonInteger(json: string): boolean {
  let i = 0;
  while (i < json.length) {
    const ch = json[i];
    if (ch === '"') {
      let j = i + 1;
      while (j < json.length && json[j] !== '"') {
        j += json[j] === "\\" ? 2 : 1;
      }
      i = j + 1;
    } else if (ch === "-" || (ch >= "0" && ch <= "9")) {
      JSON_NUMBER_LITERAL.lastIndex = i;
      const match = JSON_NUMBER_LITERAL.exec(json);
      const token = match ? match[0] : ch;
      if (
        match !== null &&
        !token.includes(".") &&
        !token.includes("e") &&
        !token.includes("E") &&
        !Number.isSafeInteger(Number(token))
      ) {
        return true;
      }
      i += token.length;
    } else {
      i += 1;
    }
  }
  return false;
}

/**
 * Parses a JSON array/object string passed as an entry function argument (e.g. `"[1, 2, 3]"` coming from a web form).
 *
 * Plain `JSON.parse` turns every number into a JavaScript `number`, which silently loses precision for integers
 * above `Number.MAX_SAFE_INTEGER` (e.g. `"[9007199254740993]"` would become `[9007199254740992]`). To avoid this,
 * integer literals that are not safe integers are returned as `bigint` values instead of rounded numbers (or strings,
 * which would bypass downstream type checks for string/byte vectors).
 *
 * @param json - The JSON text to parse.
 * @group Implementation
 * @category Transactions
 */
export function parseJsonArgument(json: string): SimpleEntryFunctionArgumentTypes {
  // Validate strict RFC 8259 JSON syntax first and fast-path when no unsafe integer literals are present.
  const parsed = JSON.parse(json) as SimpleEntryFunctionArgumentTypes;
  if (!hasUnsafeJsonInteger(json)) {
    return parsed;
  }

  let pos = 0;

  const skipWhitespace = () => {
    while (pos < json.length) {
      const ch = json[pos];
      if (ch === " " || ch === "\t" || ch === "\r" || ch === "\n") {
        pos += 1;
      } else {
        break;
      }
    }
  };

  const parseString = (): string => {
    const start = pos;
    let j = pos + 1;
    while (j < json.length && json[j] !== '"') {
      j += json[j] === "\\" ? 2 : 1;
    }
    pos = j + 1;
    return JSON.parse(json.slice(start, pos)) as string;
  };

  const parseValue = (): unknown => {
    skipWhitespace();
    const ch = json[pos];
    if (ch === '"') {
      return parseString();
    }
    if (ch === "[") {
      pos += 1;
      skipWhitespace();
      const arr: unknown[] = [];
      if (json[pos] === "]") {
        pos += 1;
        return arr;
      }
      while (pos < json.length) {
        arr.push(parseValue());
        skipWhitespace();
        if (json[pos] === ",") {
          pos += 1;
        } else {
          pos += 1; // ']'
          break;
        }
      }
      return arr;
    }
    if (ch === "{") {
      pos += 1;
      skipWhitespace();
      const obj: Record<string, unknown> = {};
      if (json[pos] === "}") {
        pos += 1;
        return obj;
      }
      while (pos < json.length) {
        skipWhitespace();
        const key = parseString();
        skipWhitespace();
        pos += 1; // ':'
        const value = parseValue();
        Object.defineProperty(obj, key, { value, enumerable: true, writable: true, configurable: true });
        skipWhitespace();
        if (json[pos] === ",") {
          pos += 1;
        } else {
          pos += 1; // '}'
          break;
        }
      }
      return obj;
    }
    if (ch === "t") {
      pos += 4;
      return true;
    }
    if (ch === "f") {
      pos += 5;
      return false;
    }
    if (ch === "n") {
      pos += 4;
      return null;
    }
    JSON_NUMBER_LITERAL.lastIndex = pos;
    const token = JSON_NUMBER_LITERAL.exec(json)![0];
    pos += token.length;
    const isInteger = !token.includes(".") && !token.includes("e") && !token.includes("E");
    const num = Number(token);
    return isInteger && !Number.isSafeInteger(num) ? BigInt(token) : num;
  };

  return parseValue() as SimpleEntryFunctionArgumentTypes;
}

/**
 * Determines if the provided argument is a large number, which can be a number, bigint, or string representation of a number.
 *
 * @param arg - The argument to check, which can be of type number, bigint, or string.
 * @group Implementation
 * @category Transactions
 */
export function isLargeNumber(arg: SimpleEntryFunctionArgumentTypes): arg is number | bigint | string {
  return typeof arg === "number" || typeof arg === "bigint" || typeof arg === "string";
}

/**
 * Checks if the provided argument is empty, meaning it is either null or undefined.
 *
 * @param arg - The argument to check for emptiness.
 * @returns A boolean indicating whether the argument is empty.
 * @group Implementation
 * @category Transactions
 */
export function isEmptyOption(arg: SimpleEntryFunctionArgumentTypes): arg is null | undefined {
  return arg === null || arg === undefined;
}

/**
 * Determines if the provided argument is a valid encoded entry function argument type.
 * This function helps validate that the argument conforms to the expected types for entry function parameters.
 *
 * @param arg - The argument to check, which can be of type EntryFunctionArgumentTypes or SimpleEntryFunctionArgumentTypes.
 * @group Implementation
 * @category Transactions
 */
export function isEncodedEntryFunctionArgument(
  arg: EntryFunctionArgumentTypes | SimpleEntryFunctionArgumentTypes,
): arg is EntryFunctionArgumentTypes {
  return (
    /**
     * Determines if the provided argument is an instance of the Bool class.
     *
     * @param arg - The argument to check, which can be of type EntryFunctionArgumentTypes or SimpleEntryFunctionArgumentTypes.
     * @group Implementation
     * @category Transactions
     */
    isBcsBool(arg) ||
    /**
     * Determines if the provided argument is an instance of U8.
     * This function helps validate the type of the argument passed to ensure it is a U8 type.
     *
     * @param arg - The argument to be checked, which can be of type EntryFunctionArgumentTypes or SimpleEntryFunctionArgumentTypes.
     * @group Implementation
     * @category Transactions
     */
    isBcsU8(arg) ||
    /**
     * Determines if the provided argument is an instance of U16.
     *
     * @param arg - The argument to check, which can be of type EntryFunctionArgumentTypes or SimpleEntryFunctionArgumentTypes.
     * @group Implementation
     * @category Transactions
     */
    isBcsU16(arg) ||
    /**
     * Determines if the provided argument is an instance of U32.
     *
     * @param arg - The argument to check, which can be of type EntryFunctionArgumentTypes or SimpleEntryFunctionArgumentTypes.
     * @returns A boolean indicating whether the argument is a U32 instance.
     * @group Implementation
     * @category Transactions
     */
    isBcsU32(arg) ||
    /**
     * Determine if the provided argument is an instance of U64.
     * This function helps validate that the argument conforms to the expected U64 type.
     *
     * @param arg - The argument to check, which can be of type EntryFunctionArgumentTypes or SimpleEntryFunctionArgumentTypes.
     * @group Implementation
     * @category Transactions
     */
    isBcsU64(arg) ||
    /**
     * Determines if the provided argument is an instance of U128.
     * This function helps validate the type of the argument passed to ensure it is a U128 type.
     *
     * @param arg - The argument to be checked, which can be of type EntryFunctionArgumentTypes or SimpleEntryFunctionArgumentTypes.
     * @group Implementation
     * @category Transactions
     */
    isBcsU128(arg) ||
    /**
     * Determines if the provided argument is an instance of U256.
     *
     * @param arg - The argument to check, which can be of type EntryFunctionArgumentTypes or SimpleEntryFunctionArgumentTypes.
     * @returns A boolean indicating whether the argument is a U256 instance.
     * @group Implementation
     * @category Transactions
     */
    isBcsU256(arg) ||
    /**
     * Determines if the provided argument is an instance of AccountAddress.
     * This function helps validate whether a given input corresponds to a valid BCS address type.
     *
     * @param arg - The argument to check, which can be of type EntryFunctionArgumentTypes or SimpleEntryFunctionArgumentTypes.
     * @group Implementation
     * @category Transactions
     */
    isBcsAddress(arg) ||
    /**
     * Determine if the provided argument is an instance of MoveString.
     *
     * @param arg - The argument to check, which can be of types EntryFunctionArgumentTypes or SimpleEntryFunctionArgumentTypes.
     * @group Implementation
     * @category Transactions
     */
    isBcsString(arg) ||
    /**
     * Determine if the provided argument is an instance of FixedBytes.
     * This function helps to validate the type of the argument being passed.
     *
     * @param arg - The argument to check, which can be of type EntryFunctionArgumentTypes or SimpleEntryFunctionArgumentTypes.
     * @group Implementation
     * @category Transactions
     */
    isBcsFixedBytes(arg) ||
    isBcsI8(arg) ||
    isBcsI16(arg) ||
    isBcsI32(arg) ||
    isBcsI64(arg) ||
    isBcsI128(arg) ||
    isBcsI256(arg) ||
    arg instanceof MoveVector ||
    arg instanceof MoveOption ||
    arg instanceof MoveStructArgument ||
    arg instanceof MoveEnumArgument
  );
}
/**
 * @group Implementation
 * @category Transactions
 */
export function isBcsBool(arg: EntryFunctionArgumentTypes | SimpleEntryFunctionArgumentTypes): arg is Bool {
  return arg instanceof Bool;
}
/**
 * @group Implementation
 * @category Transactions
 */
export function isBcsAddress(
  arg: EntryFunctionArgumentTypes | SimpleEntryFunctionArgumentTypes,
): arg is AccountAddress {
  return arg instanceof AccountAddress;
}
/**
 * @group Implementation
 * @category Transactions
 */
export function isBcsString(arg: EntryFunctionArgumentTypes | SimpleEntryFunctionArgumentTypes): arg is MoveString {
  return arg instanceof MoveString;
}
/**
 * @group Implementation
 * @category Transactions
 */
export function isBcsFixedBytes(arg: EntryFunctionArgumentTypes | SimpleEntryFunctionArgumentTypes): arg is FixedBytes {
  return arg instanceof FixedBytes;
}
/**
 * @group Implementation
 * @category Transactions
 */
export function isBcsU8(arg: EntryFunctionArgumentTypes | SimpleEntryFunctionArgumentTypes): arg is U8 {
  return arg instanceof U8;
}
/**
 * @group Implementation
 * @category Transactions
 */
export function isBcsU16(arg: EntryFunctionArgumentTypes | SimpleEntryFunctionArgumentTypes): arg is U16 {
  return arg instanceof U16;
}
/**
 * @group Implementation
 * @category Transactions
 */
export function isBcsU32(arg: EntryFunctionArgumentTypes | SimpleEntryFunctionArgumentTypes): arg is U32 {
  return arg instanceof U32;
}
/**
 * @group Implementation
 * @category Transactions
 */
export function isBcsU64(arg: EntryFunctionArgumentTypes | SimpleEntryFunctionArgumentTypes): arg is U64 {
  return arg instanceof U64;
}
/**
 * @group Implementation
 * @category Transactions
 */
export function isBcsU128(arg: EntryFunctionArgumentTypes | SimpleEntryFunctionArgumentTypes): arg is U128 {
  return arg instanceof U128;
}
/**
 * @group Implementation
 * @category Transactions
 */
export function isBcsU256(arg: EntryFunctionArgumentTypes | SimpleEntryFunctionArgumentTypes): arg is U256 {
  return arg instanceof U256;
}
/**
 * @group Implementation
 * @category Transactions
 */
export function isBcsI8(arg: EntryFunctionArgumentTypes | SimpleEntryFunctionArgumentTypes): arg is I8 {
  return arg instanceof I8;
}
/**
 * @group Implementation
 * @category Transactions
 */
export function isBcsI16(arg: EntryFunctionArgumentTypes | SimpleEntryFunctionArgumentTypes): arg is I16 {
  return arg instanceof I16;
}
/**
 * @group Implementation
 * @category Transactions
 */
export function isBcsI32(arg: EntryFunctionArgumentTypes | SimpleEntryFunctionArgumentTypes): arg is I32 {
  return arg instanceof I32;
}
/**
 * @group Implementation
 * @category Transactions
 */
export function isBcsI64(arg: EntryFunctionArgumentTypes | SimpleEntryFunctionArgumentTypes): arg is I64 {
  return arg instanceof I64;
}
/**
 * @group Implementation
 * @category Transactions
 */
export function isBcsI128(arg: EntryFunctionArgumentTypes | SimpleEntryFunctionArgumentTypes): arg is I128 {
  return arg instanceof I128;
}
/**
 * @group Implementation
 * @category Transactions
 */
export function isBcsI256(arg: EntryFunctionArgumentTypes | SimpleEntryFunctionArgumentTypes): arg is I256 {
  return arg instanceof I256;
}

/**
 * Determines if the provided argument contains script data input by checking for the presence of bytecode.
 *
 * @param arg - The input data to be checked, which can either be a payload with remote ABI or a standard payload.
 * @param arg.bytecode - The bytecode of the script, present if the input is script data.
 * @param arg.function - The function associated with the transaction, which is relevant for standard payloads.
 * @param arg.args - The arguments for the function, applicable in the context of standard payloads.
 * @group Implementation
 * @category Transactions
 */
export function isScriptDataInput(
  arg: InputGenerateTransactionPayloadDataWithRemoteABI | InputGenerateTransactionPayloadData,
): arg is InputScriptData {
  return "bytecode" in arg;
}

/**
 * Throws an error indicating a type mismatch for a specified argument position.
 * This function helps in debugging by providing clear feedback on expected types.
 *
 * @param expectedType - The type that was expected for the argument.
 * @param position - The position of the argument that caused the type mismatch.
 * @group Implementation
 * @category Transactions
 */
export function throwTypeMismatch(expectedType: string, position: number) {
  throw new Error(`Type mismatch for argument ${position}, expected '${expectedType}'`);
}

/**
 * Finds the index of the first non-signer argument in the function ABI parameters.
 *
 * A function is often defined with a `signer` or `&signer` arguments at the start, which are filled in
 * by signatures and not by the caller. This function helps identify the position of the first argument that
 * can be provided by the caller, allowing for easier handling of function parameters.
 *
 * @param functionAbi - The ABI of the function to analyze.
 * @returns The index of the first non-signer argument, or the length of the parameters array if none are found.
 * @group Implementation
 * @category Transactions
 */
export function findFirstNonSignerArg(functionAbi: MoveFunction): number {
  const index = functionAbi.params.findIndex((param) => param !== "signer" && param !== "&signer");
  if (index < 0) {
    return functionAbi.params.length;
  }
  return index;
}
