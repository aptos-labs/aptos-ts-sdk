import { convertAmountFromHumanReadableToOnChain, convertAmountFromOnChainToHumanReadable } from "../../src/index.js";

describe("conversion", () => {
  test("it converts amount from human readable format to on chain format", () => {
    const value = 500;
    const decimals = 8;
    const result = convertAmountFromHumanReadableToOnChain(value, decimals);
    expect(result).toBe(50000000000);
  });

  test("it converts float amount from human readable format to on chain format", () => {
    const value = 500.5;
    const decimals = 8;
    const result = convertAmountFromHumanReadableToOnChain(value, decimals);
    expect(result).toBe(50050000000);
  });

  test("it converts float amount 500.598 from human readable format to on chain format", () => {
    const value = 500.598;
    const decimals = 8;
    const result = convertAmountFromHumanReadableToOnChain(value, decimals);
    expect(result).toBe(50059800000);
  });

  test("it converts amount from on chain format to human readable format ", () => {
    const value = 50000000000;
    const decimals = 8;
    const result = convertAmountFromOnChainToHumanReadable(value, decimals);
    expect(result).toBe(500);
  });

  test("it converts float amount from on chain format to human readable format ", () => {
    const value = 50050000000;
    const decimals = 8;
    const result = convertAmountFromOnChainToHumanReadable(value, decimals);
    expect(result).toBe(500.5);
  });

  test("it converts float amount 50059800000 from on chain format to human readable format ", () => {
    const value = 50059800000;
    const decimals = 8;
    const result = convertAmountFromOnChainToHumanReadable(value, decimals);
    expect(result).toBe(500.598);
  });

  test("it converts decimal fractions exactly instead of using float multiplication", () => {
    // 0.29 * 10 ** 8 === 28999999.999999996 and 1.1 * 10 ** 8 === 110000000.00000001
    expect(convertAmountFromHumanReadableToOnChain(0.29, 8)).toBe(29000000);
    expect(convertAmountFromHumanReadableToOnChain(1.1, 8)).toBe(110000000);
    expect(convertAmountFromHumanReadableToOnChain(0.07, 2)).toBe(7);
    expect(convertAmountFromHumanReadableToOnChain(-0.29, 8)).toBe(-29000000);
    // Values whose shortest representation uses exponent notation
    expect(convertAmountFromHumanReadableToOnChain(1e-7, 8)).toBe(10);
    expect(convertAmountFromHumanReadableToOnChain(1.5e21, 2)).toBe(1.5e23);
    // More fractional digits than `decimals` are kept (not rounded), as before
    expect(convertAmountFromHumanReadableToOnChain(0.123456789, 8)).toBe(12345678.9);
  });
});
