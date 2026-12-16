// Copyright © Aptos Foundation
// SPDX-License-Identifier: Apache-2.0

import vm from "node:vm";
import { describe, expect, it } from "vitest";
import { toPlainUint8Array } from "../../../../src/core/crypto/nativeHash.js";

const EXPECTED = [65, 66, 67];

/** Builds each input form in the current realm and in a separate `node:vm` realm. */
const realms = {
  "same realm": (expr: string) => new Function(`return ${expr}`)(),
  "other realm (node:vm)": (expr: string) => vm.runInNewContext(expr),
};

const forms = {
  Uint8Array: "new Uint8Array([65, 66, 67])",
  ArrayBuffer: "new Uint8Array([65, 66, 67]).buffer",
  "offset Uint8Array view": "new Uint8Array([0, 65, 66, 67, 0]).subarray(1, 4)",
  DataView: "new DataView(new Uint8Array([0, 65, 66, 67, 0]).buffer, 1, 3)",
  Int8Array: "new Int8Array([65, 66, 67])",
};

describe("toPlainUint8Array", () => {
  for (const [realmName, make] of Object.entries(realms)) {
    for (const [formName, expr] of Object.entries(forms)) {
      it(`copies a ${formName} from the ${realmName}`, () => {
        const input = make(expr);
        const out = toPlainUint8Array(input);
        expect(Array.from(out)).toEqual(EXPECTED);
        // Always a fresh, plain, current-realm Uint8Array that does not alias the input.
        expect(Object.getPrototypeOf(out)).toBe(Uint8Array.prototype);
        expect(out.byteOffset).toBe(0);
        expect(out.buffer.byteLength).toBe(3);
        const backing = ArrayBuffer.isView(input) ? input.buffer : input;
        expect(out.buffer).not.toBe(backing);
      });
    }
  }

  it("copies a pooled Node Buffer without exposing the shared slab", () => {
    const buf = Buffer.from(EXPECTED);
    const out = toPlainUint8Array(buf);
    expect(Array.from(out)).toEqual(EXPECTED);
    expect(Object.getPrototypeOf(out)).toBe(Uint8Array.prototype);
    expect(out.buffer.byteLength).toBe(3);
    buf[0] = 0;
    expect(out[0]).toBe(65);
  });
});
