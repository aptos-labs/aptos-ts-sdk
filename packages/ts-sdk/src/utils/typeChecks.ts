// Copyright © Aptos Foundation
// SPDX-License-Identifier: Apache-2.0

// `%TypedArray%.prototype[Symbol.toStringTag]` reads the [[TypedArrayName]] internal slot, so it
// identifies a typed array's kind without relying on its realm's constructor.
const typedArrayName = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(Uint8Array.prototype), Symbol.toStringTag)
  ?.get as ((this: unknown) => string | undefined) | undefined;

/**
 * Determines if the provided value is a `Uint8Array` (or a subclass such as Node's `Buffer`), including
 * one created in another realm (iframe, worker, `node:vm` context), where `instanceof Uint8Array` returns false.
 *
 * Unlike `Object.prototype.toString`, this cannot be spoofed with a custom `Symbol.toStringTag`.
 *
 * @param value - The value to check.
 * @returns A boolean indicating whether the value is a `Uint8Array`.
 * @group Implementation
 * @category Utils
 */
export function isUint8Array(value: unknown): value is Uint8Array {
  // Engines without the getter (none known) keep the old same-realm behavior instead of throwing.
  if (typedArrayName === undefined) return value instanceof Uint8Array;
  return ArrayBuffer.isView(value) && typedArrayName.call(value) === "Uint8Array";
}

// `ArrayBuffer.prototype.byteLength` checks the [[ArrayBufferData]] internal slot and throws for anything
// else (including `SharedArrayBuffer`), so it identifies an `ArrayBuffer` from any realm.
const arrayBufferByteLength = Object.getOwnPropertyDescriptor(ArrayBuffer.prototype, "byteLength")?.get as
  | ((this: unknown) => number)
  | undefined;

/**
 * Determines if the provided value is an `ArrayBuffer`, including one created in another realm
 * (iframe, worker, `node:vm` context), where `instanceof ArrayBuffer` returns false.
 *
 * Rejects `SharedArrayBuffer` and objects that spoof `Symbol.toStringTag`.
 *
 * @param value - The value to check.
 * @returns A boolean indicating whether the value is an `ArrayBuffer`.
 * @group Implementation
 * @category Utils
 */
export function isArrayBuffer(value: unknown): value is ArrayBuffer {
  // Engines without the getter (none known) keep the old same-realm behavior instead of rejecting everything.
  if (arrayBufferByteLength === undefined) return value instanceof ArrayBuffer;
  if (typeof value !== "object" || value === null) return false;
  try {
    arrayBufferByteLength.call(value);
    return true;
  } catch {
    return false;
  }
}

const nativeIsError = (Error as { isError?: (value: unknown) => boolean }).isError;

/**
 * Determines if the provided value is an `Error`, including one created in another realm
 * (iframe, worker, `node:vm` context), where `instanceof Error` returns false.
 *
 * Accepts anything `instanceof Error` accepts, plus foreign errors recognized by `Error.isError` where the
 * runtime provides it, or else by an `[object Error]` tag together with a string `message`.
 *
 * @param value - The value to check.
 * @returns A boolean indicating whether the value is an `Error`.
 * @group Implementation
 * @category Utils
 */
export function isError(value: unknown): value is Error {
  if (value instanceof Error) return true;
  if (typeof nativeIsError === "function") return nativeIsError(value);
  return (
    Object.prototype.toString.call(value) === "[object Error]" &&
    typeof (value as { message?: unknown }).message === "string"
  );
}
