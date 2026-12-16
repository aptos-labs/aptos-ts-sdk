// Copyright © Aptos Foundation
// SPDX-License-Identifier: Apache-2.0

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { deriveKeylessAccount } from "../../src/internal/keyless.js";
import type { ProofFetchStatus } from "../../src/account/AbstractKeylessAccount.js";
import { Network } from "../../src/utils/apiEndpoints.js";
import { createMockClient, type MockResponse, type RecordedRequest } from "../helpers/mockClient.js";
import { keylessTestObject } from "./helper.js";
import { keylessConfigResource, vkResource } from "./helpers/keylessMocks.js";

/**
 * `deriveKeylessAccount` with a `proofFetchCallback` starts the prover request in the background and then awaits
 * the original-address lookup. These tests check that a prover failure never surfaces as an unhandled rejection
 * (which crashes Node by default), whatever order the two requests settle in.
 */

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

// Lets Node run its unhandled-rejection check (it runs after the microtask queue drains).
const flush = () => new Promise((r) => setTimeout(r, 20));

const ok = (data: unknown): MockResponse => ({ status: 200, statusText: "OK", data });
const proverError: MockResponse = { status: 500, statusText: "Internal Server Error", data: { message: "boom" } };
const tableItemNotFound: MockResponse = {
  status: 404,
  statusText: "Not Found",
  data: { message: "not found", error_code: "table_item_not_found" },
};
const nodeDown: MockResponse = {
  status: 503,
  statusText: "Service Unavailable",
  data: { message: "node down", error_code: "internal_error" },
};

function setup(routes: { prove: () => Promise<MockResponse>; originatingAddress: () => Promise<MockResponse> }) {
  const mock = createMockClient({ network: Network.DEVNET });
  mock.setResponder(async (req: RecordedRequest) => {
    const { url } = req;
    if (url.includes("keyless_account::Configuration")) return ok({ type: "x", data: keylessConfigResource });
    if (url.includes("Groth16VerificationKey")) return ok({ type: "x", data: vkResource });
    if (url.includes("/prove")) return routes.prove();
    if (url.includes("OriginatingAddress")) return routes.originatingAddress();
    if (url.includes("/tables/")) return tableItemNotFound;
    throw new Error(`unexpected request ${url}`);
  });
  return mock;
}

describe("deriveKeylessAccount with proofFetchCallback: no unhandled rejections", () => {
  const unhandled: unknown[] = [];
  const onUnhandled = (reason: unknown) => {
    unhandled.push(reason);
  };

  beforeEach(() => {
    unhandled.length = 0;
    process.on("unhandledRejection", onUnhandled);
  });

  afterEach(() => {
    process.off("unhandledRejection", onUnhandled);
  });

  it("prover fails before the address lookup resolves: derive succeeds and the callback gets Failed", async () => {
    const proverSettled = deferred();
    const mock = setup({
      prove: async () => {
        proverSettled.resolve();
        return proverError;
      },
      originatingAddress: async () => {
        await proverSettled.promise;
        await flush();
        return ok({ type: "x", data: { address_map: { handle: "0x123" } } });
      },
    });
    const statuses: ProofFetchStatus[] = [];
    const callback = vi.fn(async (s: ProofFetchStatus) => {
      statuses.push(s);
    });

    const account = await deriveKeylessAccount({
      aptosConfig: mock.config,
      jwt: keylessTestObject.JWT,
      ephemeralKeyPair: keylessTestObject.ephemeralKeyPair,
      pepper: keylessTestObject.pepper,
      proofFetchCallback: callback,
    });
    await expect(account.waitForProofFetch()).rejects.toThrow(/Internal Server Error/);
    await flush();

    expect(callback).toHaveBeenCalledTimes(1);
    expect(statuses[0].status).toBe("Failed");
    expect(account.proof).toBeUndefined();
    expect(unhandled).toEqual([]);
  });

  it("prover and address lookup both fail: derive rejects with the lookup error", async () => {
    const proverSettled = deferred();
    const mock = setup({
      prove: async () => {
        proverSettled.resolve();
        return proverError;
      },
      originatingAddress: async () => {
        await proverSettled.promise;
        await flush();
        return nodeDown;
      },
    });
    const callback = vi.fn(async () => {});

    await expect(
      deriveKeylessAccount({
        aptosConfig: mock.config,
        jwt: keylessTestObject.JWT,
        ephemeralKeyPair: keylessTestObject.ephemeralKeyPair,
        pepper: keylessTestObject.pepper,
        proofFetchCallback: callback,
      }),
    ).rejects.toThrow(/OriginatingAddress[\s\S]*node down/);
    await flush();

    expect(callback).not.toHaveBeenCalled();
    expect(unhandled).toEqual([]);
  });

  it("prover fails after the account is created: the callback gets Failed", async () => {
    const releaseProver = deferred();
    const mock = setup({
      prove: async () => {
        await releaseProver.promise;
        return proverError;
      },
      originatingAddress: async () => ok({ type: "x", data: { address_map: { handle: "0x123" } } }),
    });
    const statuses: ProofFetchStatus[] = [];
    const callbackDone = deferred();
    const callback = vi.fn(async (s: ProofFetchStatus) => {
      statuses.push(s);
      callbackDone.resolve();
    });

    const account = await deriveKeylessAccount({
      aptosConfig: mock.config,
      jwt: keylessTestObject.JWT,
      ephemeralKeyPair: keylessTestObject.ephemeralKeyPair,
      pepper: keylessTestObject.pepper,
      proofFetchCallback: callback,
    });
    expect(callback).not.toHaveBeenCalled();

    releaseProver.resolve();
    await callbackDone.promise;
    await flush();

    expect(statuses).toHaveLength(1);
    expect(statuses[0].status).toBe("Failed");
    expect(account.proof).toBeUndefined();
    expect(unhandled).toEqual([]);
  });
});
