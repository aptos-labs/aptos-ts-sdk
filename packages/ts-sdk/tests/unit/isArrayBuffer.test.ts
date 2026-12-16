import { runInNewContext } from "node:vm";
import { checkOrConvertArgument, isArrayBuffer, MoveVector, parseTypeTag } from "../../src/index.js";

const foreignBuffer = (): ArrayBuffer => runInNewContext("new Uint8Array([0, 255]).buffer");

describe("isArrayBuffer", () => {
  test("accepts same-realm and cross-realm ArrayBuffers", () => {
    expect(isArrayBuffer(new ArrayBuffer(2))).toBe(true);
    const foreign = foreignBuffer();
    expect(foreign instanceof ArrayBuffer).toBe(false);
    expect(isArrayBuffer(foreign)).toBe(true);
  });

  test("rejects non-ArrayBuffer values", () => {
    for (const value of [
      undefined,
      null,
      0,
      "buf",
      [],
      {},
      new Uint8Array(2),
      new DataView(new ArrayBuffer(2)),
      new SharedArrayBuffer(2),
      { [Symbol.toStringTag]: "ArrayBuffer", byteLength: 2 },
      Object.create(ArrayBuffer.prototype),
      runInNewContext("new Uint8Array(2)"),
    ]) {
      expect(isArrayBuffer(value)).toBe(false);
    }
  });

  test("converts a cross-realm ArrayBuffer to vector<u8>", () => {
    expect(checkOrConvertArgument(foreignBuffer() as any, parseTypeTag("vector<u8>"), 0, [])).toEqual(
      MoveVector.U8([0, 255]),
    );
  });
});
