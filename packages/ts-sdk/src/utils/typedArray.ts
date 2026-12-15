// Copyright © Aptos Foundation
// SPDX-License-Identifier: Apache-2.0

// `%TypedArray%.prototype[Symbol.toStringTag]` reads the [[TypedArrayName]] internal slot, so it
// identifies a typed array's kind without relying on its realm's constructor.
const typedArrayName = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(Uint8Array.prototype), Symbol.toStringTag)
  ?.get as (this: unknown) => string | undefined;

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
  return ArrayBuffer.isView(value) && typedArrayName.call(value) === "Uint8Array";
}
