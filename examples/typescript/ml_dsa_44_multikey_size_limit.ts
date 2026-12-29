// Copyright © Aptos Foundation
// SPDX-License-Identifier: Apache-2.0

// Run with `pnpm --dir examples/typescript run ml_dsa_44_multikey_size_limit` after building the SDK.
// Each ML-DSA-44 key+signature pair adds 3,738 BCS bytes (1,315 B public key + 2,423 B signature),
// so up to 17-of-18 fits inside the 64 KiB transaction size limit while 18-of-18 exceeds it.

import assert from "node:assert/strict";
import {
  Account,
  AccountAuthenticatorMultiKey,
  Aptos,
  AptosApiError,
  AptosConfig,
  generateSignedTransaction,
  MoveVector,
  MultiKeyAccount,
  MultiKeySignature,
  Network,
  type SimpleTransaction,
} from "@aptos-labs/ts-sdk";
import { MlDsa44PrivateKey } from "@aptos-labs/ts-sdk/ml-dsa-44";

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

const keys = Array.from({ length: 18 }, () => Account.fromPrivateKey({ privateKey: MlDsa44PrivateKey.generate() }));
const publicKeys = keys.map((key) => key.publicKey);
const recipient = Account.fromPrivateKey({ privateKey: MlDsa44PrivateKey.generate() }).accountAddress;

// 1. Verify the SDK rejects 18-of-18 ML-DSA-44 locally before building or submitting a transaction.
assert.throws(
  () =>
    MultiKeyAccount.fromPublicKeysAndSigners({
      publicKeys,
      signaturesRequired: 18,
      signers: keys,
    }),
  /exceeds maximum Aptos signed transaction size of 65536 bytes/,
);
console.log("MultiKeyAccount rejected 18-of-18 ML-DSA-44 locally (> 64 KiB authenticator).");

// 2. Verify 17-of-18 ML-DSA-44 fits within 64 KiB and commits on devnet.
const seventeenOfEighteen = MultiKeyAccount.fromPublicKeysAndSigners({
  publicKeys,
  signaturesRequired: 17,
  signers: keys.slice(0, 17),
});
const sender = seventeenOfEighteen.accountAddress;
console.log(`17-of-18 account: ${sender}`);
await aptos.fundAccount({ accountAddress: sender, amount: FUND_AMOUNT });

async function submitWithAuthenticator(
  label: string,
  transaction: SimpleTransaction,
  senderAuthenticator: AccountAuthenticatorMultiKey,
  targetSize?: number,
) {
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
        console.log(`${label} rejected by devnet: ${error.message}`);
        return true;
      },
    );
  } else {
    const { hash } = await aptos.transaction.submit.simple(request);
    await aptos.waitForTransaction({ transactionHash: hash, options: { checkSuccess: true } });
    console.log(`${label} committed: https://explorer.aptoslabs.com/txn/${hash}?network=devnet`);
  }
  return size;
}

const transferTxn = await aptos.transaction.build.simple({
  sender,
  data: { function: "0x1::aptos_account::transfer", functionArguments: [recipient, TRANSFER_AMOUNT] },
});
const transferAuth = seventeenOfEighteen.signTransactionWithAuthenticator(transferTxn);
await submitWithAuthenticator("17-of-18 transfer", transferTxn, transferAuth);

function paddedTransaction(paddingLength: number) {
  return aptos.transaction.build.simple({
    sender,
    data: { bytecode: NOOP_SCRIPT, functionArguments: [MoveVector.U8(new Uint8Array(paddingLength))] },
  });
}

// Reuse the earlier authenticator only for local size measurement. Re-sign each probe before submission.
const sample = await paddedTransaction(128);
const sampleSize = generateSignedTransaction({
  transaction: sample,
  senderAuthenticator: transferAuth,
}).length;
const paddingAtLimit = 128 + limit - sampleSize;
assert(paddingAtLimit >= 128 && paddingAtLimit < 16_383, "Probe requires two-byte BCS length prefixes");

// 3. Probe one byte over the limit: MultiKeyAccount rejects it locally, and a manually assembled
// authenticator is rejected by devnet as well.
const overLimitTxn = await paddedTransaction(paddingAtLimit + 1);
assert.throws(
  () => seventeenOfEighteen.signTransactionWithAuthenticator(overLimitTxn),
  /exceeds maximum Aptos signed transaction size of 65536 bytes/,
);
console.log("MultiKeyAccount rejected 17-of-18 one byte over limit locally.");

const manualOverLimitSignature = new MultiKeySignature({
  signatures: seventeenOfEighteen.signers.map((signer) => signer.signTransaction(overLimitTxn)),
  bitmap: seventeenOfEighteen.publicKey.createBitmap({ bits: seventeenOfEighteen.signerIndicies }),
});
await submitWithAuthenticator(
  "17-of-18 one byte over limit",
  overLimitTxn,
  new AccountAuthenticatorMultiKey(seventeenOfEighteen.publicKey, manualOverLimitSignature),
  limit + 1,
);

// 4. Probe exact 65,536-byte limit: signs cleanly via MultiKeyAccount and commits on devnet.
const atLimitTxn = await paddedTransaction(paddingAtLimit);
await submitWithAuthenticator(
  "17-of-18 at limit",
  atLimitTxn,
  seventeenOfEighteen.signTransactionWithAuthenticator(atLimitTxn),
  limit,
);

const balance = await aptos.getBalance({ accountAddress: recipient, asset: "0x1::aptos_coin::AptosCoin" });
assert.equal(balance, TRANSFER_AMOUNT);
console.log(`Recipient received ${balance} octas.`);
