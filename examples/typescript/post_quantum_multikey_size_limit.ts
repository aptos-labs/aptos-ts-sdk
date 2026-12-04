// Copyright © Aptos Foundation
// SPDX-License-Identifier: Apache-2.0

// Run with `pnpm --dir examples/typescript run post_quantum_multikey_size_limit` after building the SDK.

import assert from "node:assert/strict";
import {
  Account,
  Aptos,
  AptosApiError,
  AptosConfig,
  generateSignedTransaction,
  MoveVector,
  MultiKeyAccount,
  Network,
  type SimpleTransaction,
} from "@aptos-labs/ts-sdk";
import { SlhDsaSha2128sPrivateKey } from "@aptos-labs/ts-sdk/slh-dsa-sha2-128s";

// Compiled with `aptos move compile-script` (CLI 9.6.0) from a dependency-free Move package:
// script { fun main(_padding: vector<u8>) {} }
const NOOP_SCRIPT =
  "0xa11ceb0b0a00000a0405000407040e08122010321f010a0200083c53454c463e5f30046d61696effffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff14636f6d70696c6174696f6e5f6d65746164617461090003322e3003322e34000001010102";
const FUND_AMOUNT = 100_000_000;
const TRANSFER_AMOUNT = 100;
const aptos = new Aptos(
  new AptosConfig({ network: Network.DEVNET, transactionGenerationConfig: { defaultMaxGasAmount: 100_000 } }),
);

const schedule = await aptos.getAccountResource<{ entries: { key: string; val: string }[] }>({
  accountAddress: "0x1",
  resourceType: "0x1::gas_schedule::GasScheduleV2",
});
const limit = Number(schedule.entries.find(({ key }) => key === "txn.max_transaction_size_in_bytes")?.val);
assert(Number.isSafeInteger(limit) && limit > 0, "Could not read the standard transaction size limit");
console.log(`Devnet standard transaction limit: ${limit} bytes`);

const keys = Array.from({ length: 9 }, () =>
  Account.fromPrivateKey({ privateKey: SlhDsaSha2128sPrivateKey.generate() }),
);
const publicKeys = keys.map((key) => key.publicKey);
const recipient = Account.fromPrivateKey({ privateKey: SlhDsaSha2128sPrivateKey.generate() }).accountAddress;

async function submit(label: string, account: MultiKeyAccount, transaction: SimpleTransaction, targetSize?: number) {
  const senderAuthenticator = account.signTransactionWithAuthenticator(transaction);
  const size = generateSignedTransaction({ transaction, senderAuthenticator }).length;
  if (targetSize !== undefined) assert.equal(size, targetSize);
  console.log(`${label}: ${size} signed BCS bytes`);
  const request = { transaction, senderAuthenticator };
  if (size > limit) {
    await assert.rejects(
      () => aptos.transaction.submit.simple(request),
      (error) => {
        if (!(error instanceof AptosApiError)) return false;
        if (error.status !== 413 && !/\bEXCEEDED_MAX_TRANSACTION_SIZE\b/.test(error.message)) return false;
        console.log(`${label} rejected: ${error.message}`);
        return true;
      },
    );
  } else {
    const { hash } = await aptos.transaction.submit.simple(request);
    await aptos.waitForTransaction({ transactionHash: hash, options: { checkSuccess: true } });
    console.log(`${label} committed: https://explorer.aptoslabs.com/txn/${hash}?network=devnet`);
  }
  return { size, senderAuthenticator };
}

async function probeTransfer(threshold: number) {
  const account = MultiKeyAccount.fromPublicKeysAndSigners({
    publicKeys,
    signaturesRequired: threshold,
    signers: keys.slice(0, threshold),
  });
  const sender = account.accountAddress;
  console.log(`${threshold}-of-9 account: ${sender}`);
  await aptos.fundAccount({ accountAddress: sender, amount: FUND_AMOUNT });
  const transaction = await aptos.transaction.build.simple({
    sender,
    data: { function: "0x1::aptos_account::transfer", functionArguments: [recipient, TRANSFER_AMOUNT] },
  });
  const measurement = await submit(`${threshold}-of-9 transfer`, account, transaction);
  return { account, ...measurement };
}

const [eight, nine] = await Promise.all([probeTransfer(8), probeTransfer(9)]);

function paddedTransaction(paddingLength: number) {
  return aptos.transaction.build.simple({
    sender: eight.account.accountAddress,
    data: { bytecode: NOOP_SCRIPT, functionArguments: [MoveVector.U8(new Uint8Array(paddingLength))] },
  });
}

// Reuse the earlier authenticator only for local size measurement. Re-sign each probe before submission.
const sample = await paddedTransaction(128);
const sampleSize = generateSignedTransaction({
  transaction: sample,
  senderAuthenticator: eight.senderAuthenticator,
}).length;
const paddingAtLimit = 128 + limit - sampleSize;
assert(paddingAtLimit >= 128 && paddingAtLimit < 16_383, "Probe requires two-byte BCS length prefixes");
await submit("8-of-9 one byte over limit", eight.account, await paddedTransaction(paddingAtLimit + 1), limit + 1);
await submit("8-of-9 at limit", eight.account, await paddedTransaction(paddingAtLimit), limit);

const balance = await aptos.getBalance({ accountAddress: recipient, asset: "0x1::aptos_coin::AptosCoin" });
assert.equal(balance, TRANSFER_AMOUNT * [eight, nine].filter(({ size }) => size <= limit).length);
console.log(`Recipient received ${balance} octas.`);
