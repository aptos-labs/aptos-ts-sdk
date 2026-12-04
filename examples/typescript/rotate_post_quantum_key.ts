// Copyright © Aptos Foundation
// SPDX-License-Identifier: Apache-2.0

// Run with `pnpm --dir examples/typescript run rotate_post_quantum_key` after building the SDK.
// Each run uses fresh, disposable devnet keys and funds the sender from the faucet.

import assert from "node:assert/strict";
import {
  Account,
  AccountAddress,
  Aptos,
  AptosConfig,
  Ed25519PrivateKey,
  Network,
  type SimpleTransaction,
} from "@aptos-labs/ts-sdk";
import { SlhDsaSha2128sPrivateKey } from "@aptos-labs/ts-sdk/slh-dsa-sha2-128s";

const FUND_AMOUNT = 100_000_000; // 1 APT
const TRANSFER_AMOUNT = 100;
// Keep the maximum fee within the faucet-funded balance at devnet gas prices.
const transactionOptions = { maxGasAmount: 100_000 };
const aptos = new Aptos(new AptosConfig({ network: Network.DEVNET }));

const initialSigner = Account.fromPrivateKey({ privateKey: SlhDsaSha2128sPrivateKey.generate() });
const address = initialSigner.accountAddress;
const ed25519Signer = Account.fromPrivateKey({ privateKey: Ed25519PrivateKey.generate(), address });
const finalSigner = Account.fromPrivateKey({ privateKey: SlhDsaSha2128sPrivateKey.generate(), address });
const recipient = Account.generate().accountAddress;

async function checkAuthKey(signer: Account) {
  const { authentication_key } = await aptos.getAccountInfo({ accountAddress: address });
  const expected = signer.publicKey.authKey().derivedAddress();
  assert(
    AccountAddress.from(authentication_key).equals(expected),
    `Expected authentication key ${expected}, got ${authentication_key}`,
  );
  console.log(`Active authentication key: ${authentication_key}`);
}

async function submit(label: string, signer: Account, transaction: SimpleTransaction) {
  const pending = await aptos.signAndSubmitTransaction({ signer, transaction });
  console.log(`${label}: https://explorer.aptoslabs.com/txn/${pending.hash}?network=devnet`);
  const committed = await aptos.waitForTransaction({ transactionHash: pending.hash, options: { checkSuccess: true } });
  assert.equal(committed.type, "user_transaction");
  assert(AccountAddress.from(committed.sender).equals(address), "Sender address changed");
  console.log(`  Committed at ledger version ${committed.version}, sequence ${committed.sequence_number}`);
}

async function rotate(label: string, currentSigner: Account, nextSigner: Account) {
  // AIP-137 uses the authentication-key entry point for SLH-DSA rotation.
  const transaction = await aptos.transaction.build.simple({
    sender: address,
    options: transactionOptions,
    data: {
      function: "0x1::account::rotate_authentication_key_call",
      functionArguments: [nextSigner.publicKey.authKey().toUint8Array()],
    },
  });
  await submit(label, currentSigner, transaction);
  await checkAuthKey(nextSigner);
}

async function transfer(label: string, signer: Account) {
  const transaction = await aptos.transaction.build.simple({
    sender: address,
    options: transactionOptions,
    data: {
      function: "0x1::aptos_account::transfer",
      functionArguments: [recipient, TRANSFER_AMOUNT],
    },
  });
  await submit(label, signer, transaction);
}

const ledger = await aptos.getLedgerInfo();
console.log(`Devnet chain ID: ${ledger.chain_id}`);
console.log(`Sender: ${address}`);
console.log(`Recipient: ${recipient}`);
const funding = await aptos.fundAccount({ accountAddress: address, amount: FUND_AMOUNT });
console.log(`Funding: https://explorer.aptoslabs.com/txn/${funding.hash}?network=devnet`);

await checkAuthKey(initialSigner);
await transfer("Initial SLH-DSA transfer", initialSigner);
await rotate("SLH-DSA to Ed25519 rotation", initialSigner, ed25519Signer);
await transfer("First Ed25519 transfer", ed25519Signer);
await transfer("Second Ed25519 transfer", ed25519Signer);
await rotate("Ed25519 to fresh SLH-DSA rotation", ed25519Signer, finalSigner);
await transfer("Final SLH-DSA transfer", finalSigner);

const balance = await aptos.getBalance({ accountAddress: recipient, asset: "0x1::aptos_coin::AptosCoin" });
assert.equal(balance, 4 * TRANSFER_AMOUNT);
console.log(`Verified all four transfers. Recipient balance: ${balance} octas.`);
