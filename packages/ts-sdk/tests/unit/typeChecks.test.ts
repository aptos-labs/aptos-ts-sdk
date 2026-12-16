import { runInNewContext } from "node:vm";
import {
  AccountAddress,
  checkOrConvertArgument,
  getErrorMessage,
  Hex,
  isArrayBuffer,
  isError,
  isUint8Array,
  MoveVector,
  parseTypeTag,
  Serializer,
} from "../../src/index.js";

const foreignBytes = (hex: string): Uint8Array =>
  runInNewContext(`new Uint8Array(${JSON.stringify(Array.from(Hex.fromHexString(hex).toUint8Array()))})`);

describe("isUint8Array", () => {
  test("accepts same-realm, cross-realm, and Buffer values", () => {
    expect(isUint8Array(new Uint8Array(2))).toBe(true);
    expect(isUint8Array(Buffer.from([1]))).toBe(true);
    const foreign = foreignBytes("0x0102");
    expect(foreign instanceof Uint8Array).toBe(false);
    expect(isUint8Array(foreign)).toBe(true);
  });

  test("rejects other values", () => {
    const fakeTag = new Uint16Array(2);
    Object.defineProperty(fakeTag, Symbol.toStringTag, { value: "Uint8Array" });
    for (const value of [
      undefined,
      null,
      "0x01",
      [1, 2],
      { length: 2, 0: 1, 1: 2 },
      { [Symbol.toStringTag]: "Uint8Array" },
      Object.create(Uint8Array.prototype),
      new ArrayBuffer(2),
      new DataView(new ArrayBuffer(2)),
      new Int8Array(2),
      new Uint8ClampedArray(2),
      fakeTag,
      runInNewContext("new Uint16Array(2)"),
    ]) {
      expect(isUint8Array(value)).toBe(false);
    }
  });
});

describe("cross-realm Uint8Array inputs", () => {
  const addressHex = `0x${"ab".repeat(32)}`;

  test("Hex", () => {
    expect(Hex.fromHexInput(foreignBytes("0x0102")).toString()).toBe("0x0102");
    expect(Array.from(Hex.hexInputToUint8Array(foreignBytes("0x0102")))).toEqual([1, 2]);
  });

  test("AccountAddress.from / fromStrict", () => {
    expect(AccountAddress.from(foreignBytes(addressHex)).toString()).toBe(addressHex);
    expect(AccountAddress.fromStrict(foreignBytes(addressHex)).toString()).toBe(addressHex);
  });

  test("MoveVector.U8", () => {
    expect(MoveVector.U8(foreignBytes("0x0102"))).toEqual(MoveVector.U8([1, 2]));
  });

  test("Serializer.serializeOption", () => {
    const expected = new Serializer();
    expected.serializeOption(new Uint8Array([1, 2]));
    const actual = new Serializer();
    actual.serializeOption(foreignBytes("0x0102"));
    expect(actual.toUint8Array()).toEqual(expected.toUint8Array());
  });

  test("checkOrConvertArgument vector<u8>", () => {
    expect(checkOrConvertArgument(foreignBytes("0x0102"), parseTypeTag("vector<u8>"), 0, [])).toEqual(
      MoveVector.U8([1, 2]),
    );
  });
});

describe("isArrayBuffer", () => {
  test("accepts same-realm and cross-realm ArrayBuffers", () => {
    expect(isArrayBuffer(new ArrayBuffer(2))).toBe(true);
    const foreign = runInNewContext("new ArrayBuffer(2)");
    expect(foreign instanceof ArrayBuffer).toBe(false);
    expect(isArrayBuffer(foreign)).toBe(true);
  });

  test("rejects other values", () => {
    for (const value of [
      undefined,
      null,
      0,
      "buf",
      {},
      new Uint8Array(2),
      new DataView(new ArrayBuffer(2)),
      new SharedArrayBuffer(2),
      { [Symbol.toStringTag]: "ArrayBuffer", byteLength: 2 },
      Object.create(ArrayBuffer.prototype),
    ]) {
      expect(isArrayBuffer(value)).toBe(false);
    }
  });

  test("checkOrConvertArgument converts a cross-realm ArrayBuffer to vector<u8>", () => {
    const foreign: ArrayBuffer = runInNewContext("new Uint8Array([1, 2]).buffer");
    expect(checkOrConvertArgument(foreign as any, parseTypeTag("vector<u8>"), 0, [])).toEqual(MoveVector.U8([1, 2]));
  });
});

describe("isError", () => {
  test("accepts same-realm and cross-realm errors", () => {
    const foreign = runInNewContext("new TypeError('boom')");
    expect(foreign instanceof Error).toBe(false);
    for (const value of [new Error("x"), new TypeError("x"), new (class extends Error {})("x"), foreign]) {
      expect(isError(value)).toBe(true);
    }
  });

  test("rejects other values", () => {
    for (const value of [undefined, null, "boom", { message: "boom" }, 1, { [Symbol.toStringTag]: "Error" }]) {
      expect(isError(value)).toBe(false);
    }
  });

  test("accepts everything instanceof Error accepts", () => {
    expect(isError(Object.create(Error.prototype))).toBe(true);
  });

  test("getErrorMessage reads a cross-realm error's message", () => {
    expect(getErrorMessage(runInNewContext("new Error('boom')"))).toBe("boom");
  });
});
