// Copyright © Aptos Foundation
// SPDX-License-Identifier: Apache-2.0

// Run with `pnpm --dir examples/typescript run post_quantum_multikey_to_multisig` after building the SDK.
// This devnet example permanently revokes the original authentication key of a fresh, disposable account.

import assert from "node:assert/strict";
import {
  Account,
  AccountAddress,
  Aptos,
  AptosConfig,
  EntryFunction,
  generateRawTransaction,
  type InputEntryFunctionData,
  MultiKeyAccount,
  MultiSig,
  MultiSigTransactionPayload,
  Network,
  SimpleTransaction,
  TransactionPayloadMultiSig,
  U64,
} from "@aptos-labs/ts-sdk";
import { SlhDsaSha2128sPrivateKey } from "@aptos-labs/ts-sdk/slh-dsa-sha2-128s";

const OWNER_COUNT = 9;
const MULTIKEY_THRESHOLD = 8;
const OWNER_MAX_GAS = 30_000;
const TRANSFER_AMOUNT = 100;
const APT = "0x1::aptos_coin::AptosCoin";
const config = new AptosConfig({
  network: Network.DEVNET,
  transactionGenerationConfig: { defaultMaxGasAmount: 100_000 },
});
const aptos = new Aptos(config);

function generateSigner() {
  return Account.fromPrivateKey({ privateKey: SlhDsaSha2128sPrivateKey.generate() });
}

const owners = Array.from({ length: OWNER_COUNT }, generateSigner);
const ownerAddresses = owners.map((owner) => owner.accountAddress);
const [proposer, ...approvers] = owners;
const source = MultiKeyAccount.fromPublicKeysAndSigners({
  publicKeys: owners.map((owner) => owner.publicKey),
  signaturesRequired: MULTIKEY_THRESHOLD,
  signers: owners.slice(0, MULTIKEY_THRESHOLD),
});
const address = source.accountAddress;
const recipient = generateSigner().accountAddress;

async function confirm(label: string, hash: string) {
  await aptos.waitForTransaction({ transactionHash: hash, options: { checkSuccess: true } });
  console.log(`${label}: https://explorer.aptoslabs.com/txn/${hash}?network=devnet`);
}

async function sendEntry(label: string, signer: Account, data: InputEntryFunctionData, maxGasAmount = OWNER_MAX_GAS) {
  const transaction = await aptos.transaction.build.simple({
    sender: signer.accountAddress,
    data,
    options: { maxGasAmount },
  });
  const { hash } = await aptos.signAndSubmitTransaction({ signer, transaction });
  await confirm(label, hash);
}

console.log(`Address used by both account configurations: ${address}`);
const funding = await aptos.fundAccount({ accountAddress: address, amount: 100_000_000 });
console.log(`Funding: https://explorer.aptoslabs.com/txn/${funding.hash}?network=devnet`);
await sendEntry(
  "8-of-9 MultiKey funds each future owner for gas",
  source,
  { function: "0x1::aptos_account::batch_transfer", functionArguments: [ownerAddresses, owners.map(() => 8_000_000)] },
  100_000,
);

// Each SLH-DSA key now becomes a separately voting SingleKey owner. The existing account
// creates the multisig resource and revokes direct authentication in one transaction.
await sendEntry("8-of-9 MultiKey migrates to 9-of-9 on-chain multisig", source, {
  function: "0x1::multisig_account::create_with_existing_account_and_revoke_auth_key_call",
  functionArguments: [ownerAddresses, OWNER_COUNT, [], []],
});
const { authentication_key } = await aptos.getAccountInfo({ accountAddress: address });
assert(
  AccountAddress.from(authentication_key).equals(AccountAddress.ZERO),
  "Direct authentication key was not revoked",
);

const multisig = await aptos.getAccountResource<{ owners: string[]; num_signatures_required: string }>({
  accountAddress: address,
  resourceType: "0x1::multisig_account::MultisigAccount",
});
assert.equal(Number(multisig.num_signatures_required), OWNER_COUNT);
assert.deepEqual(
  multisig.owners.map((owner) => AccountAddress.from(owner).toStringLong()).sort(),
  ownerAddresses.map((owner) => owner.toStringLong()).sort(),
);

const transfer = await aptos.transaction.build.simple({
  sender: address,
  data: { function: "0x1::aptos_account::transfer", functionArguments: [recipient, TRANSFER_AMOUNT] },
});
await assert.rejects(() => aptos.signAndSubmitTransaction({ signer: source, transaction: transfer }), {
  message: /\bINVALID_AUTH_KEY\b/,
});
console.log("Devnet rejected direct spending with the pre-migration MultiKey.");

async function lastResolvedSequence() {
  const [sequence] = await aptos.view<[string]>({
    payload: { function: "0x1::multisig_account::last_resolved_sequence_number", functionArguments: [address] },
  });
  return BigInt(sequence);
}

const sequence = (await lastResolvedSequence()) + 1n;
const proposal = new MultiSigTransactionPayload(
  EntryFunction.build("0x1::aptos_account", "transfer", [], [recipient, new U64(TRANSFER_AMOUNT)]),
);
await sendEntry("Owner 1 proposes a transfer", proposer, {
  function: "0x1::multisig_account::create_transaction",
  functionArguments: [address, proposal.bcsToBytes()],
});

async function approve(owner: Account, ownerNumber: number) {
  await sendEntry(`Owner ${ownerNumber} approves`, owner, {
    function: "0x1::multisig_account::approve_transaction",
    functionArguments: [address, sequence],
  });
}

async function canBeExecuted() {
  const [ready] = await aptos.view<[boolean]>({
    payload: { function: "0x1::multisig_account::can_be_executed", functionArguments: [address, sequence] },
  });
  return ready;
}

// The proposer already voted, so it cannot add an implicit ninth approval during execution.
for (const [index, owner] of approvers.slice(0, -1).entries()) {
  await approve(owner, index + 2);
}
assert.equal(await canBeExecuted(), false);
const execution = new SimpleTransaction(
  await generateRawTransaction({
    aptosConfig: config,
    sender: proposer.accountAddress,
    payload: new TransactionPayloadMultiSig(new MultiSig(address)),
    options: { maxGasAmount: OWNER_MAX_GAS },
  }),
);
await assert.rejects(() => aptos.signAndSubmitTransaction({ signer: proposer, transaction: execution }), {
  message: /\bMULTISIG_TRANSACTION_INSUFFICIENT_APPROVALS\b/,
});
console.log("Devnet rejected multisig execution with eight approvals.");

await approve(approvers[approvers.length - 1], OWNER_COUNT);
assert.equal(await canBeExecuted(), true);
const { hash } = await aptos.signAndSubmitTransaction({ signer: proposer, transaction: execution });
await confirm("9-of-9 on-chain multisig transfer", hash);
assert.equal(await lastResolvedSequence(), sequence);
assert.equal(await aptos.getBalance({ accountAddress: recipient, asset: APT }), TRANSFER_AMOUNT);
console.log(`Recipient ${recipient} received ${TRANSFER_AMOUNT} octas from the migrated account.`);
