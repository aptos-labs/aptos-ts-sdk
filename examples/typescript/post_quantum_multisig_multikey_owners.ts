// Copyright © Aptos Foundation
// SPDX-License-Identifier: Apache-2.0

// Run with `pnpm --dir examples/typescript run post_quantum_multisig_multikey_owners` after building the SDK.
// The on-chain multisig needs two of three owners. Each owner needs two of its three SLH-DSA keys.

import assert from "node:assert/strict";
import {
  Account,
  AccountAddress,
  AccountAuthenticatorMultiKey,
  Aptos,
  AptosConfig,
  EntryFunction,
  generateRawTransaction,
  type InputEntryFunctionData,
  MultiKey,
  MultiKeyAccount,
  MultiKeySignature,
  MultiSig,
  MultiSigTransactionPayload,
  Network,
  SimpleTransaction,
  TransactionPayloadMultiSig,
  U64,
} from "@aptos-labs/ts-sdk";
import { SlhDsaSha2128sPrivateKey } from "@aptos-labs/ts-sdk/slh-dsa-sha2-128s";

const THRESHOLD = 2;
const TRANSFER_AMOUNT = 100;
const config = new AptosConfig({
  network: Network.DEVNET,
  transactionGenerationConfig: { defaultMaxGasAmount: 100_000 },
});
const aptos = new Aptos(config);

function generateSigner() {
  return Account.fromPrivateKey({ privateKey: SlhDsaSha2128sPrivateKey.generate() });
}

function createOwner() {
  const keys = Array.from({ length: 3 }, generateSigner);
  const multiKey = new MultiKey({ publicKeys: keys.map((key) => key.publicKey), signaturesRequired: THRESHOLD });
  return {
    firstPair: new MultiKeyAccount({ multiKey, signers: keys.slice(0, 2) }),
    secondPair: new MultiKeyAccount({ multiKey, signers: keys.slice(1) }),
  };
}

const [ownerA, ownerB, ownerC] = Array.from({ length: 3 }, createOwner);
const creator = ownerA.firstPair;
const otherOwners = [ownerB.firstPair.accountAddress, ownerC.firstPair.accountAddress];
const recipient = generateSigner().accountAddress;

async function submit(label: string, signer: MultiKeyAccount, transaction: SimpleTransaction) {
  const { hash } = await aptos.signAndSubmitTransaction({ signer, transaction });
  await aptos.waitForTransaction({ transactionHash: hash, options: { checkSuccess: true } });
  console.log(`${label}: https://explorer.aptoslabs.com/txn/${hash}?network=devnet`);
}

async function sendEntry(label: string, signer: MultiKeyAccount, data: InputEntryFunctionData) {
  await submit(label, signer, await aptos.transaction.build.simple({ sender: signer.accountAddress, data }));
}

await aptos.fundAccount({ accountAddress: creator.accountAddress, amount: 100_000_000 });
const [nextMultisigAddress] = await aptos.view<[string]>({
  payload: {
    function: "0x1::multisig_account::get_next_multisig_account_address",
    functionArguments: [creator.accountAddress],
  },
});
const address = AccountAddress.from(nextMultisigAddress);
console.log(`2-of-3 on-chain multisig address: ${address}`);
console.log(`MultiKey owner addresses: ${[creator.accountAddress, ...otherOwners].join(", ")}`);
await sendEntry("Owner A creates the multisig", creator, {
  function: "0x1::multisig_account::create_with_owners",
  functionArguments: [otherOwners, THRESHOLD, [], []],
});
const resource = await aptos.getAccountResource<{ owners: string[]; num_signatures_required: string }>({
  accountAddress: address,
  resourceType: "0x1::multisig_account::MultisigAccount",
});
assert.equal(Number(resource.num_signatures_required), THRESHOLD);
assert.deepEqual(
  resource.owners.map((owner) => AccountAddress.from(owner).toStringLong()).sort(),
  [creator.accountAddress, ...otherOwners].map((owner) => owner.toStringLong()).sort(),
);
await sendEntry("Owner A funds owners B and C and the multisig", creator, {
  function: "0x1::aptos_account::batch_transfer",
  functionArguments: [
    [...otherOwners, address],
    [20_000_000, 20_000_000, 20_000_000],
  ],
});

const transfer = new MultiSigTransactionPayload(
  EntryFunction.build("0x1::aptos_account", "transfer", [], [recipient, new U64(TRANSFER_AMOUNT)]),
);

async function lastResolvedSequence() {
  const [sequence] = await aptos.view<[string]>({
    payload: { function: "0x1::multisig_account::last_resolved_sequence_number", functionArguments: [address] },
  });
  return BigInt(sequence);
}

async function canBeExecuted(sequence: bigint) {
  const [ready] = await aptos.view<[boolean]>({
    payload: { function: "0x1::multisig_account::can_be_executed", functionArguments: [address, sequence] },
  });
  return ready;
}

async function exerciseProposal(proposer: ReturnType<typeof createOwner>, approver: MultiKeyAccount) {
  const sequence = (await lastResolvedSequence()) + 1n;
  await sendEntry(`Proposal ${sequence}`, proposer.firstPair, {
    function: "0x1::multisig_account::create_transaction",
    functionArguments: [address, transfer.bcsToBytes()],
  });

  async function buildExecution() {
    const raw = await generateRawTransaction({
      aptosConfig: config,
      sender: proposer.secondPair.accountAddress,
      payload: new TransactionPayloadMultiSig(new MultiSig(address)),
    });
    return new SimpleTransaction(raw);
  }

  const execution = await buildExecution();
  assert.equal(await canBeExecuted(sequence), false);
  await assert.rejects(() => aptos.signAndSubmitTransaction({ signer: proposer.secondPair, transaction: execution }), {
    message: /\bMULTISIG_TRANSACTION_INSUFFICIENT_APPROVALS\b/,
  });
  console.log(`Proposal ${sequence} rejected with one owner approval.`);

  const approval = await aptos.transaction.build.simple({
    sender: approver.accountAddress,
    data: { function: "0x1::multisig_account::approve_transaction", functionArguments: [address, sequence] },
  });
  const partial = new MultiKeySignature({
    signatures: [approver.signers[0].signTransaction(approval)],
    bitmap: [approver.signerIndicies[0]],
  });
  const senderAuthenticator = new AccountAuthenticatorMultiKey(approver.publicKey, partial);
  await assert.rejects(() => aptos.transaction.submit.simple({ transaction: approval, senderAuthenticator }), {
    message: /\bINVALID_SIGNATURE\b/,
  });
  console.log(`Proposal ${sequence} approval rejected with one SLH-DSA signature.`);
  assert.equal(await canBeExecuted(sequence), false);

  await submit(`Proposal ${sequence} approved with two SLH-DSA signatures`, approver, approval);
  assert.equal(await canBeExecuted(sequence), true);
  // The proposer can execute using its other key pair, which represents the same owner address.
  await submit(`Proposal ${sequence} execution`, proposer.secondPair, await buildExecution());
  assert.equal(await lastResolvedSequence(), sequence);
}

await exerciseProposal(ownerA, ownerB.firstPair);
await exerciseProposal(ownerC, ownerB.secondPair);
const balance = await aptos.getBalance({ accountAddress: recipient, asset: "0x1::aptos_coin::AptosCoin" });
assert.equal(balance, 2 * TRANSFER_AMOUNT);
console.log(`Recipient ${recipient} received ${balance} octas across both proposals.`);
