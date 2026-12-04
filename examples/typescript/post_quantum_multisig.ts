// Copyright © Aptos Foundation
// SPDX-License-Identifier: Apache-2.0

// Run with `pnpm --dir examples/typescript run post_quantum_multisig` after building the SDK.
// Each run creates a 2-of-2 multisig on devnet with fresh, disposable owner keys.

import assert from "node:assert/strict";
import {
  Account,
  AccountAddress,
  Aptos,
  AptosConfig,
  EntryFunction,
  generateRawTransaction,
  type InputEntryFunctionData,
  MultiSig,
  MultiSigTransactionPayload,
  Network,
  SimpleTransaction,
  TransactionPayloadMultiSig,
  U64,
} from "@aptos-labs/ts-sdk";
import { SlhDsaSha2128sPrivateKey } from "@aptos-labs/ts-sdk/slh-dsa-sha2-128s";

const FUND_AMOUNT = 100_000_000;
const TRANSFER_AMOUNT = 100;
const config = new AptosConfig({
  network: Network.DEVNET,
  transactionGenerationConfig: { defaultMaxGasAmount: 100_000 },
});
const aptos = new Aptos(config);
const pqOwner = Account.fromPrivateKey({ privateKey: SlhDsaSha2128sPrivateKey.generate() });
const classicalOwner = Account.generate();
const recipient = Account.generate().accountAddress;

async function submit(label: string, signer: Account, transaction: SimpleTransaction) {
  const pending = await aptos.signAndSubmitTransaction({ signer, transaction });
  console.log(`${label}: https://explorer.aptoslabs.com/txn/${pending.hash}?network=devnet`);
  await aptos.waitForTransaction({ transactionHash: pending.hash, options: { checkSuccess: true } });
}

async function sendEntry(label: string, signer: Account, data: InputEntryFunctionData) {
  await submit(label, signer, await aptos.transaction.build.simple({ sender: signer.accountAddress, data }));
}

console.log(`SLH-DSA owner: ${pqOwner.accountAddress}`);
console.log(`Ed25519 owner: ${classicalOwner.accountAddress}`);
console.log(`Recipient: ${recipient}`);
for (const owner of [pqOwner, classicalOwner]) {
  await aptos.fundAccount({ accountAddress: owner.accountAddress, amount: FUND_AMOUNT });
}

const [nextMultisigAddress] = await aptos.view<[string]>({
  payload: {
    function: "0x1::multisig_account::get_next_multisig_account_address",
    functionArguments: [pqOwner.accountAddress],
  },
});
const address = AccountAddress.from(nextMultisigAddress);
await sendEntry("SLH-DSA owner creates the multisig", pqOwner, {
  function: "0x1::multisig_account::create_with_owners",
  functionArguments: [[classicalOwner.accountAddress], 2, [], []],
});
console.log(`On-chain multisig: ${address}`);
const resource = await aptos.getAccountResource<{ owners: string[]; num_signatures_required: string }>({
  accountAddress: address,
  resourceType: "0x1::multisig_account::MultisigAccount",
});
assert.equal(Number(resource.num_signatures_required), 2);
assert.deepEqual(
  resource.owners.map((owner) => AccountAddress.from(owner).toStringLong()).sort(),
  [pqOwner.accountAddress.toStringLong(), classicalOwner.accountAddress.toStringLong()].sort(),
);
await aptos.fundAccount({ accountAddress: address, amount: FUND_AMOUNT });

const transfer = new MultiSigTransactionPayload(
  EntryFunction.build("0x1::aptos_account", "transfer", [], [recipient, new U64(TRANSFER_AMOUNT)]),
);

async function lastResolvedSequence() {
  const [sequence] = await aptos.view<[string]>({
    payload: { function: "0x1::multisig_account::last_resolved_sequence_number", functionArguments: [address] },
  });
  return BigInt(sequence);
}

async function canExecute(sequence: bigint) {
  const [executable] = await aptos.view<[boolean]>({
    payload: { function: "0x1::multisig_account::can_be_executed", functionArguments: [address, sequence] },
  });
  return executable;
}

async function proposeApproveAndExecute(label: string, proposer: Account, approver: Account) {
  const sequence = (await lastResolvedSequence()) + 1n;
  await sendEntry(`${label} proposal`, proposer, {
    function: "0x1::multisig_account::create_transaction",
    functionArguments: [address, transfer.bcsToBytes()],
  });
  assert.equal(await canExecute(sequence), false, "One approval must be insufficient");
  await sendEntry(`${label} approval`, approver, {
    function: "0x1::multisig_account::approve_transaction",
    functionArguments: [address, sequence],
  });
  assert.equal(await canExecute(sequence), true, "Both owners approved the proposal");

  // The proposal stores the full payload on-chain, so execution only supplies the multisig address.
  const raw = await generateRawTransaction({
    aptosConfig: config,
    sender: proposer.accountAddress,
    payload: new TransactionPayloadMultiSig(new MultiSig(address)),
  });
  await submit(`${label} execution`, proposer, new SimpleTransaction(raw));
  assert.equal(await lastResolvedSequence(), sequence);
}

await proposeApproveAndExecute("SLH-DSA proposes, Ed25519 approves", pqOwner, classicalOwner);
await proposeApproveAndExecute("Ed25519 proposes, SLH-DSA approves", classicalOwner, pqOwner);

const balance = await aptos.getBalance({ accountAddress: recipient, asset: "0x1::aptos_coin::AptosCoin" });
assert.equal(balance, 2 * TRANSFER_AMOUNT);
console.log(`Verified two multisig transfers. Recipient balance: ${balance} octas.`);
