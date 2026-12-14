// Copyright © Aptos Foundation
// SPDX-License-Identifier: Apache-2.0

const HEX_ALPHABET: string[] = Array.from({ length: 256 }, (_, i) => i.toString(16).padStart(2, "0"));

type NativeHexUint8ArrayConstructor = Uint8ArrayConstructor & {
  fromHex?: (hex: string) => Uint8Array;
};

type NativeHexUint8Array = Uint8Array & {
  toHex?: () => string;
};

const HAS_NATIVE_FROM_HEX = typeof (Uint8Array as NativeHexUint8ArrayConstructor).fromHex === "function";
const HAS_NATIVE_TO_HEX = typeof (Uint8Array.prototype as NativeHexUint8Array).toHex === "function";

function decodeNibble(charCode: number): number {
  if (charCode >= 48 && charCode <= 57) return charCode - 48; // '0'-'9'
  if (charCode >= 97 && charCode <= 102) return charCode - 87; // 'a'-'f'
  if (charCode >= 65 && charCode <= 70) return charCode - 55; // 'A'-'F'
  return -1;
}

/**
 * Converts a `Uint8Array` to a lowercase hexadecimal string without `0x` prefix.
 * Uses native ES2025 `Uint8Array.prototype.toHex` when available.
 */
export function nativeBytesToHex(bytes: Uint8Array): string {
  if (HAS_NATIVE_TO_HEX) {
    return (bytes as NativeHexUint8Array).toHex!();
  }
  let out = "";
  for (let i = 0; i < bytes.length; i += 1) {
    out += HEX_ALPHABET[bytes[i]];
  }
  return out;
}

/**
 * Throws a backwards-compatible error naming the first non-hex character pair.
 */
export function throwInvalidHexChar(hex: string): never {
  for (let i = 0; i < hex.length; i += 2) {
    const hi = decodeNibble(hex.charCodeAt(i));
    const lo = decodeNibble(hex.charCodeAt(i + 1));
    if (hi < 0 || lo < 0) {
      throw new Error(`hex string expected, got non-hex character "${hex.slice(i, i + 2)}" at index ${i}`);
    }
  }
  throw new Error("hex string expected");
}

/**
 * Converts an even-length hexadecimal string (without `0x` prefix) into a
 * plain `Uint8Array`. Throws on odd length or invalid hex characters.
 * Uses native ES2025 `Uint8Array.fromHex` when available.
 */
export function nativeHexToBytes(hex: string): Uint8Array {
  if (typeof hex !== "string") {
    throw new Error(`hex string expected, got ${typeof hex}`);
  }
  if (hex.length % 2 !== 0) {
    throw new Error("hex string must have an even number of characters");
  }
  if (HAS_NATIVE_FROM_HEX) {
    try {
      return (Uint8Array as NativeHexUint8ArrayConstructor).fromHex!(hex);
    } catch {
      throwInvalidHexChar(hex);
    }
  }
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i += 1) {
    const hi = decodeNibble(hex.charCodeAt(i * 2));
    const lo = decodeNibble(hex.charCodeAt(i * 2 + 1));
    if (hi < 0 || lo < 0) {
      throw new Error(`hex string expected, got non-hex character "${hex.slice(i * 2, i * 2 + 2)}" at index ${i * 2}`);
    }
    out[i] = (hi << 4) | lo;
  }
  return out;
}
