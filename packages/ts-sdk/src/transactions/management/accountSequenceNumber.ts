/**
 * A wrapper that handles and manages an account sequence number.
 *
 * Submit up to `maximumInFlight` transactions per account in parallel with a timeout of `sleepTime`
 * If local assumes `maximumInFlight` are in flight, determine the actual committed state from the network
 * If there are less than `maximumInFlight` due to some being committed, adjust the window
 * If `maximumInFlight` are in flight, wait `sleepTime` milliseconds before re-evaluating
 * If ever waiting more than `maxWaitTime` seconds restart the sequence number to the current on-chain state
 *
 * Assumptions:
 * Accounts are expected to be managed by a single AccountSequenceNumber and not used otherwise.
 * They are initialized to the current on-chain state, so if there are already transactions in
 * flight, they may take some time to reset.
 * Accounts are automatically initialized if not explicitly
 *
 * Notes:
 * This is co-routine safe, that is many async tasks can be reading from this concurrently.
 * The state of an account cannot be used across multiple AccountSequenceNumber services.
 * The synchronize method will create a barrier that prevents additional nextSequenceNumber
 * calls until it is complete.
 * This only manages the distribution of sequence numbers it does not help handle transaction
 * failures.
 * If a sequence number was handed out but its transaction was never submitted, call `releaseSequenceNumber`;
 * if the submission failed, call `resync`. Either way the account does not stay stuck behind a gap.
 * @group Implementation
 * @category Transactions
 */

import { AptosConfig } from "../../api/aptosConfig.js";
import { Account } from "../../account/index.js";
import { getInfo } from "../../internal/account.js";
import { nowInSeconds, sleep } from "../../utils/helpers.js";

/**
 * Represents an account's sequence number management for transaction handling on the Aptos blockchain.
 * This class provides methods to retrieve the next available sequence number, synchronize with the on-chain sequence number,
 * and manage local sequence numbers while ensuring thread safety.
 *
 * @param aptosConfig - The configuration settings for Aptos.
 * @param account - The account associated with the sequence number.
 * @param maxWaitTime - The maximum time, in seconds, to wait for a transaction to commit.
 * @param maximumInFlight - The maximum number of transactions that can be in flight at once.
 * @param sleepTime - The time, in milliseconds, to wait before re-checking the on-chain sequence number.
 * @group Implementation
 * @category Transactions
 */
export class AccountSequenceNumber {
  readonly aptosConfig: AptosConfig;

  readonly account: Account;

  // sequence number on chain
  lastUncommittedNumber: bigint | null = null;

  // local sequence number
  currentNumber: bigint | null = null;

  /**
   * We want to guarantee that we preserve ordering of workers to requests.
   *
   * `lock` is used to try to prevent multiple coroutines from accessing a shared resource at the same time,
   * which can result in race conditions and data inconsistency.
   * This code actually doesn't do it though, since we aren't giving out a slot, it is still somewhat a race condition.
   *
   * The ideal solution is likely that each thread grabs the next number from an incremental integer.
   * When they complete, they increment that number and that entity is able to enter the `lock`.
   * That would guarantee ordering.
   * @group Implementation
   * @category Transactions
   */
  lock = false;

  /**
   * Lowest handed-out sequence number that may not have reached the chain, or `null`. When set, the next
   * `nextSequenceNumber` call waits until the chain has caught up to it and restarts from the on-chain
   * sequence number. See `releaseSequenceNumber` and `resync`.
   */
  private resyncFrom: bigint | null = null;

  maxWaitTime: number;

  maximumInFlight: number;

  sleepTime: number;

  /**
   * Creates an instance of the class with the specified configuration and account details.
   * This constructor initializes the necessary parameters for managing Aptos transactions.
   *
   * @param aptosConfig - The configuration settings for Aptos.
   * @param account - The account associated with the Aptos transactions.
   * @param maxWaitTime - The maximum time to wait for in-flight transactions to commit before re-syncing with the
   * on-chain sequence number, in seconds.
   * @param maximumInFlight - The maximum number of transactions that can be in flight at the same time.
   * @param sleepTime - The time to sleep between on-chain sequence number checks, in milliseconds.
   * @group Implementation
   * @category Transactions
   */
  constructor(
    aptosConfig: AptosConfig,
    account: Account,
    maxWaitTime: number,
    maximumInFlight: number,
    sleepTime: number,
  ) {
    this.aptosConfig = aptosConfig;
    this.account = account;
    this.maxWaitTime = maxWaitTime;
    this.maximumInFlight = maximumInFlight;
    this.sleepTime = sleepTime;
  }

  /**
   * Returns the next available sequence number for this account.
   * This function ensures that the sequence number is updated and synchronized, handling potential delays in transaction commits.
   *
   * @returns {BigInt} The next available sequence number.
   * @throws Rethrows any error from looking up the account on chain (for example a network failure); no
   * sequence number is consumed in that case.
   * @group Implementation
   * @category Transactions
   */
  async nextSequenceNumber(): Promise<bigint | null> {
    while (this.lock) {
      await sleep(this.sleepTime);
    }

    this.lock = true;
    try {
      if (this.lastUncommittedNumber === null || this.currentNumber === null) {
        this.resyncFrom = null;
        await this.initialize();
      }
      while (this.resyncFrom !== null) {
        const target = this.resyncFrom;
        this.resyncFrom = null;
        try {
          await this.waitForChain(target);
          await this.initialize();
        } catch (error) {
          this.resync(target);
          throw error;
        }
      }

      if (this.currentNumber! - this.lastUncommittedNumber! >= this.maximumInFlight) {
        await this.waitForChain(this.currentNumber! - BigInt(this.maximumInFlight) + BigInt(1));
      }
      const nextNumber = this.currentNumber!;
      this.currentNumber! += BigInt(1);
      return nextNumber;
    } finally {
      this.lock = false;
    }
  }

  /**
   * Gives back a sequence number returned by `nextSequenceNumber` whose transaction was never submitted (for
   * example because it could not be built).
   *
   * If it is the most recently handed-out number, the next `nextSequenceNumber` call reuses it. Otherwise later
   * numbers are already in use, so this behaves like `resync`.
   *
   * @param sequenceNumber - The unused sequence number.
   * @group Implementation
   * @category Transactions
   */
  releaseSequenceNumber(sequenceNumber: bigint): void {
    if (this.currentNumber !== null && this.currentNumber === sequenceNumber + BigInt(1)) {
      this.currentNumber = sequenceNumber;
      return;
    }
    this.resync(sequenceNumber);
  }

  /**
   * Marks a handed-out sequence number whose submission failed, so it may or may not be on chain.
   *
   * The next `nextSequenceNumber` call waits until the on-chain sequence number reaches `sequenceNumber` (that is,
   * every earlier transaction has committed, or `maxWaitTime` seconds have passed) and then continues from the
   * on-chain sequence number instead of leaving a permanent gap.
   *
   * @param sequenceNumber - The sequence number whose submission failed.
   * @group Implementation
   * @category Transactions
   */
  resync(sequenceNumber: bigint): void {
    if (this.currentNumber === null) return;
    if (this.resyncFrom === null || sequenceNumber < this.resyncFrom) {
      this.resyncFrom = sequenceNumber;
    }
  }

  /**
   * Polls the chain every `sleepTime` milliseconds until its sequence number reaches `target`, re-initializing from
   * the on-chain state once `maxWaitTime` seconds have elapsed. Must be called while holding `lock`.
   */
  private async waitForChain(target: bigint): Promise<void> {
    await this.update();
    const startTime = nowInSeconds();
    while (this.lastUncommittedNumber! < target) {
      await sleep(this.sleepTime);
      if (nowInSeconds() - startTime > this.maxWaitTime) {
        console.warn(
          `Waited over ${this.maxWaitTime} seconds for a transaction to commit, re-syncing ${this.account.accountAddress.toString()}`,
        );
        await this.initialize();
        return;
      }
      await this.update();
    }
  }

  /**
   * Initializes this account with the sequence number on chain.
   *
   * @returns {Promise<void>} A promise that resolves when the account has been initialized.
   *
   * @throws {Error} Throws an error if the account information cannot be retrieved.
   * @group Implementation
   * @category Transactions
   */
  async initialize(): Promise<void> {
    const { sequence_number: sequenceNumber } = await getInfo({
      aptosConfig: this.aptosConfig,
      accountAddress: this.account.accountAddress,
    });
    this.currentNumber = BigInt(sequenceNumber);
    this.lastUncommittedNumber = BigInt(sequenceNumber);
  }

  /**
   * Updates this account's sequence number with the one on-chain.
   *
   * @returns The on-chain sequence number for this account.
   * @group Implementation
   * @category Transactions
   */
  async update(): Promise<bigint> {
    const { sequence_number: sequenceNumber } = await getInfo({
      aptosConfig: this.aptosConfig,
      accountAddress: this.account.accountAddress,
    });
    this.lastUncommittedNumber = BigInt(sequenceNumber);
    return this.lastUncommittedNumber;
  }

  /**
   * Synchronizes the local sequence number with the sequence number on-chain for the specified account.
   * This function polls the network until all submitted transactions have either been committed or until the maximum wait time has elapsed.
   *
   * @throws {Error} Throws an error if there is an issue synchronizing the account sequence number with the one on-chain.
   * @group Implementation
   * @category Transactions
   */
  async synchronize(): Promise<void> {
    if (this.lastUncommittedNumber === this.currentNumber) return;

    while (this.lock) {
      await sleep(this.sleepTime);
    }

    this.lock = true;

    try {
      await this.update();
      const startTime = nowInSeconds();
      while (this.lastUncommittedNumber !== this.currentNumber) {
        if (nowInSeconds() - startTime > this.maxWaitTime) {
          console.warn(
            `Waited over ${this.maxWaitTime} seconds for a transaction to commit, re-syncing ${this.account.accountAddress.toString()}`,
          );
          await this.initialize();
        } else {
          await sleep(this.sleepTime);
          await this.update();
        }
      }
    } catch (e) {
      console.error("error in synchronizing this account sequence number with the one on chain", e);
    } finally {
      this.lock = false;
    }
  }
}
