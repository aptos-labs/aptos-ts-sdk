// Copyright © Aptos Foundation
// SPDX-License-Identifier: Apache-2.0

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Account } from "../../../src/account/Account.js";
import { AmbiguousSubmissionError, AptosApiError } from "../../../src/errors/index.js";
import { generateTransaction, submitTransaction } from "../../../src/internal/transactionSubmission.js";
import { generateUserTransactionHash } from "../../../src/transactions/transactionBuilder/transactionBuilder.js";
import { parseTypeTag } from "../../../src/transactions/typeTag/parser.js";
import { TransactionResponseType } from "../../../src/types/index.js";
import { createMockClient, type MockResponse } from "../../helpers/mockClient.js";

/** Submits a signed transaction to a node with the given answers, and records what was sent. */
async function submit(
  onSubmit: () => MockResponse | Promise<MockResponse>,
  onLookup: (hash: string, attempt: number) => MockResponse | Promise<MockResponse>,
) {
  const mock = createMockClient({ clientConfig: { requestTimeoutMs: 1_000 } });
  mock.setDefault({ data: { chain_id: 4 } });
  const signer = Account.generate();
  const transaction = await generateTransaction({
    aptosConfig: mock.config,
    sender: signer.accountAddress,
    data: {
      function: "0x1::aptos_account::transfer",
      functionArguments: ["0x1", 1],
      abi: { typeParameters: [], parameters: [parseTypeTag("address"), parseTypeTag("u64")] },
    },
    options: { accountSequenceNumber: 0, gasUnitPrice: 100, maxGasAmount: 2000 },
  });
  const senderAuthenticator = signer.signTransactionWithAuthenticator(transaction);
  const hash = generateUserTransactionHash({ transaction, senderAuthenticator });
  mock.requests.length = 0;
  let attempt = 0;
  mock.setResponder((req) => {
    if (req.method === "POST") return onSubmit();
    attempt += 1;
    return onLookup(req.url.split("/").pop()!, attempt);
  });

  const outcome: { value?: any; error?: any } = {};
  submitTransaction({ aptosConfig: mock.config, transaction, senderAuthenticator }).then(
    (value) => {
      outcome.value = value;
    },
    (error) => {
      outcome.error = error;
    },
  );
  await vi.advanceTimersByTimeAsync(60_000);
  const posts = mock.requests.filter((r) => r.method === "POST").length;
  return { ...outcome, hash, posts, lookups: mock.requests.length - posts };
}

const networkError = async (): Promise<MockResponse> => {
  throw new TypeError("socket hang up");
};
const failure = (status: number, message = "err"): MockResponse => ({ status, statusText: message, data: { message } });
const pending = (hash: string): MockResponse => ({ data: { type: TransactionResponseType.Pending, hash } });

describe("submitTransaction when the outcome is unknown", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it.each([
    ["a network error", networkError],
    ["a timeout", () => new Promise<MockResponse>(() => {})],
    ["a 503", () => failure(503)],
    ["a 408", () => failure(408)],
  ])("returns the transaction if the node has it after %s, without submitting again", async (_, onSubmit) => {
    const { value, hash, posts } = await submit(onSubmit, pending);
    expect(value).toMatchObject({ hash, type: TransactionResponseType.Pending });
    expect(posts).toBe(1);
  });

  it("reports an already committed transaction like an accepted submission", async () => {
    const { value, hash } = await submit(networkError, (h, attempt) =>
      attempt === 1
        ? failure(404)
        : { data: { type: TransactionResponseType.User, hash: h, version: "7", success: false, vm_status: "x" } },
    );
    expect(value).toMatchObject({ hash, type: TransactionResponseType.Pending });
  });

  it("throws an error with the hash and the cause if the node does not know the transaction", async () => {
    const { error, hash, posts, lookups } = await submit(networkError, () => failure(404));
    expect(error).toBeInstanceOf(AmbiguousSubmissionError);
    expect(error.transactionHash).toBe(hash);
    expect(error.message).toContain(hash);
    expect(error.cause).toBeInstanceOf(TypeError);
    expect({ posts, lookups }).toEqual({ posts: 1, lookups: 3 });
  });

  it("keeps the AptosApiError of a 5xx, adding the hash", async () => {
    const { error, hash } = await submit(
      () => failure(502, "bad gateway"),
      () => failure(404),
    );
    expect(error).toBeInstanceOf(AptosApiError);
    expect(error).toMatchObject({ status: 502, transactionHash: hash });
  });

  it.each([400, 413, 429])("does not look up a transaction rejected with %s", async (status) => {
    const { error, lookups } = await submit(() => failure(status), pending);
    expect(error).toMatchObject({ status });
    expect(error.transactionHash).toBeUndefined();
    expect(lookups).toBe(0);
  });
});
