// Copyright © Aptos Foundation
// SPDX-License-Identifier: Apache-2.0

/**
 * This file contains the underlying implementations for exposed API surface in
 * the {@link api/transaction}. By moving the methods out into a separate file,
 * other namespaces and processes can access these methods without depending on the entire
 * transaction namespace and without having a dependency cycle error.
 * @group Implementation
 */

import { AptosConfig } from "../api/aptosConfig.js";
import { getAptosFullNode, paginateWithCursor } from "../client/index.js";
import { AptosApiError } from "../errors/index.js";
import {
  TransactionResponseType,
  type AnyNumber,
  type ClientConfig,
  type GasEstimation,
  type HexInput,
  type PaginationArgs,
  type TransactionResponse,
  type WriteSetChange,
  type WriteSetChangeDeleteTableItem,
  type WriteSetChangeWriteTableItem,
  WaitForTransactionOptions,
  CommittedTransactionResponse,
  Block,
} from "../types/index.js";
import {
  AptosApiType,
  DEFAULT_INDEXER_SYNC_TIMEOUT_SEC,
  DEFAULT_REQUEST_TIMEOUT_MS,
  DEFAULT_TXN_TIMEOUT_SEC,
  ProcessorType,
} from "../utils/const.js";
import { getErrorMessage, monotonicNowMs, sleep } from "../utils/helpers.js";
import { endpointCacheKey, memoizeAsync } from "../utils/memoize.js";
import { getIndexerLastSuccessVersion, getProcessorStatus } from "./general.js";
import { getTableItemsData, getTableItemsMetadata } from "./table.js";

/**
 * Retrieve a list of transactions based on the specified options.
 *
 * @param {Object} args - The parameters for retrieving transactions.
 * @param {Object} args.aptosConfig - The configuration object for Aptos.
 * @param {Object} args.options - The options for pagination.
 * @param {number} args.options.offset - The number of transactions to skip before starting to collect the result set.
 * @param {number} args.options.limit - The maximum number of transactions to return.
 * @group Implementation
 */
export async function getTransactions(args: {
  aptosConfig: AptosConfig;
  options?: PaginationArgs;
}): Promise<TransactionResponse[]> {
  const { aptosConfig, options } = args;
  return paginateWithCursor<{}, TransactionResponse[]>({
    aptosConfig,
    originMethod: "getTransactions",
    path: "transactions",
    params: { start: options?.offset, limit: options?.limit },
  });
}

/**
 * Retrieves the estimated gas price for transactions on the Aptos network.
 * This function helps users understand the current gas price, which is essential for transaction planning and cost estimation.
 *
 * @param args - The configuration parameters for the Aptos network.
 * @param args.aptosConfig - The configuration object containing network details.
 * @group Implementation
 */
export async function getGasPriceEstimation(args: { aptosConfig: AptosConfig }) {
  const { aptosConfig } = args;

  return memoizeAsync(
    async () => {
      const { data } = await getAptosFullNode<{}, GasEstimation>({
        aptosConfig,
        originMethod: "getGasPriceEstimation",
        path: "estimate_gas_price",
      });
      return data;
    },
    endpointCacheKey("gas-price", aptosConfig),
    1000 * 60 * 5, // 5 minutes
  )();
}

/**
 * Retrieves the transaction details associated with a specific ledger version.
 *
 * @param args - The arguments for the transaction retrieval.
 * @param args.aptosConfig - The configuration settings for the Aptos client.
 * @param args.ledgerVersion - The ledger version for which to retrieve the transaction.
 * @returns The transaction details for the specified ledger version.
 * @group Implementation
 */
export async function getTransactionByVersion(args: {
  aptosConfig: AptosConfig;
  ledgerVersion: AnyNumber;
}): Promise<TransactionResponse> {
  const { aptosConfig, ledgerVersion } = args;
  const { data } = await getAptosFullNode<{}, TransactionResponse>({
    aptosConfig,
    originMethod: "getTransactionByVersion",
    path: `transactions/by_version/${ledgerVersion}`,
  });
  return data;
}

/**
 * Retrieves transaction details using the specified transaction hash.
 *
 * @param args - The arguments for retrieving the transaction.
 * @param args.aptosConfig - The configuration settings for the Aptos client.
 * @param args.transactionHash - The hash of the transaction to retrieve.
 * @param args.overrides - Optional client settings for this request, e.g. `requestTimeoutMs`.
 * @returns A promise that resolves to the transaction details.
 * @group Implementation
 */
export async function getTransactionByHash(args: {
  aptosConfig: AptosConfig;
  transactionHash: HexInput;
  overrides?: ClientConfig;
}): Promise<TransactionResponse> {
  const { aptosConfig, transactionHash, overrides } = args;
  const { data } = await getAptosFullNode<{}, TransactionResponse>({
    aptosConfig,
    path: `transactions/by_hash/${transactionHash}`,
    originMethod: "getTransactionByHash",
    overrides,
  });
  return data;
}

/**
 * Checks if a transaction is currently pending based on its hash.
 * This function helps determine the status of a transaction in the Aptos network.
 *
 * @param args - The arguments for checking the transaction status.
 * @param args.aptosConfig - The configuration settings for connecting to the Aptos network.
 * @param args.transactionHash - The hash of the transaction to check.
 * @returns A boolean indicating whether the transaction is pending.
 * @throws An error if the transaction cannot be retrieved due to reasons other than a 404 status.
 * @group Implementation
 */
export async function isTransactionPending(args: {
  aptosConfig: AptosConfig;
  transactionHash: HexInput;
}): Promise<boolean> {
  const { aptosConfig, transactionHash } = args;
  try {
    const transaction = await getTransactionByHash({ aptosConfig, transactionHash });
    return transaction.type === TransactionResponseType.Pending;
  } catch (e: any) {
    if (e?.status === 404) {
      return true;
    }
    throw e;
  }
}

/**
 * Waits for a transaction to be confirmed by its hash.
 * This function allows you to monitor the status of a transaction until it is finalized.
 *
 * @param args - The arguments for the function.
 * @param args.aptosConfig - The configuration settings for the Aptos client.
 * @param args.transactionHash - The hash of the transaction to wait for.
 * @param args.overrides - Optional client settings for this request, e.g. `requestTimeoutMs`.
 * @group Implementation
 */
export async function longWaitForTransaction(args: {
  aptosConfig: AptosConfig;
  transactionHash: HexInput;
  overrides?: ClientConfig;
}): Promise<TransactionResponse> {
  const { aptosConfig, transactionHash, overrides } = args;
  const { data } = await getAptosFullNode<{}, TransactionResponse>({
    aptosConfig,
    path: `transactions/wait_by_hash/${transactionHash}`,
    originMethod: "longWaitForTransaction",
    overrides,
  });
  return data;
}

/** First delay between polls in `waitForTransaction`; each delay is 1.5 times the one before. */
const WAIT_INITIAL_BACKOFF_MS = 200;
const WAIT_BACKOFF_MULTIPLIER = 1.5;
const WAIT_MAX_BACKOFF_MS = 2000;

/** How long `waitForTransaction`'s last lookup, which starts at the deadline, may take. */
const WAIT_FINAL_POLL_TIMEOUT_MS = 2000;

/**
 * Whether a failed transaction lookup is worth repeating: the transaction is not known yet (404), the node is slow,
 * overloaded or failing (408, 429, 5xx), or no response arrived at all. Other 4xx responses will not change.
 */
export function isRetryableLookupError(error: unknown): boolean {
  if (!(error instanceof AptosApiError)) return true;
  const { status } = error;
  return status === 404 || status === 408 || status === 429 || status < 400 || status >= 500;
}

/**
 * Waits for a transaction to be confirmed on the blockchain and handles potential errors during the process.
 * This function allows you to monitor the status of a transaction until it is either confirmed or fails.
 *
 * Lookups that fail because of the network, a 404, 408, 429 or 5xx response are repeated until the timeout. The
 * timeout also bounds each request and delay, and the transaction is looked up one last time when it expires (that
 * lookup may take up to 2 more seconds). A timeout does not mean that the transaction failed: until its expiration
 * timestamp passes it can still be committed.
 *
 * @param args - The arguments for waiting for a transaction.
 * @param args.aptosConfig - The configuration settings for Aptos.
 * @param args.transactionHash - The hash of the transaction to wait for.
 * @param args.options - Optional settings for waiting, including timeout and success check.
 * @param args.options.timeoutSecs - The maximum time to wait for the transaction in seconds. Defaults to a predefined value.
 * @param args.options.checkSuccess - A flag indicating whether to check the success status of the transaction. Defaults to true.
 * @returns A promise that resolves to the transaction response once the transaction is confirmed.
 * @throws WaitForTransactionError if the transaction times out or remains pending.
 * @throws AptosApiError if a lookup is rejected, or if every lookup failed until the timeout (e.g. 404).
 * @throws FailedTransactionError if the transaction fails.
 * @group Implementation
 */
export async function waitForTransaction(args: {
  aptosConfig: AptosConfig;
  transactionHash: HexInput;
  options?: WaitForTransactionOptions;
}): Promise<CommittedTransactionResponse> {
  const { aptosConfig, transactionHash, options } = args;
  const timeoutSecs = options?.timeoutSecs ?? DEFAULT_TXN_TIMEOUT_SEC;
  const checkSuccess = options?.checkSuccess ?? true;

  // Throws if no fullnode URL is configured, which must not be mistaken for a network error and retried.
  aptosConfig.getRequestUrl(AptosApiType.FULLNODE);

  const deadline = monotonicNowMs() + timeoutSecs * 1000;
  const remainingMs = () => Math.ceil(deadline - monotonicNowMs());
  const configuredTimeoutMs = aptosConfig.clientConfig?.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;

  let isPending = true;
  let lastTxn: TransactionResponse | undefined;
  let lastError: unknown;
  let backoffIntervalMs = WAIT_INITIAL_BACKOFF_MS;

  // A response is "settled" when the fullnode has populated the execution result.
  // There is a window where `type` flips to a committed variant (e.g. User) before
  // `success`/`vm_status` are filled in — during that window we must keep polling,
  // not treat the partial response as a failure.
  function isUnsettled(txn: TransactionResponse | undefined): boolean {
    if (txn === undefined) return true;
    if (txn.type === TransactionResponseType.Pending) return true;
    return (txn as { success?: boolean }).success === undefined;
  }

  /** Looks the transaction up once, recording the result. Only rethrows errors that retrying cannot fix. */
  async function poll(lookup: typeof getTransactionByHash, requestTimeoutMs: number): Promise<void> {
    try {
      lastTxn = await lookup({ aptosConfig, transactionHash, overrides: { requestTimeoutMs } });
      lastError = undefined;
      isPending = isUnsettled(lastTxn);
    } catch (e) {
      if (!isRetryableLookupError(e)) {
        throw e;
      }
      lastError = e;
    }
  }

  /** Looks the transaction up by hash, for at most the time left. Returns whether this was the final lookup. */
  async function pollByHash(): Promise<boolean> {
    const remaining = remainingMs();
    const isFinal = remaining <= 0;
    const limitMs = isFinal ? WAIT_FINAL_POLL_TIMEOUT_MS : remaining;
    // A configured timeout of 0 means "no timeout", but the deadline still applies.
    await poll(getTransactionByHash, configuredTimeoutMs === 0 ? limitMs : Math.min(configuredTimeoutMs, limitMs));
    return isFinal;
  }

  // check to see if the txn is already on the blockchain
  let isDone = await pollByHash();

  // If the transaction is pending, we do a long wait once to avoid polling
  if (isPending && !isDone) {
    const remaining = remainingMs();
    if (remaining > 0) {
      // The node holds this request open on purpose, so only the deadline limits it.
      await poll(longWaitForTransaction, remaining);
    }
  }

  // Now we do polling to see if the transaction is still pending
  while (isPending && !isDone) {
    isDone = await pollByHash();
    if (isPending && !isDone) {
      await sleep(Math.max(0, Math.min(backoffIntervalMs, remainingMs())));
      backoffIntervalMs = Math.min(backoffIntervalMs * WAIT_BACKOFF_MULTIPLIER, WAIT_MAX_BACKOFF_MS);
    }
  }

  const lastErrorText = lastError === undefined ? "" : `. Last error: ${getErrorMessage(lastError)}`;

  // There is a chance that lastTxn is still undefined. Let's throw the last API error otherwise a WaitForTransactionError
  if (lastTxn === undefined) {
    if (lastError instanceof AptosApiError) {
      throw lastError;
    } else {
      throw new WaitForTransactionError(
        `Fetching transaction ${transactionHash} failed and timed out after ${timeoutSecs} seconds${lastErrorText}`,
        lastTxn,
        lastError,
      );
    }
  }

  if (lastTxn.type === TransactionResponseType.Pending) {
    throw new WaitForTransactionError(
      `Transaction ${transactionHash} timed out in pending state after ${timeoutSecs} seconds${lastErrorText}`,
      lastTxn,
      lastError,
    );
  }
  // If we exited the loop with a committed-shaped response that hasn't been
  // fully populated yet (success/vm_status still undefined), this is the
  // indexer-lag race — surface it as a timeout, not as a failed transaction.
  if ((lastTxn as { success?: boolean }).success === undefined) {
    throw new WaitForTransactionError(
      `Transaction ${transactionHash} did not finish indexing within ${timeoutSecs} seconds${lastErrorText}`,
      lastTxn,
      lastError,
    );
  }
  if (!checkSuccess) {
    return lastTxn;
  }
  if (!lastTxn.success) {
    throw new FailedTransactionError(
      `Transaction ${transactionHash} failed with an error: ${lastTxn.vm_status}`,
      lastTxn,
    );
  }

  return lastTxn;
}

/**
 * Waits for the indexer to sync up to the specified ledger version.
 *
 * @param args - The arguments for the function.
 * @param args.aptosConfig - The configuration object for Aptos.
 * @param args.minimumLedgerVersion - The minimum ledger version that the indexer should sync to.
 * @param args.processorType - (Optional) The type of processor to check the last success version from.
 * @param args.timeoutMilliseconds - (Optional) How long to wait before throwing. Defaults to 10 seconds.
 * @group Implementation
 */
export async function waitForIndexer(args: {
  aptosConfig: AptosConfig;
  minimumLedgerVersion: AnyNumber;
  processorType?: ProcessorType;
  timeoutMilliseconds?: number;
}): Promise<void> {
  const { aptosConfig, processorType } = args;
  const minimumLedgerVersion = BigInt(args.minimumLedgerVersion);
  const timeoutMilliseconds = args.timeoutMilliseconds ?? DEFAULT_INDEXER_SYNC_TIMEOUT_SEC * 1000;
  const startTime = Date.now();
  let indexerVersion = BigInt(-1);

  while (indexerVersion < minimumLedgerVersion) {
    // check for timeout
    if (Date.now() - startTime > timeoutMilliseconds) {
      throw new Error(
        `waitForLastSuccessIndexerVersionSync timeout after ${timeoutMilliseconds}ms: indexer at version ${indexerVersion}, needed ${minimumLedgerVersion}. ` +
          `If this is a faucet/fundAccount call, you can skip the wait with { waitForIndexer: false }.`,
      );
    }

    if (processorType === undefined) {
      // Get the last success version from all processor

      indexerVersion = await getIndexerLastSuccessVersion({ aptosConfig });
    } else {
      // Get the last success version from the specific processor

      const processor = await getProcessorStatus({ aptosConfig, processorType });
      // There is no row until the processor has written its first status: not synced yet.
      if (processor !== undefined) {
        indexerVersion = processor.last_success_version;
      }
    }

    if (indexerVersion >= minimumLedgerVersion) {
      // break out immediately if we are synced
      break;
    }

    await sleep(200);
  }
}

/**
 * Represents an error that occurs when waiting for a transaction to complete.
 * This error is thrown by the `waitForTransaction` function when a transaction
 * times out or when the transaction response is undefined.
 *
 * @param message - A descriptive message for the error.
 * @param lastSubmittedTransaction - The last submitted transaction response, if available.
 * @group Implementation
 */
export class WaitForTransactionError extends Error {
  public readonly lastSubmittedTransaction: TransactionResponse | undefined;

  /** The error of the most recent lookup, if it failed. */
  public readonly lastError: unknown;

  /**
   * Constructs an instance of the class with a specified message and transaction response.
   *
   * @param message - The message associated with the transaction.
   * @param lastSubmittedTransaction - The transaction response object containing details about the transaction.
   * @param lastError - The error of the most recent lookup, if it failed.
   * @group Implementation
   */
  constructor(message: string, lastSubmittedTransaction: TransactionResponse | undefined, lastError?: unknown) {
    super(message);
    this.lastSubmittedTransaction = lastSubmittedTransaction;
    this.lastError = lastError;
  }
}

/**
 * Represents an error that occurs when a transaction fails.
 * This error is thrown by the `waitForTransaction` function when the `checkSuccess` parameter is set to true.
 *
 * @param message - A description of the error.
 * @param transaction - The transaction response associated with the failure.
 * @group Implementation
 */
export class FailedTransactionError extends Error {
  public readonly transaction: TransactionResponse;

  constructor(message: string, transaction: TransactionResponse) {
    super(message);
    this.transaction = transaction;
  }
}

function isWriteTableItemChange(change: WriteSetChange): change is WriteSetChangeWriteTableItem {
  return change.type === "write_table_item";
}

function isDeleteTableItemChange(change: WriteSetChange): change is WriteSetChangeDeleteTableItem {
  return change.type === "delete_table_item";
}

function isTableItemChange(
  change: WriteSetChange,
): change is WriteSetChangeWriteTableItem | WriteSetChangeDeleteTableItem {
  return isWriteTableItemChange(change) || isDeleteTableItemChange(change);
}

const INDEXER_PAGE_SIZE = 100;

async function getTransactionTableItems(args: { aptosConfig: AptosConfig; transactionVersion: string }) {
  const { aptosConfig, transactionVersion } = args;
  const tableItems = [];

  for (let offset = 0; ; offset += INDEXER_PAGE_SIZE) {
    const page = await getTableItemsData({
      aptosConfig,
      options: {
        where: {
          transaction_version: { _eq: transactionVersion },
        },
        orderBy: [{ write_set_change_index: "asc" }],
        offset,
        limit: INDEXER_PAGE_SIZE,
      },
    });
    tableItems.push(...page);

    if (page.length < INDEXER_PAGE_SIZE) {
      return tableItems;
    }
  }
}

async function getTableMetadataForHandles(args: { aptosConfig: AptosConfig; handles: string[] }) {
  const { aptosConfig, handles } = args;
  const tableMetadata = [];

  for (let offset = 0; offset < handles.length; offset += INDEXER_PAGE_SIZE) {
    const pageHandles = handles.slice(offset, offset + INDEXER_PAGE_SIZE);
    const page = await getTableItemsMetadata({
      aptosConfig,
      options: {
        where: {
          handle: { _in: pageHandles },
        },
        limit: INDEXER_PAGE_SIZE,
      },
    });
    tableMetadata.push(...page);
  }

  return tableMetadata;
}

/**
 * Populates missing decoded data on a committed transaction's table item changes.
 *
 * Fullnodes generally return `null` for table item `data` because decoding requires
 * table metadata. This function retrieves the decoded rows and metadata from the
 * indexer, matches them by write-set change index, and mutates the supplied
 * transaction with the available decoded data.
 *
 * Already-decoded changes are preserved. If the indexer has no matching row or
 * metadata for a change, that change is left unchanged.
 *
 * @param args - The arguments for enriching the transaction.
 * @param args.aptosConfig - The configuration for the Aptos indexer.
 * @param args.transaction - The committed transaction to enrich.
 * @returns The supplied transaction with available table item data populated.
 * @group Implementation
 */
export async function enrichTransactionWithTableItemData<T extends CommittedTransactionResponse>(args: {
  aptosConfig: AptosConfig;
  transaction: T;
}): Promise<T> {
  const { aptosConfig, transaction } = args;
  const missingTableItemChanges = transaction.changes
    .filter(isTableItemChange)
    .filter((change) => change.data === null || change.data === undefined);

  if (missingTableItemChanges.length === 0) {
    return transaction;
  }

  const handles = [...new Set(missingTableItemChanges.map((change) => change.handle))];
  await waitForIndexer({
    aptosConfig,
    minimumLedgerVersion: BigInt(transaction.version),
    processorType: ProcessorType.DEFAULT,
  });

  const [tableItems, tableMetadata] = await Promise.all([
    getTransactionTableItems({
      aptosConfig,
      transactionVersion: transaction.version,
    }),
    getTableMetadataForHandles({
      aptosConfig,
      handles,
    }),
  ]);

  const itemsByChangeIndex = new Map(tableItems.map((item) => [Number(item.write_set_change_index), item] as const));
  const metadataByHandle = new Map(tableMetadata.map((metadata) => [metadata.handle, metadata] as const));

  transaction.changes.forEach((change, changeIndex) => {
    if (!isTableItemChange(change) || (change.data !== null && change.data !== undefined)) {
      return;
    }

    const item = itemsByChangeIndex.get(changeIndex);
    const metadata = metadataByHandle.get(change.handle);
    if (item === undefined || metadata === undefined) {
      return;
    }

    if (isWriteTableItemChange(change)) {
      change.data = {
        key: item.decoded_key,
        key_type: metadata.key_type,
        value: item.decoded_value,
        value_type: metadata.value_type,
      };
    } else {
      change.data = {
        key: item.decoded_key,
        key_type: metadata.key_type,
      };
    }
  });

  return transaction;
}

/**
 * Retrieves a block from the Aptos blockchain by its ledger version.
 * This function allows you to obtain detailed information about a specific block, including its transactions if requested.
 *
 * @param args - The arguments for retrieving the block.
 * @param args.aptosConfig - The configuration object for connecting to the Aptos node.
 * @param args.ledgerVersion - The ledger version of the block to retrieve.
 * @param args.options - Optional parameters for the request.
 * @param args.options.withTransactions - Indicates whether to include transactions in the block data.
 * @group Implementation
 */
export async function getBlockByVersion(args: {
  aptosConfig: AptosConfig;
  ledgerVersion: AnyNumber;
  options?: { withTransactions?: boolean };
}): Promise<Block> {
  const { aptosConfig, ledgerVersion, options } = args;
  const { data: block } = await getAptosFullNode<{}, Block>({
    aptosConfig,
    originMethod: "getBlockByVersion",
    path: `blocks/by_version/${ledgerVersion}`,
    params: { with_transactions: options?.withTransactions },
  });

  return fillBlockTransactions({ block, ...args });
}

/**
 * Retrieves a block from the Aptos blockchain by its height.
 *
 * @param args - The parameters for retrieving the block.
 * @param args.aptosConfig - The configuration object for connecting to the Aptos network.
 * @param args.blockHeight - The height of the block to retrieve.
 * @param args.options - Optional parameters for the request.
 * @param args.options.withTransactions - Indicates whether to include transactions in the block data.
 * @returns A promise that resolves to the block data, potentially including its transactions.
 * @group Implementation
 */
export async function getBlockByHeight(args: {
  aptosConfig: AptosConfig;
  blockHeight: AnyNumber;
  options?: { withTransactions?: boolean };
}): Promise<Block> {
  const { aptosConfig, blockHeight, options } = args;
  const { data: block } = await getAptosFullNode<{}, Block>({
    aptosConfig,
    originMethod: "getBlockByHeight",
    path: `blocks/by_height/${blockHeight}`,
    params: { with_transactions: options?.withTransactions },
  });
  return fillBlockTransactions({ block, ...args });
}

/**
 * Fills in the block with transactions if not enough were returned. This function ensures that the block contains all relevant
 * transactions by fetching any missing ones based on the specified options.
 * @param args - The arguments for filling the block transactions.
 * @param args.aptosConfig - The configuration settings for Aptos.
 * @param args.block - The block object that will be filled with transactions.
 * @param args.options - Optional settings for fetching transactions.
 * @param args.options.withTransactions - Indicates whether to include transactions in the block.
 * @group Implementation
 */
async function fillBlockTransactions(args: {
  aptosConfig: AptosConfig;
  block: Block;
  options?: { withTransactions?: boolean };
}) {
  const { aptosConfig, block, options } = args;
  if (options?.withTransactions) {
    // Transactions should be filled, but this ensures it
    block.transactions = block.transactions ?? [];

    const lastTxn = block.transactions[block.transactions.length - 1];
    const firstVersion = BigInt(block.first_version);
    const lastVersion = BigInt(block.last_version);

    // Convert the transaction to the type. When the block has no transactions yet,
    // `lastTxn` is `undefined` and `"version" in undefined` throws, so guard explicitly.
    const curVersion: string | undefined = lastTxn && "version" in lastTxn ? lastTxn.version : undefined;
    let latestVersion;

    // This time, if we don't have any transactions, we will try once with the start of the block
    if (curVersion === undefined) {
      latestVersion = firstVersion - 1n;
    } else {
      latestVersion = BigInt(curVersion);
    }

    // If we have all the transactions in the block, we can skip out, otherwise we need to fill the transactions
    if (latestVersion === lastVersion) {
      return block;
    }

    // For now, we will grab all the transactions in groups of 100, but we can make this more efficient by trying larger
    // amounts
    const fetchFutures = [];
    const pageSize = 100n;
    for (let i = latestVersion + 1n; i <= lastVersion; i += BigInt(100)) {
      fetchFutures.push(
        getTransactions({
          aptosConfig,
          options: {
            offset: i,
            limit: Math.min(Number(pageSize), Number(lastVersion - i + 1n)),
          },
        }),
      );
    }

    // Combine all the futures
    const responses = await Promise.all(fetchFutures);
    for (const txns of responses) {
      block.transactions.push(...txns);
    }
  }

  return block;
}
