// Copyright © Aptos Foundation
// SPDX-License-Identifier: Apache-2.0

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { waitForTransaction, WaitForTransactionError } from "../../src/internal/transaction.js";
import { TransactionResponseType } from "../../src/types/index.js";
import { createMockClient, type MockResponse } from "../helpers/mockClient.js";

const transactionHash = "0xabc";

const committed: MockResponse = {
  data: {
    type: TransactionResponseType.User,
    hash: transactionHash,
    success: true,
    vm_status: "Executed successfully",
  },
};
const pending: MockResponse = { data: { type: TransactionResponseType.Pending, hash: transactionHash } };
const failure = (status: number): MockResponse => ({
  status,
  statusText: "err",
  data: { message: `status ${status}` },
});
const never = () => new Promise<MockResponse>(() => {});

/** Runs a wait under fake timers and reports its outcome and how long it took on the clock. */
async function runWait(
  respond: (elapsedMs: number, url: string) => MockResponse | Promise<MockResponse>,
  options: { timeoutSecs: number },
  clientConfig?: { requestTimeoutMs?: number },
) {
  const mock = createMockClient({ clientConfig });
  const start = performance.now();
  mock.setResponder((req) => respond(performance.now() - start, req.url));
  const outcome: { value?: unknown; error?: any; elapsedMs?: number } = {};
  const finished = waitForTransaction({ aptosConfig: mock.config, transactionHash, options }).then(
    (value) => {
      outcome.value = value;
      outcome.elapsedMs = performance.now() - start;
    },
    (error) => {
      outcome.error = error;
      outcome.elapsedMs = performance.now() - start;
    },
  );
  await vi.advanceTimersByTimeAsync(options.timeoutSecs * 1000 + 60_000);
  expect(outcome.elapsedMs, "waitForTransaction never settled").toBeDefined();
  await finished;
  return { ...outcome, elapsedMs: outcome.elapsedMs!, requests: mock.requests };
}

describe("waitForTransaction deadline and retries", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("bounds the wait when the node stops answering", async () => {
    const { error, elapsedMs } = await runWait(never, { timeoutSecs: 5 });
    expect(error).toBeInstanceOf(WaitForTransactionError);
    expect(error.message).toContain(transactionHash);
    expect(error.message).toContain("Last error: Request to");
    // The timeout plus the last lookup (at most 2 s).
    expect(elapsedMs).toBeLessThanOrEqual(7_001);
  });

  it("counts the time spent in requests towards the timeout", async () => {
    const slow = () => new Promise<MockResponse>((resolve) => setTimeout(() => resolve(failure(404)), 900));
    const { elapsedMs } = await runWait(slow, { timeoutSecs: 5 });
    expect(elapsedMs).toBeLessThanOrEqual(7_001);
  });

  it("keeps checking at least every 2 seconds", async () => {
    const times: number[] = [];
    await runWait(
      (elapsedMs, url) => {
        if (url.includes("/by_hash/")) times.push(elapsedMs);
        return failure(404);
      },
      { timeoutSecs: 30 },
    );
    const gaps = times.slice(1).map((t, i) => t - times[i]);
    expect(Math.max(...gaps)).toBeLessThanOrEqual(2_001);
  });

  it("looks one last time at the deadline, so a transaction committed just before it is found", async () => {
    const { value } = await runWait((elapsedMs) => (elapsedMs >= 4_990 ? committed : failure(404)), { timeoutSecs: 5 });
    expect(value).toMatchObject({ success: true });
  });

  it.each([408, 429, 500, 503])("retries a %s response", async (status) => {
    const { value } = await runWait((elapsedMs) => (elapsedMs > 0 ? committed : failure(status)), { timeoutSecs: 5 });
    expect(value).toMatchObject({ success: true });
  });

  it("still fails immediately on other 4xx responses", async () => {
    const { error, requests } = await runWait(() => failure(403), { timeoutSecs: 5 });
    expect(error).toMatchObject({ status: 403 });
    expect(requests).toHaveLength(1);
  });

  it("does not cut the long poll short with the request timeout, only with the deadline", async () => {
    const longPoll = vi.fn(() => new Promise<MockResponse>((resolve) => setTimeout(() => resolve(committed), 3_000)));
    const { value, elapsedMs } = await runWait(
      (_, url) => (url.includes("/wait_by_hash/") ? longPoll() : pending),
      { timeoutSecs: 20 },
      { requestTimeoutMs: 1_000 },
    );
    expect(value).toMatchObject({ success: true });
    expect(longPoll).toHaveBeenCalledTimes(1);
    expect(elapsedMs).toBe(3_000);
  });

  it("applies the deadline even if the request timeout is disabled", async () => {
    const { error, elapsedMs } = await runWait(never, { timeoutSecs: 5 }, { requestTimeoutMs: 0 });
    expect(error).toBeInstanceOf(WaitForTransactionError);
    expect(elapsedMs).toBeLessThanOrEqual(7_001);
  });
});
