// Copyright © Aptos Foundation
// SPDX-License-Identifier: Apache-2.0

// Run with `pnpm --dir examples/typescript run ml_dsa_44_transactions` after building the SDK.

import assert from "node:assert/strict";
import {
  Account,
  AccountAddress,
  Aptos,
  AptosConfig,
  type MultiAgentTransaction,
  MultiKeyAccount,
  Network,
} from "@aptos-labs/ts-sdk";
import { MlDsa44PrivateKey } from "@aptos-labs/ts-sdk/ml-dsa-44";

// Compiled with `aptos move compile-script` (CLI 9.6.0, AptosFramework from aptos-cli-v9.5.1).
// script {
//     use aptos_framework::aptos_account;
//     fun main(sender: &signer, recipient: address, amount: u64) {
//         aptos_account::transfer(sender, recipient, amount);
//     }
// }
const SINGLE_SIGNER_SCRIPT =
  "0xa11ceb0b0a00000a06010002030208050a0607102508354010751f0102000300010001010103060c050300083c53454c463e5f30046d61696e0d6170746f735f6163636f756e74087472616e73666572ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff000000000000000000000000000000000000000000000000000000000000000114636f6d70696c6174696f6e5f6d65746164617461090003322e3003322e3400000101050b000b010b02110002";

// script {
//     use aptos_framework::aptos_account;
//     fun main(first: &signer, second: &signer, recipient: address, first_amount: u64, second_amount: u64) {
//         aptos_account::transfer(first, recipient, first_amount);
//         aptos_account::transfer(second, recipient, second_amount);
//     }
// }
const MULTI_AGENT_SCRIPT =
  "0xa11ceb0b0a00000a06010002030208050a0e071825083d40107d1f0102000302010001010105060c060c0503030003060c0503083c53454c463e5f30046d61696e0d6170746f735f6163636f756e74087472616e73666572ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff000000000000000000000000000000000000000000000000000000000000000114636f6d70696c6174696f6e5f6d65746164617461090003322e3003322e3400000101090b000a020b0311000b010b020b04110002";

const FUND_AMOUNT = 100_000_000;
const SENDER_AMOUNT = 100;
const SECONDARY_AMOUNT = 150;
const aptos = new Aptos(
  new AptosConfig({ network: Network.DEVNET, transactionGenerationConfig: { defaultMaxGasAmount: 100_000 } }),
);

function generateSigner() {
  return Account.fromPrivateKey({ privateKey: MlDsa44PrivateKey.generate() });
}

const sender = generateSigner();
const secondary = generateSigner();
const feePayer = generateSigner();
const recipient = generateSigner().accountAddress;

function balanceOf(accountAddress: AccountAddress) {
  return aptos.getBalance({ accountAddress, asset: "0x1::aptos_coin::AptosCoin" });
}

function checkMlDsa44(authenticator: unknown) {
  assert(authenticator && typeof authenticator === "object" && "public_key" in authenticator);
  checkMlDsa44PublicKey(authenticator.public_key);
}

function checkMlDsa44PublicKey(key: unknown) {
  assert(key && typeof key === "object" && "type" in key);
  assert(key.type === "ml_dsa44" || key.type === "ml_dsa_44", `Unexpected ML-DSA-44 public key type: ${key.type}`);
}

async function confirm(label: string, hash: string) {
  const committed = await aptos.waitForTransaction({ transactionHash: hash, options: { checkSuccess: true } });
  assert.equal(committed.type, "user_transaction");
  console.log(`${label}: https://explorer.aptoslabs.com/txn/${hash}?network=devnet`);
  return committed;
}

console.log(`ML-DSA-44 sender: ${sender.accountAddress}`);
console.log(`ML-DSA-44 secondary signer: ${secondary.accountAddress}`);
console.log(`ML-DSA-44 fee payer: ${feePayer.accountAddress}`);
for (const signer of [sender, secondary, feePayer]) {
  await aptos.fundAccount({ accountAddress: signer.accountAddress, amount: FUND_AMOUNT });
}

const sponsored = await aptos.transaction.build.simple({
  sender: sender.accountAddress,
  withFeePayer: true,
  data: { function: "0x1::aptos_account::transfer", functionArguments: [recipient, SENDER_AMOUNT] },
});
const sponsorAuthenticator = aptos.transaction.signAsFeePayer({ signer: feePayer, transaction: sponsored });
const sponsoredEntry = await aptos.transaction.submit.simple({
  transaction: sponsored,
  senderAuthenticator: aptos.transaction.sign({ signer: sender, transaction: sponsored }),
  feePayerAuthenticator: sponsorAuthenticator,
});
const sponsoredReceipt = await confirm("ML-DSA-44 fee payer sponsors an entry-function transfer", sponsoredEntry.hash);
assert(sponsoredReceipt.signature?.type === "fee_payer_signature" && "fee_payer_address" in sponsoredReceipt.signature);
assert(AccountAddress.from(sponsoredReceipt.signature.fee_payer_address).equals(feePayer.accountAddress));
checkMlDsa44(sponsoredReceipt.signature.fee_payer_signer);
assert.equal(await balanceOf(sender.accountAddress), FUND_AMOUNT - SENDER_AMOUNT);
assert((await balanceOf(feePayer.accountAddress)) < FUND_AMOUNT, "The payer must cover the fee");

const script = await aptos.transaction.build.simple({
  sender: sender.accountAddress,
  data: { bytecode: SINGLE_SIGNER_SCRIPT, functionArguments: [recipient, SENDER_AMOUNT] },
});
const direct = await aptos.signAndSubmitTransaction({ signer: sender, transaction: script });
const directReceipt = await confirm("ML-DSA-44 sender executes a single-signer Move script", direct.hash);
assert.equal(directReceipt.payload.type, "script_payload");
checkMlDsa44(directReceipt.signature);
assert.equal(await balanceOf(recipient), 2 * SENDER_AMOUNT);

function buildMultiAgentScript(args: {
  scriptSender: Account;
  withFeePayer: boolean;
  nonce?: bigint;
  amount?: number;
}) {
  const { scriptSender, withFeePayer, nonce, amount = SENDER_AMOUNT } = args;
  return aptos.transaction.build.multiAgent({
    sender: scriptSender.accountAddress,
    secondarySignerAddresses: [secondary.accountAddress],
    withFeePayer,
    options: nonce === undefined ? undefined : { replayProtectionNonce: nonce },
    data: { bytecode: MULTI_AGENT_SCRIPT, functionArguments: [recipient, amount, SECONDARY_AMOUNT] },
  });
}

function signAndSubmitMultiAgentScript(transaction: MultiAgentTransaction, scriptSender: Account) {
  const feePayerAuthenticator = transaction.feePayerAddress
    ? aptos.transaction.signAsFeePayer({ signer: feePayer, transaction })
    : undefined;
  return aptos.transaction.submit.multiAgent({
    transaction,
    senderAuthenticator: aptos.transaction.sign({ signer: scriptSender, transaction }),
    additionalSignersAuthenticators: [aptos.transaction.sign({ signer: secondary, transaction })],
    feePayerAuthenticator,
  });
}

async function submitMultiAgentScript(withFeePayer: boolean) {
  const [senderBefore, secondaryBefore, payerBefore] = await Promise.all(
    [sender, secondary, feePayer].map((signer) => balanceOf(signer.accountAddress)),
  );
  const transaction = await buildMultiAgentScript({ scriptSender: sender, withFeePayer });
  const { hash } = await signAndSubmitMultiAgentScript(transaction, sender);
  const receipt = await confirm(withFeePayer ? "Sponsored multi-agent Move script" : "Multi-agent Move script", hash);
  assert.equal(receipt.payload.type, "script_payload");
  const signature = receipt.signature;
  const senderAfter = await balanceOf(sender.accountAddress);
  const payerAfter = await balanceOf(feePayer.accountAddress);
  if (withFeePayer) {
    assert(signature?.type === "fee_payer_signature" && "fee_payer_address" in signature);
    assert(AccountAddress.from(signature.fee_payer_address).equals(feePayer.accountAddress));
    checkMlDsa44(signature.fee_payer_signer);
    assert.equal(senderBefore - senderAfter, SENDER_AMOUNT);
    assert(payerBefore > payerAfter, "The ML-DSA-44 payer must cover the fee");
  } else {
    assert(signature?.type === "multi_agent_signature" && "secondary_signers" in signature);
    assert(senderBefore - senderAfter > SENDER_AMOUNT, "The sender must cover the fee");
    assert.equal(payerBefore, payerAfter);
  }
  assert.deepEqual(
    signature.secondary_signer_addresses.map((address) => AccountAddress.from(address).toStringLong()),
    [secondary.accountAddress.toStringLong()],
  );
  checkMlDsa44(signature.sender);
  checkMlDsa44(signature.secondary_signers[0]);
  assert.equal(secondaryBefore - (await balanceOf(secondary.accountAddress)), SECONDARY_AMOUNT);
}

await submitMultiAgentScript(false);
await submitMultiAgentScript(true);

const keys = Array.from({ length: 3 }, generateSigner);
const multiKeySender = MultiKeyAccount.fromPublicKeysAndSigners({
  publicKeys: keys.map((key) => key.publicKey),
  signaturesRequired: 2,
  signers: keys.slice(0, 2),
});
const accountAddress = multiKeySender.accountAddress;
await aptos.fundAccount({ accountAddress, amount: FUND_AMOUNT });
const { sequence_number: sequenceBefore } = await aptos.getAccountInfo({ accountAddress });
const [secondaryBefore, payerBefore] = await Promise.all(
  [secondary, feePayer].map((signer) => balanceOf(signer.accountAddress)),
);
const [nonce] = crypto.getRandomValues(new BigUint64Array(1));
const orderless = await buildMultiAgentScript({ scriptSender: multiKeySender, withFeePayer: true, nonce });
const submitted = await signAndSubmitMultiAgentScript(orderless, multiKeySender);
const receipt = await confirm(
  "Orderless sponsored multi-agent Move script with a 2-of-3 ML-DSA-44 MultiKey",
  submitted.hash,
);
assert.equal(receipt.payload.type, "script_payload");
assert.equal(receipt.replay_protection_nonce, nonce.toString());
assert.equal((await aptos.getAccountInfo({ accountAddress })).sequence_number, sequenceBefore);

const auth = receipt.signature;
assert(auth?.type === "fee_payer_signature" && "fee_payer_address" in auth);
assert(AccountAddress.from(receipt.sender).equals(accountAddress));
assert(AccountAddress.from(auth.fee_payer_address).equals(feePayer.accountAddress));
assert.deepEqual(
  auth.secondary_signer_addresses.map((address) => AccountAddress.from(address).toStringLong()),
  [secondary.accountAddress.toStringLong()],
);
checkMlDsa44(auth.fee_payer_signer);
checkMlDsa44(auth.secondary_signers[0]);
assert("public_keys" in auth.sender && Array.isArray(auth.sender.public_keys));
assert.equal(auth.sender.public_keys.length, 3);
auth.sender.public_keys.forEach(checkMlDsa44PublicKey);
assert("signatures" in auth.sender && Array.isArray(auth.sender.signatures));
assert.equal(auth.sender.signatures.length, 2);
assert("signatures_required" in auth.sender && auth.sender.signatures_required === 2);

// Change a transfer amount so the second transaction has a different payload and reuses only the nonce.
const duplicate = await buildMultiAgentScript({
  scriptSender: multiKeySender,
  withFeePayer: true,
  nonce,
  amount: SENDER_AMOUNT + 1,
});
await assert.rejects(() => signAndSubmitMultiAgentScript(duplicate, multiKeySender), {
  message: /\bNONCE_ALREADY_USED\b/,
});
console.log(`Devnet rejected nonce ${nonce} on a different payload. Sender sequence remained ${sequenceBefore}.`);
assert.equal(await balanceOf(accountAddress), FUND_AMOUNT - SENDER_AMOUNT);
assert.equal(secondaryBefore - (await balanceOf(secondary.accountAddress)), SECONDARY_AMOUNT);
assert(payerBefore > (await balanceOf(feePayer.accountAddress)), "The ML-DSA-44 payer must cover the fee");

const expected = 2 * SENDER_AMOUNT + 3 * (SENDER_AMOUNT + SECONDARY_AMOUNT);
assert.equal(await balanceOf(recipient), expected);
console.log(`Recipient ${recipient} received ${expected} octas across five transactions.`);
