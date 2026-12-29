// Copyright © Aptos Foundation
// SPDX-License-Identifier: Apache-2.0

// Run with `pnpm --dir examples/typescript run ml_dsa_44_account` after building the SDK.
// Demonstrates FIPS 204 ML-DSA-44 SingleKey accounts, AIP-80 encoding, SLIP-0010 HD derivation,
// hedged signing, BCS authenticator round-tripping, simulation, and a live devnet transfer.

import assert from "node:assert/strict";
import {
  Account,
  AccountAddress,
  AccountAuthenticator,
  AnyPublicKeyVariant,
  Aptos,
  AptosConfig,
  Deserializer,
  Hex,
  Network,
  PrivateKey,
  PrivateKeyVariants,
  SigningSchemeInput,
} from "@aptos-labs/ts-sdk";
import { MlDsa44PrivateKey, MlDsa44PublicKey, MlDsa44Signature } from "@aptos-labs/ts-sdk/ml-dsa-44";

const FUND_AMOUNT = 100_000_000;
const TRANSFER_AMOUNT = 100;
// Public test mnemonic from the cross-SDK ML-DSA-44 derivation vectors. Never use it for real funds.
const EXAMPLE_MNEMONIC = "shoot island position soft burden budget tooth cruel issue economy destroy above";
const aptos = new Aptos(
  new AptosConfig({ network: Network.DEVNET, transactionGenerationConfig: { defaultMaxGasAmount: 100_000 } }),
);

function checkMlDsa44PublicKey(key: unknown) {
  assert(key && typeof key === "object" && "type" in key);
  assert(key.type === "ml_dsa44" || key.type === "ml_dsa_44", `Unexpected ML-DSA-44 public key type: ${key.type}`);
}

// 1. Generate SingleKey accounts via both Account.generate and MlDsa44PrivateKey.generate.
const generated = Account.generate({ scheme: SigningSchemeInput.MlDsa44 });
const senderKey = MlDsa44PrivateKey.generate();
const sender = Account.fromPrivateKey({ privateKey: senderKey });
const recipient = generated.accountAddress;

assert.equal(senderKey.toUint8Array().length, MlDsa44PrivateKey.LENGTH);
assert.equal(sender.publicKey.publicKey.toUint8Array().length, MlDsa44PublicKey.LENGTH);
assert.equal(sender.publicKey.variant, AnyPublicKeyVariant.MlDsa44);
console.log(`Generated ML-DSA-44 sender: ${sender.accountAddress}`);
console.log(`Generated ML-DSA-44 recipient: ${recipient}`);

// 2. Demonstrate AIP-80 formatting and strict parsing for private keys, public keys, and signatures.
const privateKeyAip80 = senderKey.toAIP80String();
assert(privateKeyAip80.startsWith("ml-dsa-44-priv-0x"));
assert.equal(privateKeyAip80, PrivateKey.formatPrivateKey(senderKey.toHexString(), PrivateKeyVariants.MlDsa44));
const parsedPrivateKey = new MlDsa44PrivateKey(privateKeyAip80, true);
assert.deepEqual(parsedPrivateKey.toUint8Array(), senderKey.toUint8Array());

const senderPublicKey = senderKey.publicKey();
const publicKeyAip80 = senderPublicKey.toAIP80String();
assert(publicKeyAip80.startsWith("ml-dsa-44-pub-0x"));
const parsedPublicKey = new MlDsa44PublicKey(publicKeyAip80, true);
assert.deepEqual(parsedPublicKey.toUint8Array(), senderPublicKey.toUint8Array());
console.log(`AIP-80 public key prefix verified (${publicKeyAip80.slice(0, 32)}...)`);

// 3. Demonstrate SLIP-0010 hardened HD derivation ("ML-DSA-44 seed").
const derived0 = Account.fromDerivationPath({
  path: "m/44'/637'/0'/0'/0'",
  mnemonic: EXAMPLE_MNEMONIC,
  scheme: SigningSchemeInput.MlDsa44,
});
const derived1 = Account.fromDerivationPath({
  path: "m/44'/637'/1'/0'/0'",
  mnemonic: EXAMPLE_MNEMONIC,
  scheme: SigningSchemeInput.MlDsa44,
});
assert.equal(
  derived0.accountAddress.toStringLong(),
  "0x615700dfe38d7d9d81e8a7e812039a33fcbd5348d09c6bbcda4459c68d74764a",
);
assert.equal(
  derived1.accountAddress.toStringLong(),
  "0x21b683818bf0dd39444ed9155643026c960c9ff334c3bc55e86a55be61937dac",
);
console.log(`Derived HD account 0: ${derived0.accountAddress}`);
console.log(`Derived HD account 1: ${derived1.accountAddress}`);

// 4. Demonstrate hedged (randomized) signing and AIP-80 signature round-trip.
const message = new TextEncoder().encode("hello aptos ml-dsa-44");
const sig1 = senderKey.sign(message);
const sig2 = senderKey.sign(message);
assert.equal(sig1.toUint8Array().length, MlDsa44Signature.LENGTH);
assert.equal(sig2.toUint8Array().length, MlDsa44Signature.LENGTH);
assert.notEqual(Hex.fromHexInput(sig1.toUint8Array()).toString(), Hex.fromHexInput(sig2.toUint8Array()).toString());
assert.equal(senderPublicKey.verifySignature({ message, signature: sig1 }), true);
assert.equal(senderPublicKey.verifySignature({ message, signature: sig2 }), true);
assert.equal(
  senderPublicKey.verifySignature({ message: new TextEncoder().encode("tampered"), signature: sig1 }),
  false,
);

const signatureAip80 = sig1.toAIP80String();
assert(signatureAip80.startsWith("ml-dsa-44-sig-0x"));
const parsedSignature = new MlDsa44Signature(signatureAip80, true);
assert.equal(parsedPublicKey.verifySignature({ message, signature: parsedSignature }), true);
console.log("Verified hedged ML-DSA-44 signing (two distinct valid 2,420-byte signatures) and AIP-80 round-trip.");

// 5. Fund on devnet, simulate with the 2,420-byte placeholder signature, BCS round-trip the authenticator, and submit.
await aptos.fundAccount({ accountAddress: sender.accountAddress, amount: FUND_AMOUNT });
const transaction = await aptos.transaction.build.simple({
  sender: sender.accountAddress,
  data: {
    function: "0x1::aptos_account::transfer",
    functionArguments: [recipient, TRANSFER_AMOUNT],
  },
});

const [simulation] = await aptos.transaction.simulate.simple({
  signerPublicKey: sender.publicKey,
  transaction,
});
assert.equal(simulation.success, true, `Simulation failed: ${simulation.vm_status}`);
console.log(`Simulation succeeded (gas_used=${simulation.gas_used}).`);

const senderAuthenticator = aptos.transaction.sign({ signer: sender, transaction });
const authenticatorBytes = senderAuthenticator.bcsToBytes();
const deserializedAuthenticator = AccountAuthenticator.deserialize(new Deserializer(authenticatorBytes));
assert.deepEqual(deserializedAuthenticator.bcsToBytes(), authenticatorBytes);

const pending = await aptos.transaction.submit.simple({
  transaction,
  senderAuthenticator: deserializedAuthenticator,
});
const committed = await aptos.waitForTransaction({ transactionHash: pending.hash, options: { checkSuccess: true } });
assert.equal(committed.type, "user_transaction");
assert(AccountAddress.from(committed.sender).equals(sender.accountAddress));
assert(committed.signature && "public_key" in committed.signature);
checkMlDsa44PublicKey(committed.signature.public_key);
console.log(`Committed ML-DSA-44 transfer: https://explorer.aptoslabs.com/txn/${pending.hash}?network=devnet`);

const recipientBalance = await aptos.getBalance({ accountAddress: recipient, asset: "0x1::aptos_coin::AptosCoin" });
assert.equal(recipientBalance, TRANSFER_AMOUNT);
console.log(`Recipient ${recipient} received ${recipientBalance} octas.`);

// 6. Best-effort memory clearing for ephemeral key material.
parsedPrivateKey.clear();
assert.equal(parsedPrivateKey.isCleared(), true);
console.log("Cleared parsed ephemeral private key from memory.");
