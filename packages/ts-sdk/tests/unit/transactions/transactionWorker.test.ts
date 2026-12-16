// Copyright © Aptos Foundation
// SPDX-License-Identifier: Apache-2.0

import { beforeEach, describe, expect, it, vi } from "vitest";
import { Account } from "../../../src/account/Account.js";
import { AptosConfig } from "../../../src/api/aptosConfig.js";
import { generateTransaction, signAndSubmitTransaction } from "../../../src/internal/transactionSubmission.js";
import {
  TransactionWorker,
  TransactionWorkerEventsEnum,
} from "../../../src/transactions/management/transactionWorker.js";
import type { InputGenerateTransactionPayloadData } from "../../../src/transactions/types.js";
import { PendingTransactionResponse } from "../../../src/types/index.js";
import { Network } from "../../../src/utils/apiEndpoints.js";

vi.mock("../../../src/internal/transactionSubmission.js", () => ({
  generateTransaction: vi.fn(),
  signAndSubmitTransaction: vi.fn(),
}));

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((promiseResolve, promiseReject) => {
    resolve = promiseResolve;
    reject = promiseReject;
  });
  return { promise, resolve, reject };
}

const payload: InputGenerateTransactionPayloadData = {
  function: "0x1::aptos_account::transfer",
  functionArguments: ["0x1", 1],
};

function prepareWorker() {
  const worker = new TransactionWorker(new AptosConfig({ network: Network.LOCAL }), Account.generate());
  const submissionLoopWaiting = deferred<void>();

  vi.spyOn(worker.accountSequnceNumber, "nextSequenceNumber").mockResolvedValueOnce(0n);
  vi.mocked(generateTransaction).mockResolvedValue({} as never);
  // Resolves once the submission loop has handed the transaction off and is waiting for the next payload.
  const enqueue = worker.outstandingTransactions.enqueue.bind(worker.outstandingTransactions);
  vi.spyOn(worker.outstandingTransactions, "enqueue").mockImplementation((item) => {
    enqueue(item);
    submissionLoopWaiting.resolve();
  });
  worker.push(payload);
  const finishSubmissionLoop = { resolve: () => worker.stop() };

  return { worker, submissionLoopWaiting, finishSubmissionLoop };
}

describe("TransactionWorker", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("emits TransactionSent when a submission resolves while the producer is still running", async () => {
    const { worker, submissionLoopWaiting, finishSubmissionLoop } = prepareWorker();
    const pendingTransaction = deferred<PendingTransactionResponse>();
    const transactionSent = vi.fn();
    vi.mocked(signAndSubmitTransaction).mockReturnValue(pendingTransaction.promise);

    worker.on(TransactionWorkerEventsEnum.TransactionSent, transactionSent);
    let producerFinished = false;
    const producerPromise = worker.submitNextTransaction().finally(() => {
      producerFinished = true;
    });

    await submissionLoopWaiting.promise;
    pendingTransaction.resolve({ hash: "0x1" } as PendingTransactionResponse);
    await new Promise<void>((resolve) => {
      setTimeout(resolve, 0);
    });

    try {
      expect(transactionSent).toHaveBeenCalledWith({
        message: "transaction hash 0x1 has been committed to chain",
        transactionHash: "0x1",
      });
      expect(producerFinished).toBe(false);
    } finally {
      finishSubmissionLoop.resolve();
      await producerPromise;
    }
  });

  it("emits TransactionSendFailed when a submission rejects while the producer is still running", async () => {
    const { worker, submissionLoopWaiting, finishSubmissionLoop } = prepareWorker();
    const pendingTransaction = deferred<PendingTransactionResponse>();
    const error = new Error("submission failed");
    const transactionSendFailed = vi.fn();
    vi.mocked(signAndSubmitTransaction).mockReturnValue(pendingTransaction.promise);
    pendingTransaction.promise.catch(() => {});

    worker.on(TransactionWorkerEventsEnum.TransactionSendFailed, transactionSendFailed);
    let producerFinished = false;
    const producerPromise = worker.submitNextTransaction().finally(() => {
      producerFinished = true;
    });

    await submissionLoopWaiting.promise;
    pendingTransaction.reject(error);
    await new Promise<void>((resolve) => {
      setTimeout(resolve, 0);
    });

    try {
      expect(transactionSendFailed).toHaveBeenCalledWith({
        message: "failed to commit transaction 1 with error Error: submission failed",
        error,
        payload,
        options: undefined,
        sequenceNumber: 0n,
      });
      expect(producerFinished).toBe(false);
    } finally {
      finishSubmissionLoop.resolve();
      await producerPromise;
    }
  });

  it("handles errors thrown by submission event listeners", async () => {
    const { worker, submissionLoopWaiting, finishSubmissionLoop } = prepareWorker();
    const pendingTransaction = deferred<PendingTransactionResponse>();
    const listenerError = new Error("listener failed");
    const transactionSent = vi.fn(() => {
      throw listenerError;
    });
    vi.mocked(signAndSubmitTransaction).mockReturnValue(pendingTransaction.promise);

    worker.on(TransactionWorkerEventsEnum.TransactionSent, transactionSent);
    const producerPromise = worker.submitNextTransaction();

    await submissionLoopWaiting.promise;
    pendingTransaction.resolve({ hash: "0x1" } as PendingTransactionResponse);
    await new Promise<void>((resolve) => {
      setTimeout(resolve, 0);
    });

    try {
      expect(transactionSent).toHaveBeenCalledOnce();
    } finally {
      finishSubmissionLoop.resolve();
      await producerPromise;
    }
  });
});
