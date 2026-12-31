// Copyright © Aptos Foundation
// SPDX-License-Identifier: Apache-2.0

// Run with `pnpm --dir examples/typescript run rotate_post_quantum_multikey` after building the SDK.
// Each run uses fresh, disposable devnet keys and funds the sender from the faucet.

import assert from "node:assert/strict";
import {
  Account,
  AccountAddress,
  Aptos,
  AptosApiError,
  AptosConfig,
  type InputEntryFunctionData,
  MultiKeyAccount,
  Network,
  type SimpleTransaction,
  SigningSchemeInput,
} from "@aptos-labs/ts-sdk";
import { SlhDsaSha2128sPrivateKey } from "@aptos-labs/ts-sdk/slh-dsa-sha2-128s";

const FUND_AMOUNT = 100_000_000;
const TRANSFER_AMOUNT = 100;
const aptos = new Aptos(
  new AptosConfig({ network: Network.DEVNET, transactionGenerationConfig: { defaultMaxGasAmount: 100_000 } }),
);

const firstPqSigner = Account.fromPrivateKey({ privateKey: SlhDsaSha2128sPrivateKey.generate() });
const nextPqSigner = Account.fromPrivateKey({ privateKey: SlhDsaSha2128sPrivateKey.generate() });
const ed25519Signer = Account.generate({ scheme: SigningSchemeInput.Ed25519, legacy: false });
const secp256k1Signer = Account.generate({ scheme: SigningSchemeInput.Secp256k1Ecdsa });

// The classical key comes first and the SLH-DSA key second, the canonical order of hybrid accounts
// (`createHybridMultiKey` in `@aptos-labs/ts-sdk/slh-dsa-sha2-128s`). The order changes the auth key.
const initialAccount = MultiKeyAccount.fromPublicKeysAndSigners({
  publicKeys: [ed25519Signer.publicKey, firstPqSigner.publicKey],
  signaturesRequired: 2,
  signers: [ed25519Signer, firstPqSigner],
});
const address = initialAccount.accountAddress;
const afterPqRotation = MultiKeyAccount.fromPublicKeysAndSigners({
  address,
  publicKeys: [ed25519Signer.publicKey, nextPqSigner.publicKey],
  signaturesRequired: 2,
  signers: [ed25519Signer, nextPqSigner],
});
const afterClassicalRotation = MultiKeyAccount.fromPublicKeysAndSigners({
  address,
  publicKeys: [secp256k1Signer.publicKey, nextPqSigner.publicKey],
  signaturesRequired: 2,
  signers: [secp256k1Signer, nextPqSigner],
});

const recipient = Account.generate().accountAddress;
const transfer: InputEntryFunctionData = {
  function: "0x1::aptos_account::transfer",
  functionArguments: [recipient, TRANSFER_AMOUNT],
};

async function checkAuthKey(signer: MultiKeyAccount) {
  const { authentication_key } = await aptos.getAccountInfo({ accountAddress: address });
  assert(AccountAddress.from(authentication_key).equals(signer.publicKey.authKey().derivedAddress()));
  console.log(`Active authentication key: ${authentication_key}`);
}

async function submit(label: string, signer: MultiKeyAccount, transaction: SimpleTransaction) {
  const pending = await aptos.signAndSubmitTransaction({ signer, transaction });
  console.log(`${label}: https://explorer.aptoslabs.com/txn/${pending.hash}?network=devnet`);
  const committed = await aptos.waitForTransaction({ transactionHash: pending.hash, options: { checkSuccess: true } });
  assert.equal(committed.type, "user_transaction");
  assert(AccountAddress.from(committed.sender).equals(address));
}

async function rotateAndTransfer(label: string, currentSigner: MultiKeyAccount, nextSigner: MultiKeyAccount) {
  // Rotate to the hash of the complete replacement MultiKey, including its threshold.
  const rotation = await aptos.transaction.build.simple({
    sender: address,
    data: {
      function: "0x1::account::rotate_authentication_key_call",
      functionArguments: [nextSigner.publicKey.authKey().toUint8Array()],
    },
  });
  await submit(label, currentSigner, rotation);
  await checkAuthKey(nextSigner);

  const transaction = await aptos.transaction.build.simple({ sender: address, data: transfer });
  await assert.rejects(
    () => aptos.signAndSubmitTransaction({ signer: currentSigner, transaction }),
    (error) => error instanceof AptosApiError && /\bINVALID_AUTH_KEY\b/.test(error.message),
  );
  console.log("Devnet rejected the stale key set with INVALID_AUTH_KEY.");
  await submit("Transfer with replacement key set", nextSigner, transaction);
}

console.log(`2-of-2 MultiKey account: ${address}`);
console.log(`Recipient: ${recipient}`);
const funding = await aptos.fundAccount({ accountAddress: address, amount: FUND_AMOUNT });
console.log(`Funding: https://explorer.aptoslabs.com/txn/${funding.hash}?network=devnet`);

await checkAuthKey(initialAccount);
await submit(
  "Transfer with initial Ed25519 and SLH-DSA keys",
  initialAccount,
  await aptos.transaction.build.simple({ sender: address, data: transfer }),
);
await rotateAndTransfer("Replace the SLH-DSA key", initialAccount, afterPqRotation);
await rotateAndTransfer("Replace Ed25519 with Secp256k1", afterPqRotation, afterClassicalRotation);

const balance = await aptos.getBalance({ accountAddress: recipient, asset: "0x1::aptos_coin::AptosCoin" });
assert.equal(balance, 3 * TRANSFER_AMOUNT);
console.log(`Verified three transfers. Recipient balance: ${balance} octas.`);
