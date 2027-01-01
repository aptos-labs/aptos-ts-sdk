import { EventEmitter } from "eventemitter3";
import { AptosConfig } from "../../api/aptosConfig.js";
import { Account } from "../../account/index.js";
import { waitForTransaction } from "../../internal/transaction.js";
import { generateTransaction, signAndSubmitTransaction } from "../../internal/transactionSubmission.js";
import { PendingTransactionResponse, TransactionResponse } from "../../types/index.js";
import { InputGenerateTransactionOptions, InputGenerateTransactionPayloadData } from "../types.js";
import { AccountSequenceNumber } from "./accountSequenceNumber.js";
import { AsyncQueue, AsyncQueueCancelledError } from "./asyncQueue.js";
import { SimpleTransaction } from "../instances/simpleTransaction.js";

/**
 * Maximum number of transactions to keep in the history arrays to prevent unbounded memory growth.
 * When this limit is exceeded, the oldest entries are removed.
 */
const MAX_TRANSACTION_HISTORY_SIZE = 10000;

/**
 * @group Implementation
 * @category Transactions
 */
export const promiseFulfilledStatus = "fulfilled";

/**
 * Events emitted by the transaction worker during its operation, allowing the dapp to respond to various transaction states.
 * @group Implementation
 * @category Transactions
 */
export enum TransactionWorkerEventsEnum {
  // fired after a transaction gets sent to the chain
  TransactionSent = "transactionSent",
  // fired if there is an error sending the transaction to the chain
  TransactionSendFailed = "transactionSendFailed",
  // fired when a single transaction has executed successfully
  TransactionExecuted = "transactionExecuted",
  // fired if a single transaction fails in execution
  TransactionExecutionFailed = "transactionExecutionFailed",
  // fired when every pushed payload has been sent (or failed to send) and every sent transaction has been checked
  ExecutionFinish = "executionFinish",
}

/**
 * Defines the events emitted by the transaction worker during various stages of transaction processing. *
 * @group Implementation
 * @category Transactions
 */
export interface TransactionWorkerEvents {
  transactionSent: (data: SuccessEventData) => void;
  transactionSendFailed: (data: FailureEventData) => void;
  transactionExecuted: (data: SuccessEventData) => void;
  transactionExecutionFailed: (data: FailureEventData) => void;
  executionFinish: (data: ExecutionFinishEventData) => void;
}

/**
 * The payload for when the worker has finished its job.
 * @group Implementation
 * @category Transactions
 */
export type ExecutionFinishEventData = {
  message: string;
};

/**
 * The payload for a success event.
 * @group Implementation
 * @category Transactions
 */
export type SuccessEventData = {
  message: string;
  transactionHash: string;
};

/**
 * The payload for a failure event.
 * @group Implementation
 * @category Transactions
 */
export type FailureEventData = {
  message: string;
  error: string;
  /**
   * For `transactionSendFailed`: the payload that could not be sent, so it can be pushed again.
   */
  payload?: InputGenerateTransactionPayloadData;
  /**
   * For `transactionSendFailed`: the options the payload was pushed with.
   */
  options?: InputGenerateTransactionOptions;
  /**
   * The sequence number the transaction was built with, if one had been assigned.
   */
  sequenceNumber?: bigint;
};

/**
 * TransactionWorker provides a simple framework for receiving payloads to be processed.
 *
 * Once one `start()` the process and pushes a new transaction, the worker takes the payload off the queue,
 * acquires the current account's next sequence number (by using the AccountSequenceNumber class),
 * generates a signed transaction and pushes an async submission process into the `outstandingTransactions` queue.
 * Payloads pushed at any time while the worker is running are picked up.
 * At the same time, the worker processes transactions by reading the `outstandingTransactions` queue, it
 * 1) waits for resolution of the submission process or get pre-execution validation error
 * and 2) waits for the resolution of the execution process or get an execution error.
 * The worker fires events for any submission and/or execution success and/or failure. A payload that cannot be
 * built or submitted fires `TransactionSendFailed` (with the payload attached) and the worker moves on to the next one.
 * @group Implementation
 * @category Transactions
 */
export class TransactionWorker extends EventEmitter<TransactionWorkerEvents> {
  readonly aptosConfig: AptosConfig;

  readonly account: Account;

  // current account sequence number
  // TODO: Rename Sequnce -> Sequence
  readonly accountSequnceNumber: AccountSequenceNumber;

  readonly taskQueue: AsyncQueue<() => Promise<void>> = new AsyncQueue<() => Promise<void>>();

  // process has started
  started: boolean;

  /**
   * transactions payloads waiting to be generated and signed
   *
   * TODO support entry function payload from ABI builder
   * @group Implementation
   * @category Transactions
   */
  transactionsQueue = new AsyncQueue<
    [InputGenerateTransactionPayloadData, InputGenerateTransactionOptions | undefined]
  >();

  /**
   * signed transactions waiting to be submitted
   * @group Implementation
   * @category Transactions
   */
  outstandingTransactions = new AsyncQueue<[Promise<PendingTransactionResponse>, bigint]>();

  /**
   * transactions that have been submitted to chain.
   * Limited to MAX_TRANSACTION_HISTORY_SIZE entries to prevent unbounded memory growth.
   * @group Implementation
   * @category Transactions
   */
  sentTransactions: Array<[string, bigint, any]> = [];

  /**
   * transactions that have been committed to chain.
   * Limited to MAX_TRANSACTION_HISTORY_SIZE entries to prevent unbounded memory growth.
   * @group Implementation
   * @category Transactions
   */
  executedTransactions: Array<[string, bigint, any]> = [];

  /**
   * Incremented by `stop()` so loops started by an earlier `start()` exit.
   */
  private generation = 0;

  /**
   * Payloads pushed with `push()` that have not yet been submitted or reported as failed.
   */
  private unsubmittedPayloads = 0;

  /**
   * Number of submitted transactions that `processTransactions` is currently checking.
   */
  private transactionsBeingChecked = 0;

  /**
   * Number of transactions handled since the last `ExecutionFinish` event.
   */
  private handledSinceFinish = 0;

  /**
   * Emits an event, ignoring errors thrown by listeners so they cannot break the worker's loops.
   * @private
   */
  private safeEmit<T extends keyof TransactionWorkerEvents>(
    event: T,
    data: Parameters<TransactionWorkerEvents[T]>[0],
  ): void {
    try {
      (this.emit as (e: T, d: typeof data) => boolean)(event, data);
    } catch {
      // Listener errors are the caller's concern and must not stop transaction processing.
    }
  }

  /**
   * Emits `ExecutionFinish` once every pushed payload has been sent or has failed and every sent
   * transaction has been checked.
   * @private
   */
  private maybeEmitExecutionFinish(): void {
    if (
      this.handledSinceFinish === 0 ||
      this.unsubmittedPayloads > 0 ||
      this.transactionsBeingChecked > 0 ||
      !this.transactionsQueue.isEmpty() ||
      !this.outstandingTransactions.isEmpty()
    ) {
      return;
    }
    const handled = this.handledSinceFinish;
    this.handledSinceFinish = 0;
    this.safeEmit(TransactionWorkerEventsEnum.ExecutionFinish, {
      message: `execute ${handled} transactions finished`,
    });
  }

  /**
   * Reports a payload that could not be sent and lets `ExecutionFinish` fire if it was the last one.
   * @private
   */
  private reportSendFailure(
    error: any,
    payload: InputGenerateTransactionPayloadData,
    options: InputGenerateTransactionOptions | undefined,
    sequenceNumber: bigint | undefined,
  ): void {
    if (sequenceNumber !== undefined) {
      this.addToTransactionHistory(this.sentTransactions, ["rejected", sequenceNumber, error]);
    }
    this.safeEmit(TransactionWorkerEventsEnum.TransactionSendFailed, {
      message: `failed to commit transaction ${this.sentTransactions.length} with error ${error}`,
      error,
      payload,
      options,
      sequenceNumber,
    });
  }

  /**
   * Adds a transaction to the history array while enforcing the maximum size limit.
   * Removes the oldest entries when the limit is exceeded.
   * @private
   */
  private addToTransactionHistory(history: Array<[string, bigint, any]>, entry: [string, bigint, any]): void {
    history.push(entry);
    // Remove oldest entries if we exceed the limit (remove ~10% when triggered)
    if (history.length > MAX_TRANSACTION_HISTORY_SIZE) {
      const removeCount = Math.ceil(MAX_TRANSACTION_HISTORY_SIZE * 0.1);
      history.splice(0, removeCount);
    }
  }

  /**
   * Emits the submission result as soon as the pending transaction settles.
   * @private
   */
  private trackTransactionSubmission(
    pendingTransaction: Promise<PendingTransactionResponse>,
    sequenceNumber: bigint,
    payload: InputGenerateTransactionPayloadData,
    options: InputGenerateTransactionOptions | undefined,
  ): void {
    pendingTransaction.then(
      (transaction) => {
        this.addToTransactionHistory(this.sentTransactions, [transaction.hash, sequenceNumber, null]);
        this.safeEmit(TransactionWorkerEventsEnum.TransactionSent, {
          message: `transaction hash ${transaction.hash} has been committed to chain`,
          transactionHash: transaction.hash,
        });
      },
      (error) => {
        // The chain did not accept this sequence number; later ones would wait behind the gap forever,
        // so re-sync with the chain before handing out more.
        this.accountSequnceNumber.resync(sequenceNumber);
        this.reportSendFailure(error, payload, options, sequenceNumber);
      },
    );
  }

  /**
   * Initializes a new instance of the class, providing a framework for receiving payloads to be processed.
   *
   * @param aptosConfig - A configuration object for Aptos.
   * @param account - The account that will be used for sending transactions.
   * @param maxWaitTime - The maximum wait time to wait before re-syncing the sequence number to the current on-chain state,
   * default is 30 seconds.
   * @param maximumInFlight - The maximum number of transactions that can be submitted per account, default is 100.
   * @param sleepTime - The time to wait in milliseconds between on-chain sequence number checks while the maximum number
   * of transactions are in flight, default is 250 milliseconds.
   * @group Implementation
   * @category Transactions
   */
  constructor(
    aptosConfig: AptosConfig,
    account: Account,
    maxWaitTime: number = 30,
    maximumInFlight: number = 100,
    sleepTime: number = 250,
  ) {
    super();
    this.aptosConfig = aptosConfig;
    this.account = account;
    this.started = false;
    this.accountSequnceNumber = new AccountSequenceNumber(
      aptosConfig,
      account,
      maxWaitTime,
      maximumInFlight,
      sleepTime,
    );
  }

  /**
   * Takes payloads off the transactions queue one at a time, assigns each the account's next sequence number,
   * generates and signs the transaction and submits it, adding the pending submission to the outstanding
   * transaction queue for processing. Waits for new payloads when the queue is empty and runs until `stop()`.
   *
   * A payload that cannot be built or submitted (including a failed sequence number lookup) emits
   * `TransactionSendFailed` with the payload attached; its sequence number is given back so no gap is left,
   * and the loop continues with the next payload. This method does not throw.
   *
   * @event TransactionWorkerEventsEnum.TransactionSent - Emitted when a transaction is sent to the chain.
   * @event TransactionWorkerEventsEnum.TransactionSendFailed - Emitted when a transaction fails to send.
   * @group Implementation
   * @category Transactions
   */
  async submitNextTransaction() {
    const { generation } = this;
    while (this.generation === generation) {
      let transactionData: InputGenerateTransactionPayloadData;
      let options: InputGenerateTransactionOptions | undefined;
      try {
        [transactionData, options] = await this.transactionsQueue.dequeue();
      } catch {
        // The queue was cancelled by `stop()`.
        return;
      }
      if (this.generation !== generation) return;
      try {
        await this.submitPayload(transactionData, options, generation);
      } finally {
        if (this.generation === generation) {
          if (this.unsubmittedPayloads > 0) this.unsubmittedPayloads -= 1;
          this.maybeEmitExecutionFinish();
        }
      }
    }
  }

  /**
   * Assigns a sequence number to one payload, builds and submits it. Never throws.
   * @private
   */
  private async submitPayload(
    transactionData: InputGenerateTransactionPayloadData,
    options: InputGenerateTransactionOptions | undefined,
    generation: number,
  ): Promise<void> {
    let sequenceNumber: bigint | null = null;
    let transaction: SimpleTransaction;
    try {
      sequenceNumber = await this.accountSequnceNumber.nextSequenceNumber();
      if (sequenceNumber === null) {
        throw new Error(`Unable to get a sequence number for ${this.account.accountAddress.toString()}`);
      }
      transaction = await this.buildTransaction(transactionData, options, sequenceNumber);
    } catch (error: any) {
      if (sequenceNumber !== null) this.accountSequnceNumber.releaseSequenceNumber(sequenceNumber);
      this.handledSinceFinish += 1;
      this.reportSendFailure(error, transactionData, options, sequenceNumber ?? undefined);
      return;
    }
    if (this.generation !== generation) {
      // Stopped while this payload was being prepared: do not send it.
      this.accountSequnceNumber.releaseSequenceNumber(sequenceNumber);
      return;
    }
    const pendingTransaction = signAndSubmitTransaction({
      aptosConfig: this.aptosConfig,
      transaction,
      signer: this.account,
    });
    this.trackTransactionSubmission(pendingTransaction, sequenceNumber, transactionData, options);
    this.outstandingTransactions.enqueue([pendingTransaction, sequenceNumber]);
  }

  /**
   * Reads the outstanding transaction queue and checks each successfully submitted transaction's execution status.
   * Transactions are checked concurrently, so their events can arrive in a different order than they were sent.
   * Runs concurrently with `submitNextTransaction` until `stop()`. This method does not throw.
   *
   * @event TransactionWorkerEventsEnum.TransactionExecuted - Emitted when a transaction executes successfully.
   * @event TransactionWorkerEventsEnum.TransactionExecutionFailed - Emitted when a transaction fails during execution.
   * @event TransactionWorkerEventsEnum.ExecutionFinish - Emitted once every pushed payload has been sent (or failed)
   * and every sent transaction has been checked.
   * @group Implementation
   * @category Transactions
   */
  async processTransactions() {
    const { generation } = this;
    const checks = new Set<Promise<void>>();
    while (this.generation === generation) {
      let outstanding: [Promise<PendingTransactionResponse>, bigint];
      try {
        outstanding = await this.outstandingTransactions.dequeue();
      } catch {
        // The queue was cancelled by `stop()`.
        break;
      }
      // Check transactions concurrently, so that one that never commits does not hold up the others. The number
      // of transactions in flight is already limited by `AccountSequenceNumber`.
      this.transactionsBeingChecked += 1;
      const check = this.checkOutstandingTransaction(...outstanding).finally(() => {
        checks.delete(check);
        if (this.generation !== generation) return;
        this.transactionsBeingChecked -= 1;
        this.handledSinceFinish += 1;
        this.maybeEmitExecutionFinish();
      });
      checks.add(check);
    }
    await Promise.all(checks);
  }

  /**
   * Waits for one submission and, if it was accepted, for its execution. Never throws.
   * @private
   */
  private async checkOutstandingTransaction(
    pendingTransaction: Promise<PendingTransactionResponse>,
    sequenceNumber: bigint,
  ): Promise<void> {
    const [sentTransaction] = await Promise.allSettled([pendingTransaction]);
    if (sentTransaction.status !== promiseFulfilledStatus) {
      // Already reported by `trackTransactionSubmission`.
      return;
    }
    try {
      await this.checkTransaction(sentTransaction, sequenceNumber);
    } catch {
      // checkTransaction reports execution failures through events; nothing else to do here.
    }
  }

  /**
   * Once a transaction has been sent to the chain, this function checks for its execution status.
   * @param sentTransaction - The transaction that was sent to the chain and is now waiting to be executed.
   * @param sequenceNumber - The account's sequence number that was sent with the transaction.
   * @group Implementation
   * @category Transactions
   */
  async checkTransaction(sentTransaction: PromiseFulfilledResult<PendingTransactionResponse>, sequenceNumber: bigint) {
    try {
      const waitFor: Array<Promise<TransactionResponse>> = [];
      waitFor.push(waitForTransaction({ aptosConfig: this.aptosConfig, transactionHash: sentTransaction.value.hash }));
      const sentTransactions = await Promise.allSettled(waitFor);

      for (let i = 0; i < sentTransactions.length; i += 1) {
        const executedTransaction = sentTransactions[i];
        if (executedTransaction.status === promiseFulfilledStatus) {
          // transaction executed to chain
          this.addToTransactionHistory(this.executedTransactions, [
            executedTransaction.value.hash,
            sequenceNumber,
            null,
          ]);
          this.safeEmit(TransactionWorkerEventsEnum.TransactionExecuted, {
            message: `transaction hash ${executedTransaction.value.hash} has been executed on chain`,
            transactionHash: sentTransaction.value.hash,
          });
        } else {
          // transaction execution failed
          this.addToTransactionHistory(this.executedTransactions, [
            executedTransaction.status,
            sequenceNumber,
            executedTransaction.reason,
          ]);
          this.safeEmit(TransactionWorkerEventsEnum.TransactionExecutionFailed, {
            message: `failed to execute transaction ${this.executedTransactions.length} with error ${executedTransaction.reason}`,
            error: executedTransaction.reason,
          });
        }
      }
    } catch (error: any) {
      throw new Error(`Check transaction failed for ${this.account.accountAddress.toString()} with error ${error}`);
    }
  }

  /**
   * Pushes a transaction to the transactions queue for processing.
   *
   * @param transactionData - The transaction payload containing necessary details.
   * @param transactionData.abi - For all entry function payloads, the ABI to skip remote ABI lookups.
   * @param options - Optional parameters for transaction configuration.
   * @param options.maxGasAmount - Maximum gas amount for the transaction.
   * @param options.gasUnitPrice - Gas unit price for the transaction.
   * @param options.expireTimestamp - Expiration timestamp on the transaction.
   * @param options.accountSequenceNumber - The sequence number for the transaction.
   * @group Implementation
   * @category Transactions
   */
  async push(
    transactionData: InputGenerateTransactionPayloadData,
    options?: InputGenerateTransactionOptions,
  ): Promise<void> {
    this.unsubmittedPayloads += 1;
    this.transactionsQueue.enqueue([transactionData, options]);
  }

  /**
   * Generates a signed transaction that can be submitted to the chain.
   *
   * @param account - An Aptos account used as the sender of the transaction.
   * @param sequenceNumber - A sequence number the transaction will be generated with.
   * @returns A signed transaction object or undefined if the transaction queue is empty.
   * @group Implementation
   * @category Transactions
   */
  async generateNextTransaction(account: Account, sequenceNumber: bigint): Promise<SimpleTransaction | undefined> {
    if (this.transactionsQueue.isEmpty()) return undefined;
    const [transactionData, options] = await this.transactionsQueue.dequeue();
    return this.buildTransaction(transactionData, options, sequenceNumber, account);
  }

  /**
   * Builds the transaction for one payload with the given sequence number.
   * @private
   */
  private buildTransaction(
    transactionData: InputGenerateTransactionPayloadData,
    options: InputGenerateTransactionOptions | undefined,
    sequenceNumber: bigint,
    account: Account = this.account,
  ): Promise<SimpleTransaction> {
    return generateTransaction({
      aptosConfig: this.aptosConfig,
      sender: account.accountAddress,
      data: transactionData,
      options: { ...options, accountSequenceNumber: sequenceNumber, replayProtectionNonce: undefined },
    });
  }

  /**
   * Starts transaction submission and processing by running the queued tasks concurrently until the worker is
   * stopped. Resolves once the task queue is cancelled and every started task has finished; it does not reject.
   *
   * @group Implementation
   * @category Transactions
   */
  async run() {
    const running: Promise<void>[] = [];
    try {
      while (!this.taskQueue.isCancelled()) {
        const task = await this.taskQueue.dequeue();
        running.push(
          Promise.resolve()
            .then(task)
            .catch((error) => {
              console.error(`Transaction worker task failed for ${this.account.accountAddress.toString()}`, error);
            }),
        );
      }
    } catch (error: any) {
      if (!(error instanceof AsyncQueueCancelledError)) {
        console.error(`Transaction worker stopped unexpectedly for ${this.account.accountAddress.toString()}`, error);
      }
    }
    await Promise.all(running);
  }

  /**
   * Starts the transaction management process: payloads already pushed and any pushed later are submitted
   * until `stop()` is called.
   *
   * @throws {Error} Throws an error if the worker has already started.
   * @group Implementation
   * @category Transactions
   */
  start() {
    if (this.started) {
      throw new Error("worker has already started");
    }
    this.started = true;
    // The tasks start asynchronously; skip them if `stop()` was called in the meantime.
    const { generation } = this;
    this.taskQueue.enqueue(async () => {
      if (this.generation === generation) await this.submitNextTransaction();
    });
    this.taskQueue.enqueue(async () => {
      if (this.generation === generation) await this.processTransactions();
    });
    // run() does not reject; the catch is a safety net so a bug can never surface as an unhandled rejection.
    this.run().catch(() => {});
  }

  /**
   * Stops the transaction management process. No further transactions are submitted: payloads still in the queue
   * are dropped, a payload that is being prepared is not sent, and the worker stops checking outstanding
   * transactions. Submissions already sent to the chain still emit `TransactionSent` / `TransactionSendFailed`.
   *
   * @throws {Error} Throws an error if the worker has already stopped.
   * @group Implementation
   * @category Transactions
   */
  stop() {
    if (this.taskQueue.isCancelled()) {
      throw new Error("worker has already stopped");
    }
    this.started = false;
    this.generation += 1;
    this.unsubmittedPayloads = 0;
    this.handledSinceFinish = 0;
    this.transactionsBeingChecked = 0;
    this.taskQueue.cancel();
    this.transactionsQueue.cancel();
    this.outstandingTransactions.cancel();
  }
}
