// Copyright © Aptos Foundation
// SPDX-License-Identifier: Apache-2.0

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AptosConfig } from "../../../src/api/aptosConfig.js";
import { getAptosPepperService } from "../../../src/client/get.js";
import { getLedgerInfo } from "../../../src/internal/general.js";
import { getTransactionByHash } from "../../../src/internal/transaction.js";
import { RequestTimeoutError } from "../../../src/errors/index.js";
import type { Client, ClientConfig, ClientRequest } from "../../../src/types/index.js";
import { Network } from "../../../src/utils/apiEndpoints.js";

/** A node that accepts connections but never answers. */
function hangingConfig(clientConfig?: ClientConfig) {
  const requests: ClientRequest<unknown>[] = [];
  const client: Client = {
    provider: (request) => {
      requests.push(request as ClientRequest<unknown>);
      return new Promise(() => {});
    },
  };
  return { config: new AptosConfig({ network: Network.LOCAL, client, clientConfig }), requests };
}

/** Starts a request and records how it ends, without waiting for it. */
function track(promise: Promise<unknown>) {
  const result: { error?: unknown; settled: boolean } = { settled: false };
  promise.then(
    () => {
      result.settled = true;
    },
    (error) => {
      result.settled = true;
      result.error = error;
    },
  );
  return result;
}

describe("request timeout", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("gives up on a node that never answers after 60 seconds by default, and aborts the signal", async () => {
    const { config, requests } = hangingConfig();
    const result = track(getLedgerInfo({ aptosConfig: config }));
    await vi.advanceTimersByTimeAsync(59_999);
    expect(result.settled).toBe(false);
    expect(requests[0].signal?.aborted).toBe(false);

    await vi.advanceTimersByTimeAsync(1);
    expect(result.error).toBeInstanceOf(RequestTimeoutError);
    expect(result.error).toMatchObject({ timeoutMs: 60_000, url: requests[0].url });
    expect(requests[0].signal?.aborted).toBe(true);
  });

  it("uses clientConfig.requestTimeoutMs, and a per-request override before that", async () => {
    const { config } = hangingConfig({ requestTimeoutMs: 500 });
    const configured = track(getLedgerInfo({ aptosConfig: config }));
    const overridden = track(
      getTransactionByHash({ aptosConfig: config, transactionHash: "0x1", overrides: { requestTimeoutMs: 100 } }),
    );
    await vi.advanceTimersByTimeAsync(100);
    expect(overridden.error).toBeInstanceOf(RequestTimeoutError);
    expect(configured.settled).toBe(false);
    await vi.advanceTimersByTimeAsync(400);
    expect(configured.error).toBeInstanceOf(RequestTimeoutError);
  });

  it("applies clientConfig.requestTimeoutMs to pepper service requests too", async () => {
    const { config } = hangingConfig({ requestTimeoutMs: 500 });
    const result = track(getAptosPepperService({ aptosConfig: config, path: "x", originMethod: "test" }));
    await vi.advanceTimersByTimeAsync(500);
    expect(result.error).toBeInstanceOf(RequestTimeoutError);
  });

  it("0 disables the timeout", async () => {
    const { config, requests } = hangingConfig({ requestTimeoutMs: 0 });
    const result = track(getLedgerInfo({ aptosConfig: config }));
    await vi.advanceTimersByTimeAsync(3_600_000);
    expect(result.settled).toBe(false);
    expect(requests[0].signal).toBeUndefined();
  });

  it.each([-1, Number.NaN])("rejects the invalid timeout %s without sending a request", async (requestTimeoutMs) => {
    const { config, requests } = hangingConfig({ requestTimeoutMs });
    await expect(getLedgerInfo({ aptosConfig: config })).rejects.toThrow("requestTimeoutMs must be");
    expect(requests).toHaveLength(0);
  });

  it("leaves no timer behind once the response has arrived", async () => {
    const client: Client = {
      provider: async <Req, Res>(_: ClientRequest<Req>) => ({
        status: 200,
        statusText: "OK",
        data: { hash: "0x1" } as Res,
        headers: {},
      }),
    };
    const config = new AptosConfig({ network: Network.LOCAL, client });
    await getTransactionByHash({ aptosConfig: config, transactionHash: "0x1" });
    expect(vi.getTimerCount()).toBe(0);
  });
});
