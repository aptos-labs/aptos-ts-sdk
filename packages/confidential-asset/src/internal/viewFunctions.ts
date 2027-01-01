// Copyright © Aptos Foundation
// SPDX-License-Identifier: Apache-2.0

import { AccountAddressInput, Aptos, Hex, LedgerVersionArg } from "@aptos-labs/ts-sdk";
import {
  TwistedEd25519PrivateKey,
  TwistedEd25519PublicKey,
  EncryptedAmount,
  TwistedElGamalCiphertext,
} from "../crypto/index.js";
import {
  getAvailableBalanceCacheKey,
  getCache,
  getPendingBalanceCacheKey,
  memoizeAsync,
  setCache,
} from "../utils/memoize.js";
import {
  ACCOUNT_MODULE_NAME,
  DEFAULT_CONFIDENTIAL_COIN_MODULE_ADDRESS,
  FRAMEWORK_MODULE_ADDRESS,
  MODULE_NAME,
} from "../consts.js";

type ViewFunctionParams = {
  client: Aptos;
  accountAddress: AccountAddressInput;
  tokenAddress: AccountAddressInput;
  options?: LedgerVersionArg;
  moduleAddress?: string;
};

export type ConfidentialBalanceResponse = {
  P: { data: string }[];
  R: { data: string }[];
}[];

/**
 * Represents a confidential balance containing both available and pending amounts
 */
export class ConfidentialBalance {
  /**
   * Creates a new ConfidentialBalance instance
   * @param available - The available encrypted amount
   * @param pending - The pending encrypted amount
   */
  available: EncryptedAmount;
  pending: EncryptedAmount;

  constructor(available: EncryptedAmount, pending: EncryptedAmount) {
    this.available = available;
    this.pending = pending;
  }

  /**
   * Get the decrypted available balance amount
   * @returns The available balance as a bigint
   */
  availableBalance(): bigint {
    return this.available.getAmount();
  }

  /**
   * Get the decrypted pending balance amount
   * @returns The pending balance as a bigint
   */
  pendingBalance(): bigint {
    return this.pending.getAmount();
  }

  /**
   * Get the encrypted available balance ciphertext
   * @returns Array of TwistedElGamal ciphertexts representing the available balance
   */
  availableBalanceCipherText(): TwistedElGamalCiphertext[] {
    return this.available.getCipherText();
  }

  /**
   * Get the encrypted pending balance ciphertext
   * @returns Array of TwistedElGamal ciphertexts representing the pending balance
   */
  pendingBalanceCipherText(): TwistedElGamalCiphertext[] {
    return this.pending.getCipherText();
  }
}

/**
 * Get the balance for an account with optional caching
 *
 * @param args.client - The Aptos client instance
 * @param args.accountAddress - The account address to get the balance for
 * @param args.tokenAddress - The token address of the asset
 * @param args.decryptionKey - The decryption key to decrypt the balance
 * @param args.useCachedValue - Whether to use cached balance values (defaults to false)
 * @param args.options - Optional ledger version for the view call
 * @param args.moduleAddress - Optional module address (defaults to DEFAULT_CONFIDENTIAL_COIN_MODULE_ADDRESS)
 * @returns The confidential balance containing available and pending amounts
 * @throws {Error} If the balance cannot be retrieved or decrypted
 */
export async function getBalance(
  args: ViewFunctionParams & {
    decryptionKey: TwistedEd25519PrivateKey;
    useCachedValue?: boolean;
  },
): Promise<ConfidentialBalance> {
  const { accountAddress, tokenAddress, useCachedValue = false } = args;
  if (useCachedValue) {
    const cachedAvailableBalance = getCache<EncryptedAmount>(
      getAvailableBalanceCacheKey(accountAddress, tokenAddress, args.client.config.network),
      1000 * 30, // 30 seconds
    );
    const cachedPendingBalance = getCache<EncryptedAmount>(
      getPendingBalanceCacheKey(accountAddress, tokenAddress, args.client.config.network),
      1000 * 30, // 30 seconds
    );
    if (cachedAvailableBalance !== undefined && cachedPendingBalance !== undefined) {
      return new ConfidentialBalance(cachedAvailableBalance, cachedPendingBalance);
    }
  }

  const balance = await getBalanceInternal(args);

  setCache(getAvailableBalanceCacheKey(accountAddress, tokenAddress, args.client.config.network), balance.available);
  setCache(getPendingBalanceCacheKey(accountAddress, tokenAddress, args.client.config.network), balance.pending);
  return balance;
}

/**
 * Internal helper function to get and decrypt balance
 *
 * @param args.client - The Aptos client instance
 * @param args.accountAddress - The account address to get the balance for
 * @param args.tokenAddress - The token address of the asset
 * @param args.decryptionKey - The decryption key to decrypt the balance
 * @param args.options - Optional ledger version for the view call
 * @param args.moduleAddress - Optional module address
 * @returns The decrypted confidential balance
 */
async function getBalanceInternal(
  args: ViewFunctionParams & {
    decryptionKey: TwistedEd25519PrivateKey;
  },
): Promise<ConfidentialBalance> {
  const { decryptionKey } = args;
  const { available, pending } = await getBalanceCipherText(args);

  const decryptedActualBalance = await EncryptedAmount.fromCipherTextAndPrivateKey(available, decryptionKey);
  const decryptedPendingBalance = await EncryptedAmount.fromCipherTextAndPrivateKey(pending, decryptionKey);
  return new ConfidentialBalance(decryptedActualBalance, decryptedPendingBalance);
}

/**
 * Get the encrypted balance for an account
 * @param args.accountAddress - The account address to get the balance for
 * @param args.tokenAddress - The token address of the asset to get the balance for
 * @param args.options.ledgerVersion - The ledger version to use for the lookup
 * @returns The encrypted balance as an object with pending and available balances
 */
export async function getBalanceCipherText(args: ViewFunctionParams): Promise<{
  pending: TwistedElGamalCiphertext[];
  available: TwistedElGamalCiphertext[];
}> {
  const {
    client,
    accountAddress,
    tokenAddress,
    options,
    moduleAddress = DEFAULT_CONFIDENTIAL_COIN_MODULE_ADDRESS,
  } = args;
  const [[chunkedPendingBalance], [chunkedActualBalances]] = await Promise.all([
    client.view<ConfidentialBalanceResponse>({
      payload: {
        function: `${moduleAddress}::${MODULE_NAME}::get_pending_balance`,
        typeArguments: [],
        functionArguments: [accountAddress, tokenAddress],
      },
      options,
    }),
    client.view<ConfidentialBalanceResponse>({
      payload: {
        function: `${moduleAddress}::${MODULE_NAME}::get_available_balance`,
        typeArguments: [],
        functionArguments: [accountAddress, tokenAddress],
      },
      options,
    }),
  ]);

  return {
    pending: chunkedPendingBalance.P.map(
      (p, i) => new TwistedElGamalCiphertext(p.data.slice(2), chunkedPendingBalance.R[i].data.slice(2)),
    ),
    available: chunkedActualBalances.P.map(
      (p, i) => new TwistedElGamalCiphertext(p.data.slice(2), chunkedActualBalances.R[i].data.slice(2)),
    ),
  };
}

export async function isBalanceNormalized(args: ViewFunctionParams): Promise<boolean> {
  const [isNormalized] = await args.client.view<[boolean]>({
    payload: {
      function: `${args.moduleAddress}::${MODULE_NAME}::is_normalized`,
      typeArguments: [],
      functionArguments: [args.accountAddress, args.tokenAddress],
    },
    options: args.options,
  });

  return isNormalized;
}

export async function isIncomingTransfersPaused(args: ViewFunctionParams): Promise<boolean> {
  const [isPaused] = await args.client.view<[boolean]>({
    options: args.options,
    payload: {
      function: `${args.moduleAddress}::${MODULE_NAME}::incoming_transfers_paused`,
      typeArguments: [],
      functionArguments: [args.accountAddress, args.tokenAddress],
    },
  });

  return isPaused;
}

/**
 * Check if a user has registered a confidential asset balance
 *
 * @param args.client - The Aptos client instance
 * @param args.accountAddress - The account address to check
 * @param args.tokenAddress - The token address of the asset
 * @param args.options - Optional ledger version for the view call
 * @param args.moduleAddress - Optional module address
 * @returns A boolean indicating if the user has registered
 */
export async function hasUserRegistered(args: ViewFunctionParams): Promise<boolean> {
  const [isRegistered] = await args.client.view<[boolean]>({
    payload: {
      function: `${args.moduleAddress}::${MODULE_NAME}::has_confidential_store`,
      typeArguments: [],
      functionArguments: [args.accountAddress, args.tokenAddress],
    },
    options: args.options,
  });

  return isRegistered;
}

/**
 * Get the encryption key for an account with optional caching
 *
 * @param args.client - The Aptos client instance
 * @param args.accountAddress - The account address to get the key for
 * @param args.tokenAddress - The token address of the asset
 * @param args.useCachedValue - Whether to use cached key value (defaults to false)
 * @param args.options - Optional ledger version for the view call
 * @param args.moduleAddress - Optional module address
 * @returns The encryption key as a TwistedEd25519PublicKey
 * @throws {Error} If the encryption key cannot be retrieved
 */
/**
 * Response type for the effective auditor hint view function.
 * Mirrors Move's `Option<EffectiveAuditorHint::V1 { is_global: bool, epoch: u64 }>`.
 */
export type EffectiveAuditorHintResponse = {
  vec: { is_global: boolean; epoch: string }[];
};

/**
 * Get the effective auditor hint for a user's confidential store.
 * Indicates which auditor (global vs. asset-specific) and epoch the balance ciphertext is encrypted for.
 *
 * @returns The auditor hint, or undefined if no auditor hint is set (e.g., balance is zero or no auditor was active).
 */
export async function getEffectiveAuditorHint(
  args: ViewFunctionParams,
): Promise<{ isGlobal: boolean; epoch: bigint } | undefined> {
  const {
    client,
    accountAddress,
    tokenAddress,
    options,
    moduleAddress = DEFAULT_CONFIDENTIAL_COIN_MODULE_ADDRESS,
  } = args;
  const [hint] = await client.view<[EffectiveAuditorHintResponse]>({
    options,
    payload: {
      function: `${moduleAddress}::${MODULE_NAME}::get_effective_auditor_hint`,
      typeArguments: [],
      functionArguments: [accountAddress, tokenAddress],
    },
  });
  if (hint.vec.length === 0) {
    return undefined;
  }
  return { isGlobal: hint.vec[0].is_global, epoch: BigInt(hint.vec[0].epoch) };
}

/**
 * Check if the confidential asset module is emergency-paused by governance.
 *
 * @param args.client - The Aptos client instance
 * @param args.options - Optional ledger version for the view call
 * @param args.moduleAddress - Optional module address
 * @returns A boolean indicating if all user operations are paused
 */
export async function isEmergencyPaused(args: {
  client: Aptos;
  options?: LedgerVersionArg;
  moduleAddress?: string;
}): Promise<boolean> {
  const moduleAddress = args.moduleAddress ?? DEFAULT_CONFIDENTIAL_COIN_MODULE_ADDRESS;
  const [paused] = await args.client.view<[boolean]>({
    payload: {
      function: `${moduleAddress}::${MODULE_NAME}::is_emergency_paused`,
      functionArguments: [],
    },
    options: args.options,
  });
  return paused;
}

export async function getEncryptionKey(
  args: ViewFunctionParams & {
    useCachedValue?: boolean;
  },
): Promise<TwistedEd25519PublicKey> {
  const { accountAddress, tokenAddress, options, useCachedValue = false } = args;
  return await memoizeAsync(
    async () => {
      const [{ data }] = await args.client.view<[{ data: string }]>({
        options,
        payload: {
          function: `${args.moduleAddress}::${MODULE_NAME}::get_encryption_key`,
          functionArguments: [accountAddress, tokenAddress],
        },
      });
      return new TwistedEd25519PublicKey(data);
    },
    `${accountAddress}-encryption-key-for-${tokenAddress}-${args.client.config.network}`,
    1000 * 60 * 60, // 1-hour cache duration
    useCachedValue,
  )();
}

/**
 * Parameters for the per-account encrypted-DK view functions. Unlike {@link ViewFunctionParams},
 * the encrypted DK is per-account (not per-token) and lives in the framework `account` module, so
 * there is no `tokenAddress` and no configurable `moduleAddress`.
 */
type EncryptedDkViewParams = {
  client: Aptos;
  accountAddress: AccountAddressInput;
  options?: LedgerVersionArg;
};

/**
 * Defensive shape of the Move enum `account::EncryptedDK { V1 { ciphertext: vector<u8> } }` as
 * decoded by the node's view endpoint. The node typically flattens a single-variant enum's fields
 * onto the object (`{ ciphertext }`, matching how `EffectiveAuditorConfig::V1` is decoded
 * elsewhere), but we also tolerate a variant-tagged or nested shape across node versions.
 */
type EncryptedDkResponse =
  | { ciphertext: string }
  | { __variant__?: string; ciphertext: string }
  | { V1: { ciphertext: string } };

function extractEncryptedDkCiphertext(resp: EncryptedDkResponse): string {
  if ("ciphertext" in resp && typeof resp.ciphertext === "string") {
    return resp.ciphertext;
  }
  if ("V1" in resp && resp.V1 && typeof resp.V1.ciphertext === "string") {
    return resp.V1.ciphertext;
  }
  throw new Error(`Unexpected EncryptedDK view response shape: ${JSON.stringify(resp)}`);
}

/**
 * Check whether an encrypted decryption key (DK) is backed up on-chain for the given account.
 *
 * Calls `0x1::account::encrypted_dk_exists`. Use this as a gate before {@link getEncryptedDk}, which
 * aborts when no DK is present.
 *
 * @param args.client - The Aptos client instance
 * @param args.accountAddress - The account address to check
 * @param args.options - Optional ledger version for the view call
 * @returns A boolean indicating whether an encrypted DK exists for the account
 */
export async function encryptedDkExists(args: EncryptedDkViewParams): Promise<boolean> {
  const [exists] = await args.client.view<[boolean]>({
    options: args.options,
    payload: {
      function: `${FRAMEWORK_MODULE_ADDRESS}::${ACCOUNT_MODULE_NAME}::encrypted_dk_exists`,
      functionArguments: [args.accountAddress],
    },
  });
  return exists;
}

/**
 * Read the on-chain encrypted decryption key (DK) ciphertext for an account.
 *
 * Calls `0x1::account::encrypted_dk_exists` first and returns `undefined` if no DK is backed up
 * (the underlying `get_encrypted_dk` view aborts in that case). Decrypt the returned bytes with the
 * account's Ed25519 backup key via `decryptDecryptionKey` to recover the DK.
 *
 * @param args.client - The Aptos client instance
 * @param args.accountAddress - The account address whose encrypted DK to read
 * @param args.options - Optional ledger version for the view call
 * @returns The raw `nonce(24) || inner` ciphertext bytes, or `undefined` if none is stored
 */
export async function getEncryptedDk(args: EncryptedDkViewParams): Promise<Uint8Array | undefined> {
  if (!(await encryptedDkExists(args))) {
    return undefined;
  }
  const [resp] = await args.client.view<[EncryptedDkResponse]>({
    options: args.options,
    payload: {
      function: `${FRAMEWORK_MODULE_ADDRESS}::${ACCOUNT_MODULE_NAME}::get_encrypted_dk`,
      functionArguments: [args.accountAddress],
    },
  });
  return Hex.fromHexInput(extractEncryptedDkCiphertext(resp)).toUint8Array();
}
