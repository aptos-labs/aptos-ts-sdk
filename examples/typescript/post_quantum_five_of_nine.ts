// Copyright © Aptos Foundation
// SPDX-License-Identifier: Apache-2.0

// Run with `pnpm --dir examples/typescript run post_quantum_five_of_nine` after building the SDK.
// The example uses fresh SLH-DSA-SHA2-128s keys and faucet funds on devnet.

import assert from "node:assert/strict";
import {
  Account,
  AccountAddress,
  AccountAuthenticatorMultiKey,
  Aptos,
  AptosConfig,
  EntryFunction,
  generateRawTransaction,
  generateSignedTransaction,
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

const KEY_COUNT = 9;
const THRESHOLD = 5;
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

async function confirm(label: string, hash: string) {
  console.log(`${label}: https://explorer.aptoslabs.com/txn/${hash}?network=devnet`);
  await aptos.waitForTransaction({ transactionHash: hash, options: { checkSuccess: true } });
}

async function transferWithMultiKey() {
  const keys = Array.from({ length: KEY_COUNT }, generateSigner);
  const initialKey = new MultiKey({ publicKeys: keys.map((key) => key.publicKey), signaturesRequired: THRESHOLD });
  const initial = new MultiKeyAccount({ multiKey: initialKey, signers: keys.slice(0, THRESHOLD) });
  const address = initial.accountAddress;
  const recipient = generateSigner().accountAddress;
  const transfer: InputEntryFunctionData = {
    function: "0x1::aptos_account::transfer",
    functionArguments: [recipient, TRANSFER_AMOUNT],
  };

  async function checkAuthKey(signer: MultiKeyAccount) {
    const { authentication_key } = await aptos.getAccountInfo({ accountAddress: address });
    assert(AccountAddress.from(authentication_key).equals(signer.publicKey.authKey().derivedAddress()));
  }

  async function send(label: string, signer: MultiKeyAccount, transaction: SimpleTransaction) {
    const senderAuthenticator = signer.signTransactionWithAuthenticator(transaction);
    const bytes = generateSignedTransaction({ transaction, senderAuthenticator });
    const { hash } = await aptos.transaction.submit.simple({ transaction, senderAuthenticator });
    await confirm(`MultiKey ${label} (${bytes.length} signed bytes)`, hash);
  }

  console.log(`5-of-9 MultiKey address: ${address}`);
  console.log(`MultiKey recipient: ${recipient}`);
  const funding = await aptos.fundAccount({ accountAddress: address, amount: 100_000_000 });
  await confirm("MultiKey funding", funding.hash);
  await checkAuthKey(initial);

  const transaction = await aptos.transaction.build.simple({ sender: address, data: transfer });
  const fourSigners = keys.slice(0, THRESHOLD - 1);
  const partialSignature = new MultiKeySignature({
    signatures: fourSigners.map((signer) => signer.signTransaction(transaction)),
    bitmap: fourSigners.map((_, index) => index),
  });
  await assert.rejects(
    () =>
      aptos.transaction.submit.simple({
        transaction,
        senderAuthenticator: new AccountAuthenticatorMultiKey(initialKey, partialSignature),
      }),
    { message: /\bINVALID_SIGNATURE\b/ },
  );
  console.log("MultiKey rejected a transfer with four signatures.");
  await send("transfer with five signatures", initial, transaction);

  const replacement = generateSigner();
  const rotated = MultiKeyAccount.fromPublicKeysAndSigners({
    address,
    publicKeys: [replacement, ...keys.slice(1)].map((key) => key.publicKey),
    signaturesRequired: THRESHOLD,
    signers: [replacement, ...keys.slice(THRESHOLD)],
  });
  const rotation = await aptos.transaction.build.simple({
    sender: address,
    data: {
      function: "0x1::account::rotate_authentication_key_call",
      functionArguments: [rotated.publicKey.authKey().toUint8Array()],
    },
  });
  await send("rotation replacing the first SLH-DSA key", initial, rotation);
  await checkAuthKey(rotated);
  const afterRotation = await aptos.transaction.build.simple({ sender: address, data: transfer });
  await assert.rejects(() => aptos.signAndSubmitTransaction({ signer: initial, transaction: afterRotation }), {
    message: /\bINVALID_AUTH_KEY\b/,
  });
  console.log("MultiKey rejected the retired key set after rotation.");
  await send("transfer with the replacement key and four other signers", rotated, afterRotation);
  assert.equal(await aptos.getBalance({ accountAddress: recipient, asset: APT }), 2 * TRANSFER_AMOUNT);
  console.log("MultiKey recipient received 200 octas.");
}

async function transferWithOnChainMultisig() {
  const owners = Array.from({ length: KEY_COUNT }, generateSigner);
  const [creator, ...otherOwners] = owners;
  const recipient = generateSigner().accountAddress;
  const ownerMaxGasAmount = 30_000;

  async function send(label: string, signer: Account, data: InputEntryFunctionData, maxGasAmount = ownerMaxGasAmount) {
    const transaction = await aptos.transaction.build.simple({
      sender: signer.accountAddress,
      data,
      options: { maxGasAmount },
    });
    const { hash } = await aptos.signAndSubmitTransaction({ signer, transaction });
    await confirm(`On-chain multisig ${label}`, hash);
  }

  const funding = await aptos.fundAccount({ accountAddress: creator.accountAddress, amount: 100_000_000 });
  await confirm("On-chain multisig creator funding", funding.hash);
  const [nextMultisigAddress] = await aptos.view<[string]>({
    payload: {
      function: "0x1::multisig_account::get_next_multisig_account_address",
      functionArguments: [creator.accountAddress],
    },
  });
  const address = AccountAddress.from(nextMultisigAddress);
  console.log(`5-of-9 on-chain multisig address: ${address}`);
  console.log(`On-chain multisig recipient: ${recipient}`);
  const otherAddresses = otherOwners.map((owner) => owner.accountAddress);
  await send("creation", creator, {
    function: "0x1::multisig_account::create_with_owners",
    functionArguments: [otherAddresses, THRESHOLD, [], []],
  });
  const resource = await aptos.getAccountResource<{ owners: string[]; num_signatures_required: string }>({
    accountAddress: address,
    resourceType: "0x1::multisig_account::MultisigAccount",
  });
  assert.equal(Number(resource.num_signatures_required), THRESHOLD);
  assert.deepEqual(
    resource.owners.map((owner) => AccountAddress.from(owner).toStringLong()).sort(),
    owners.map((owner) => owner.accountAddress.toStringLong()).sort(),
  );

  const fundingAddresses = [address, ...otherAddresses];
  await send(
    "batch funding for the multisig and eight owners",
    creator,
    {
      function: "0x1::aptos_account::batch_transfer",
      functionArguments: [fundingAddresses, fundingAddresses.map(() => 8_000_000)],
    },
    100_000,
  );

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

  async function proposeApproveAndExecute([proposer, ...approvers]: Account[]) {
    const sequence = (await lastResolvedSequence()) + 1n;
    await send(`proposal ${sequence}`, proposer, {
      function: "0x1::multisig_account::create_transaction",
      functionArguments: [address, transfer.bcsToBytes()],
    });

    async function approve(owner: Account) {
      await send(`proposal ${sequence} approval from ${owner.accountAddress}`, owner, {
        function: "0x1::multisig_account::approve_transaction",
        functionArguments: [address, sequence],
      });
    }

    // The proposer already voted. Its execution cannot contribute an additional approval.
    for (const owner of approvers.slice(0, -1)) {
      await approve(owner);
    }
    assert.equal(await canBeExecuted(sequence), false);
    const raw = await generateRawTransaction({
      aptosConfig: config,
      sender: proposer.accountAddress,
      payload: new TransactionPayloadMultiSig(new MultiSig(address)),
      options: { maxGasAmount: ownerMaxGasAmount },
    });
    const execution = new SimpleTransaction(raw);
    await assert.rejects(() => aptos.signAndSubmitTransaction({ signer: proposer, transaction: execution }), {
      message: /\bMULTISIG_TRANSACTION_INSUFFICIENT_APPROVALS\b/,
    });
    console.log(`On-chain multisig rejected execution of proposal ${sequence} with four approvals.`);

    await approve(approvers[approvers.length - 1]);
    assert.equal(await canBeExecuted(sequence), true);
    const { hash } = await aptos.signAndSubmitTransaction({ signer: proposer, transaction: execution });
    await confirm(`On-chain multisig proposal ${sequence} execution`, hash);
    assert.equal(await lastResolvedSequence(), sequence);
  }

  // The two voting groups overlap by one owner and exercise all nine owner keys.
  await proposeApproveAndExecute(owners.slice(0, THRESHOLD));
  await proposeApproveAndExecute(owners.slice(KEY_COUNT - THRESHOLD));
  assert.equal(await aptos.getBalance({ accountAddress: recipient, asset: APT }), 2 * TRANSFER_AMOUNT);
  console.log("On-chain multisig recipient received 200 octas.");
}

const results = await Promise.allSettled([transferWithMultiKey(), transferWithOnChainMultisig()]);
for (const result of results) {
  if (result.status === "rejected") {
    console.error(result.reason);
    process.exitCode = 1;
  }
}
