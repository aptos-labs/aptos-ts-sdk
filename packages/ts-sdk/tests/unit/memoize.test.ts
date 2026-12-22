// Copyright © Aptos Foundation
// SPDX-License-Identifier: Apache-2.0

import { vi } from "vitest";
import { memoizeAsync, memoize, clearMemoizeCache } from "../../src/utils/memoize.js";

describe("memoize", () => {
  describe("memoizeAsync", () => {
    // Define an asynchronous function to mock
    const asyncFunction = vi.fn(async (arg) => {
      // Simulate some asynchronous operation to be resolved after 100 ms
      await new Promise((resolve) => {
        setTimeout(resolve, 100);
      });
      return arg;
    });

    beforeEach(() => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
    });

    afterEach(() => {
      vi.useRealTimers();
      vi.clearAllTimers();
      asyncFunction.mockClear();
    });

    test("it does not execute function again before TTL has passed", async () => {
      // Create a memoized version of the async function with a TTL of 200 milliseconds
      const memoizedAsyncFunction = memoizeAsync(asyncFunction, "test-async-fn1", 200);

      // Call the memoized function with an argument
      const result1 = await memoizedAsyncFunction("arg1");

      // Advance the timers by 50 milliseconds (before the TTL)
      vi.advanceTimersByTime(50);

      // Call the memoized function again with the same argument
      const result2 = await memoizedAsyncFunction("arg2");

      // Ensure the function was not executed again before TTL
      expect(result1).toBe("arg1"); // Result from the first call
      expect(result2).toBe("arg1"); // Result from the memoized cache

      // Ensure the async function was called only once
      expect(asyncFunction).toHaveBeenCalledTimes(1);
    });

    test("it executes function again after TTL has passed", async () => {
      // Create a memoized version of the async function with a TTL of 200 milliseconds
      const memoizedAsyncFunction = memoizeAsync(asyncFunction, "test-async-fn2", 200);

      // Call the memoized function with an argument
      const result1 = await memoizedAsyncFunction("arg1");

      // Advance the timers by 250 milliseconds (beyond the TTL)
      vi.advanceTimersByTime(250);

      // Call the memoized function again with the same argument
      const result2 = await memoizedAsyncFunction("arg2");

      // Ensure the function was executed again after TTL
      expect(result1).toBe("arg1"); // Result from the first call
      expect(result2).toBe("arg2"); // Result from the second call

      // Ensure the async function was called twice (once initially, once after TTL)
      expect(asyncFunction).toHaveBeenCalledTimes(2);
    });

    test("it does not execute function again when TTL is not provided", async () => {
      const memoizedAsyncFunction = memoizeAsync(asyncFunction, "test-async-fn3");

      // Call the memoized function with an argument
      const result1 = await memoizedAsyncFunction("arg1");

      // Advance the timers by 250 milliseconds (beyond the TTL)
      vi.advanceTimersByTime(250);

      // Call the memoized function again with the same argument
      const result2 = await memoizedAsyncFunction("arg2");

      // Ensure the function was executed again after TTL
      expect(result1).toBe("arg1"); // Result from the first call
      expect(result2).toBe("arg1"); // Result from the memoized cache

      // Ensure the async function was called only once
      expect(asyncFunction).toHaveBeenCalledTimes(1);
    });

    test("it returns the expected response based on the provided cache key", async () => {
      const memoizedAsyncFunction4 = memoizeAsync(asyncFunction, "test-async-fn4");
      const memoizedAsyncFunction5 = memoizeAsync(asyncFunction, "test-async-fn5");

      // Call memoized function with an argument
      const result1 = await memoizedAsyncFunction4("arg1");

      // Call another memoized function with an argument
      const result2 = await memoizedAsyncFunction5("arg2");

      // Ensure the function was executed twice
      expect(result1).toBe("arg1"); // Result from the first call
      expect(result2).toBe("arg2"); // Result from the second call

      // Ensure the async function was called twice (once for each cache key)
      expect(asyncFunction).toHaveBeenCalledTimes(2);
    });
  });

  describe("memoize", () => {
    // Define a function to mock
    const func = vi.fn((arg) => arg);

    beforeEach(() => {
      vi.useFakeTimers();
    });

    afterEach(() => {
      vi.useRealTimers();
      vi.clearAllTimers();
      func.mockClear();
    });

    test("it does not execute function again before TTL has passed", () => {
      // Create a memoized version of the async function with a TTL of 200 milliseconds
      const memoizedFunction = memoize(func, "test-sync-fn1", 200);

      // Call the memoized function with an argument
      const result1 = memoizedFunction("arg1");

      // Advance the timers by 50 milliseconds (before the TTL)
      vi.advanceTimersByTime(50);

      // Call the memoized function again with the same argument
      const result2 = memoizedFunction("arg2");

      // Ensure the function was not executed again before TTL
      expect(result1).toBe("arg1"); // Result from the first call
      expect(result2).toBe("arg1"); // Result from the memoized cache

      // Ensure the async function was called only once
      expect(func).toHaveBeenCalledTimes(1);
    });

    test("it executes function again after TTL has passed", () => {
      // Create a memoized version of the async function with a TTL of 200 milliseconds
      const memoizedFunction = memoize(func, "test-sync-fn2", 200);

      // Call the memoized function with an argument
      const result1 = memoizedFunction("arg1");

      // Advance the timers by 250 milliseconds (beyond the TTL)
      vi.advanceTimersByTime(250);

      // Call the memoized function again with the same argument
      const result2 = memoizedFunction("arg2");

      // Ensure the function was executed again after TTL
      expect(result1).toBe("arg1"); // Result from the first call
      expect(result2).toBe("arg2"); // Result from the second call

      // Ensure the async function was called twice (once initially, once after TTL)
      expect(func).toHaveBeenCalledTimes(2);
    });

    test("it does not execute function again when TTL is not provided", () => {
      const memoizedFunction = memoize(func, "test-sync-fn3");

      // Call the memoized function with an argument
      const result1 = memoizedFunction("arg1");

      // Advance the timers by 250 milliseconds (beyond the TTL)
      vi.advanceTimersByTime(250);

      // Call the memoized function again with the same argument
      const result2 = memoizedFunction("arg2");

      // Ensure the function was executed again after TTL
      expect(result1).toBe("arg1"); // Result from the first call
      expect(result2).toBe("arg1"); // Result from the memoized cache

      // Ensure the async function was called only once
      expect(func).toHaveBeenCalledTimes(1);
    });

    test("it returns the expected response based on the provided cache key", () => {
      const memoizedFunction4 = memoize(func, "test-sync-fn4");
      const memoizedFunction5 = memoize(func, "test-sync-fn5");

      // Call memoized function with an argument
      const result1 = memoizedFunction4("arg1");

      // Call another memoized function with an argument
      const result2 = memoizedFunction5("arg2");

      // Ensure the function was executed twice
      expect(result1).toBe("arg1"); // Result from the first call
      expect(result2).toBe("arg2"); // Result from the second call

      // Ensure the async function was called twice (once for each cache key)
      expect(func).toHaveBeenCalledTimes(2);
    });
  });

  test("memoizeAsync stamps TTL after async resolution so slow calls are cached", async () => {
    clearMemoizeCache();
    let calls = 0;
    const slowFn = memoizeAsync(
      async () => {
        calls += 1;
        await new Promise((resolve) => setTimeout(resolve, 60));
        return `result-${calls}`;
      },
      "test-slow-async-ttl",
      40,
    );

    const first = await slowFn();
    const second = await slowFn();
    expect(first).toBe("result-1");
    expect(second).toBe("result-1");
    expect(calls).toBe(1);
    clearMemoizeCache();
  });
});
