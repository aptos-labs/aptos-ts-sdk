// Copyright © Aptos Foundation
// SPDX-License-Identifier: Apache-2.0

/**
 * End-to-end behaviour of TransactionWorker / TransactionManagement against a mocked node: payloads are built,
 * signed and submitted for real, only the HTTP provider is faked.
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import { Account } from "../../../src/account/Account.js";
import { TransactionManagement } from "../../../src/api/transactionSubmission/management.js";
import { Deserializer } from "../../../src/bcs/deserializer.js";
import { SignedTransaction } from "../../../src/transactions/instances/signedTransaction.js";
import {
  FailureEventData,
  TransactionWorker,
  TransactionWorkerEventsEnum,
} from "../../../src/transactions/management/transactionWorker.js";
import { parseTypeTag } from "../../../src/transactions/typeTag/parser.js";
import type { InputGenerateTransactionPayloadData } from "../../../src/transactions/types.js";
import { createMockClient, type RecordedRequest } from "../../helpers/mockClient.js";

const abi = { typeParameters: [], parameters: [parseTypeTag("address"), parseTypeTag("u64")] };
const payload = (i: number): InputGenerateTransactionPayloadData => ({
  function: "0x1::aptos_account::transfer",
  functionArguments: ["0x1", i],
  abi,
});
const options = { gasUnitPrice: 100, maxGasAmount: 2000 };

type NodeState = {
  /** On-chain sequence number reported by GET /accounts/{address}. */
  sequenceNumber: number;
  /** Number of upcoming GET /accounts/{address} calls that fail with a 500. */
  failAccountLookups: number;
  /** Sequence numbers whose submission is rejected by the mempool. */
  rejectSequenceNumbers: Set<bigint>;
};

function mockNode() {
  const mock = createMockClient();
  const state: NodeState = { sequenceNumber: 0, failAccountLookups: 0, rejectSequenceNumbers: new Set() };
  /** Sequence numbers of every transaction POSTed to /transactions, in order. */
  const submitted: bigint[] = [];
  let hashCounter = 0;

  mock.setResponder((req: RecordedRequest) => {
    const path = new URL(req.url).pathname;
    if (req.method === "GET" && /\/accounts\/0x[0-9a-f]+$/.test(path)) {
      if (state.failAccountLookups > 0) {
        state.failAccountLookups -= 1;
        return { status: 500, statusText: "Internal Server Error", data: { message: "boom" } };
      }
      return { data: { sequence_number: String(state.sequenceNumber), authentication_key: "0x00" } };
    }
    if (req.method === "POST" && path.endsWith("/transactions")) {
      const signed = SignedTransaction.deserialize(new Deserializer(req.body as Uint8Array));
      const seq = signed.raw_txn.sequence_number;
      submitted.push(seq);
      if (state.rejectSequenceNumbers.has(seq)) {
        state.rejectSequenceNumbers.delete(seq);
        return {
          status: 400,
          statusText: "Bad Request",
          data: { message: "mempool rejected", error_code: "invalid_transaction_update" },
        };
      }
      hashCounter += 1;
      return {
        status: 202,
        data: { hash: `0x${hashCounter.toString(16).padStart(64, "0")}`, type: "pending_transaction" },
      };
    }
    if (req.method === "GET" && path.includes("/transactions/")) {
      return {
        data: {
          hash: path.split("/").pop(),
          type: "user_transaction",
          success: true,
          vm_status: "Executed successfully",
        },
      };
    }
    if (path.endsWith("/v1") || path.endsWith("/v1/")) {
      return { data: { chain_id: 4, ledger_version: "1" } };
    }
    return { status: 404, statusText: "Not Found", data: { message: `not mocked ${path}` } };
  });

  return { mock, state, submitted };
}

function collectEvents(emitter: TransactionWorker | TransactionManagement) {
  const sent: string[] = [];
  const sendFailed: FailureEventData[] = [];
  const executed: string[] = [];
  const finished: string[] = [];
  emitter.on(TransactionWorkerEventsEnum.TransactionSent, (d) => sent.push(d.transactionHash));
  emitter.on(TransactionWorkerEventsEnum.TransactionSendFailed, (d) => sendFailed.push(d));
  emitter.on(TransactionWorkerEventsEnum.TransactionExecuted, (d) => executed.push(d.transactionHash));
  emitter.on(TransactionWorkerEventsEnum.ExecutionFinish, (d) => finished.push(d.message));
  return { sent, sendFailed, executed, finished };
}

const workers: TransactionWorker[] = [];
function newWorker(...args: ConstructorParameters<typeof TransactionWorker>) {
  const worker = new TransactionWorker(...args);
  workers.push(worker);
  return worker;
}

afterEach(() => {
  for (const worker of workers.splice(0)) {
    if (!worker.taskQueue.isCancelled()) worker.stop();
  }
  vi.restoreAllMocks();
});

describe("TransactionWorker with a mocked node", () => {
  it("sends payloads pushed after the queue has drained, without wasting sequence numbers", async () => {
    const { mock, submitted } = mockNode();
    const worker = newWorker(mock.config, Account.generate());
    const events = collectEvents(worker);

    await worker.push(payload(1), options);
    await worker.push(payload(2), options);
    worker.start();
    await vi.waitFor(() => expect(events.executed).toHaveLength(2));

    await worker.push(payload(3), options);
    await worker.push(payload(4), options);
    await vi.waitFor(() => expect(events.executed).toHaveLength(4));

    expect(submitted).toEqual([0n, 1n, 2n, 3n]);
    expect(worker.accountSequnceNumber.currentNumber).toBe(4n);
    expect(events.sendFailed).toEqual([]);
  });

  it("reports a payload that cannot be built and keeps sending the rest with contiguous sequence numbers", async () => {
    const { mock, submitted } = mockNode();
    const worker = newWorker(mock.config, Account.generate());
    const events = collectEvents(worker);
    const bad: InputGenerateTransactionPayloadData = { ...payload(0), functionArguments: ["not-an-address", 1] };

    await worker.push(bad, options);
    await worker.push(payload(1), options);
    await worker.push(payload(2), options);
    worker.start();
    await vi.waitFor(() => expect(events.executed).toHaveLength(2));

    expect(events.sendFailed).toHaveLength(1);
    expect(events.sendFailed[0].payload).toBe(bad);
    expect(events.sendFailed[0].options).toBe(options);
    expect(submitted).toEqual([0n, 1n]);
    expect(worker.started).toBe(true);
    expect(worker.transactionsQueue.queue).toHaveLength(0);
    // ExecutionFinish fires once, after the failure and both executions.
    await vi.waitFor(() => expect(events.finished).toEqual(["execute 3 transactions finished"]));
  });

  it("reports a failed sequence number lookup instead of sending with sequence number 0", async () => {
    const { mock, state, submitted } = mockNode();
    state.sequenceNumber = 57;
    state.failAccountLookups = 1;
    const worker = newWorker(mock.config, Account.generate());
    const events = collectEvents(worker);

    await worker.push(payload(1), options);
    await worker.push(payload(2), options);
    worker.start();
    await vi.waitFor(() => expect(events.executed).toHaveLength(1));

    expect(events.sendFailed).toHaveLength(1);
    expect(events.sendFailed[0].payload).toEqual(payload(1));
    expect(events.sendFailed[0].sequenceNumber).toBeUndefined();
    expect(submitted).toEqual([57n]);
  });

  it("re-syncs after the mempool rejects a submission instead of leaving a gap", async () => {
    const { mock, state, submitted } = mockNode();
    state.rejectSequenceNumbers.add(0n);
    const worker = newWorker(mock.config, Account.generate(), 30, 100, 1);
    const events = collectEvents(worker);

    await worker.push(payload(1), options);
    worker.start();
    await vi.waitFor(() => expect(events.sendFailed).toHaveLength(1));
    expect(events.sendFailed[0].payload).toEqual(payload(1));
    expect(events.sendFailed[0].sequenceNumber).toBe(0n);

    await worker.push(payload(2), options);
    await vi.waitFor(() => expect(events.executed).toHaveLength(1));
    // The chain is still at 0, so the next payload reuses 0 rather than queueing behind it at 1.
    expect(submitted).toEqual([0n, 0n]);
  });

  it("does not surface listener errors or failures as unhandled rejections", async () => {
    const { mock } = mockNode();
    const worker = newWorker(mock.config, Account.generate());
    const unhandled = vi.fn();
    process.on("unhandledRejection", unhandled);
    try {
      const executed = vi.fn();
      worker.on(TransactionWorkerEventsEnum.TransactionExecuted, executed);
      for (const event of Object.values(TransactionWorkerEventsEnum)) {
        worker.on(event, () => {
          throw new Error("listener failed");
        });
      }
      await worker.push({ ...payload(0), functionArguments: ["bad", 1] }, options);
      await worker.push(payload(1), options);
      await worker.push(payload(2), options);
      worker.start();
      await vi.waitFor(() => expect(executed).toHaveBeenCalledTimes(2));
      await new Promise((resolve) => {
        setTimeout(resolve, 20);
      });
      expect(unhandled).not.toHaveBeenCalled();
    } finally {
      process.off("unhandledRejection", unhandled);
    }
  });

  it("one transaction that is slow to commit does not hold up the others", async () => {
    const { mock } = mockNode();
    const respond = mock.client.provider;
    let firstHash: string | undefined;
    let commitFirst = () => {};
    const firstCommitted = new Promise<void>((resolve) => {
      commitFirst = resolve;
    });
    mock.client.provider = async (request) => {
      if (request.method === "GET" && request.url.includes("/transactions/")) {
        firstHash ??= request.url.split("/").pop();
        if (request.url.endsWith(firstHash!)) await firstCommitted;
      }
      return respond(request) as never;
    };
    const worker = newWorker(mock.config, Account.generate());
    const events = collectEvents(worker);
    await Promise.all([1, 2, 3].map((i) => worker.push(payload(i), options)));
    worker.start();

    await vi.waitFor(() => expect(events.executed).toHaveLength(2));
    expect(events.executed).not.toContain(firstHash);
    expect(events.finished).toHaveLength(0);

    commitFirst();
    await vi.waitFor(() => expect(events.finished).toHaveLength(1));
    expect(events.executed).toHaveLength(3);
  });

  it("stop() stops submitting and ends both loops", async () => {
    const { mock, submitted } = mockNode();
    const worker = newWorker(mock.config, Account.generate());
    const run = vi.spyOn(worker, "run");
    for (let i = 0; i < 5; i += 1) await worker.push(payload(i), options);

    worker.start();
    worker.stop();

    await expect(run.mock.results[0].value).resolves.toBeUndefined();
    await new Promise((resolve) => {
      setTimeout(resolve, 50);
    });
    expect(submitted).toEqual([]);
    expect(worker.transactionsQueue.pendingDequeueLength()).toBe(0);
    expect(worker.outstandingTransactions.pendingDequeueLength()).toBe(0);
  });

  it("stop() while a payload is being prepared does not send it", async () => {
    const { mock, submitted } = mockNode();
    const worker = newWorker(mock.config, Account.generate());
    let releaseLookup!: () => void;
    const lookup = new Promise<void>((resolve) => {
      releaseLookup = resolve;
    });
    const next = worker.accountSequnceNumber.nextSequenceNumber.bind(worker.accountSequnceNumber);
    vi.spyOn(worker.accountSequnceNumber, "nextSequenceNumber").mockImplementation(async () => {
      await lookup;
      return next();
    });

    await worker.push(payload(1), options);
    worker.start();
    await new Promise((resolve) => {
      setTimeout(resolve, 10);
    });
    worker.stop();
    releaseLookup();
    await new Promise((resolve) => {
      setTimeout(resolve, 50);
    });

    expect(submitted).toEqual([]);
  });

  it("waits 250 ms between on-chain checks by default (sleepTime is in milliseconds)", () => {
    const { mock } = mockNode();
    const worker = newWorker(mock.config, Account.generate());
    expect(worker.accountSequnceNumber.sleepTime).toBe(250);
    expect(worker.accountSequnceNumber.maxWaitTime).toBe(30);
  });
});

describe("TransactionManagement.forSingleAccount", () => {
  it("queues a second batch for the same sender behind the first, with new sequence numbers", async () => {
    const { mock, submitted } = mockNode();
    const management = new TransactionManagement(mock.config);
    const events = collectEvents(management);
    const sender = Account.generate();

    management.forSingleAccount({ sender, data: [payload(1), payload(2)], options });
    const firstWorker = management.transactionWorker;
    workers.push(firstWorker);
    management.forSingleAccount({ sender, data: [payload(3), payload(4)], options });

    await vi.waitFor(() => expect(events.executed).toHaveLength(4));
    expect(management.transactionWorker).toBe(firstWorker);
    expect(submitted).toEqual([0n, 1n, 2n, 3n]);
    // Events are forwarded once per transaction, not once per batch call.
    expect(events.sent).toHaveLength(4);
  });

  it("uses a separate worker per sender", async () => {
    const { mock, submitted } = mockNode();
    const management = new TransactionManagement(mock.config);
    const events = collectEvents(management);

    management.forSingleAccount({ sender: Account.generate(), data: [payload(1)], options });
    workers.push(management.transactionWorker);
    management.forSingleAccount({ sender: Account.generate(), data: [payload(2)], options });
    workers.push(management.transactionWorker);

    await vi.waitFor(() => expect(events.executed).toHaveLength(2));
    expect(workers[0]).not.toBe(workers[1]);
    expect(submitted).toEqual([0n, 0n]);
  });

  it("does not turn throwing management listeners into unhandled rejections", async () => {
    const { mock } = mockNode();
    const management = new TransactionManagement(mock.config);
    const events = collectEvents(management);
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => unhandled.push(reason);
    process.on("unhandledRejection", onUnhandled);
    try {
      management.on(TransactionWorkerEventsEnum.TransactionSent, () => {
        throw new Error("boom in management listener");
      });
      management.forSingleAccount({ sender: Account.generate(), data: [payload(1)], options });
      workers.push(management.transactionWorker);

      await vi.waitFor(() => expect(events.finished).toHaveLength(1));
      await new Promise((resolve) => {
        setTimeout(resolve, 20);
      });
      expect(events.executed).toHaveLength(1);
      expect(unhandled).toEqual([]);
    } finally {
      process.off("unhandledRejection", onUnhandled);
    }
  });
});
