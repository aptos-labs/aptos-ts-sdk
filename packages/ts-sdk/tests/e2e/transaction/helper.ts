// Copyright © Aptos Foundation
// SPDX-License-Identifier: Apache-2.0

import { readFileSync } from "node:fs";
import {
  Account,
  AccountAddress,
  Aptos,
  UserTransactionResponse,
  TypeTag,
  EntryFunctionArgumentTypes,
  HexInput,
  InputGenerateTransactionData,
  InputViewFunctionData,
  SimpleEntryFunctionArgumentTypes,
  MoveVector,
  AnyRawTransaction,
  isUserTransactionResponse,
  Ed25519PrivateKey,
  InputEntryFunctionData,
  InputScriptData,
} from "../../../src/index.js";
import { EphemeralKeyPair } from "../../../src/account/EphemeralKeyPair.js";
import { generateTransactionPayload } from "../../../src/transactions/transactionBuilder/transactionBuilder.js";
import { FUND_AMOUNT, TRANSFER_AMOUNT } from "../../unit/helper.js";
import { getAptosClient } from "../helper.js";

export const EPHEMERAL_KEY_PAIR = new EphemeralKeyPair({
  privateKey: new Ed25519PrivateKey("ed25519-priv-0x1111111111111111111111111111111111111111111111111111111111111111"),
  expiryDateSecs: 9876543210, // Expires Friday, December 22, 2282 8:13:30 PM GMT
  blinder: new Uint8Array(31),
});

export async function publishPackage(
  aptos: Aptos,
  senderAccount: Account,
  metadataBytes: HexInput,
  codeBytes: Array<HexInput>,
) {
  const rawTransaction = await aptos.publishPackageTransaction({
    account: senderAccount.accountAddress,
    metadataBytes,
    moduleBytecode: codeBytes,
  });
  const signedTxn = await aptos.transaction.sign({
    signer: senderAccount,
    transaction: rawTransaction,
  });
  const txnHash = await aptos.transaction.submit.simple({
    transaction: rawTransaction,
    senderAuthenticator: signedTxn,
  });

  const response = await aptos.waitForTransaction({
    transactionHash: txnHash.hash,
  });

  if (!isUserTransactionResponse(response)) {
    throw new Error("Expected user transaction response");
  }

  return response;
}

// Instead of funding each account individually, we fund one twice, then send coins from it to the rest
// This results in 2 fund requests and 1 transaction instead of N fund requests. For running tests,
// this saves 10-15 seconds each run.
export async function fundAccounts(aptos: Aptos, accounts: Array<Account>) {
  // Fund first account
  const firstAccount = accounts[0];
  // Fund the first account twice to make sure it has enough coins to send to the rest
  await aptos.fundAccount({ accountAddress: firstAccount.accountAddress, amount: FUND_AMOUNT });
  await aptos.fundAccount({ accountAddress: firstAccount.accountAddress, amount: FUND_AMOUNT });
  // Get the addresses for `accounts[1..n]`
  const addressesRemaining = accounts.slice(1).map((account) => account.accountAddress);
  const amountToSend = Math.floor((FUND_AMOUNT * 2) / accounts.length);
  // Send coins from `account[0]` to `account[1..n]`
  const transaction = await aptos.transaction.build.simple({
    sender: firstAccount.accountAddress,
    data: {
      function: "0x1::aptos_account::batch_transfer",
      functionArguments: [
        new MoveVector(addressesRemaining),
        MoveVector.U64(addressesRemaining.map(() => amountToSend)),
      ],
    },
  });
  const signedTxn = await aptos.transaction.sign({
    signer: firstAccount,
    transaction,
  });
  const transactionResponse = await aptos.transaction.submit.simple({
    transaction,
    senderAuthenticator: signedTxn,
  });
  const response = await aptos.waitForTransaction({
    transactionHash: transactionResponse.hash,
  });
  if (!isUserTransactionResponse(response)) {
    throw new Error("Expected user transaction response");
  }
  return response;
}

export async function createAndFundMultisigAccount(owner: Account) {
  const { aptos } = getAptosClient();
  const payload: InputViewFunctionData = {
    function: "0x1::multisig_account::get_next_multisig_account_address",
    functionArguments: [owner.accountAddress.toString()],
  };
  const [multisigAddress] = await aptos.view<[string]>({ payload });
  const createMultisig = await aptos.transaction.build.simple({
    sender: owner.accountAddress,
    data: {
      function: "0x1::multisig_account::create",
      functionArguments: [1, [], []],
    },
  });
  const ownerAuthenticator = aptos.transaction.sign({ signer: owner, transaction: createMultisig });
  const res = await aptos.transaction.submit.simple({
    senderAuthenticator: ownerAuthenticator,
    transaction: createMultisig,
  });
  await aptos.waitForTransaction({ transactionHash: res.hash });
  await aptos.fundAccount({ accountAddress: multisigAddress, amount: FUND_AMOUNT });
  return multisigAddress;
}

export async function createMultisigTransaction(
  owner: Account,
  multisigAddress: string,
  multisigEntryFunction: InputEntryFunctionData,
) {
  const { aptos, config } = getAptosClient();
  const transactionPayload = await generateTransactionPayload({
    multisigAddress,
    function: multisigEntryFunction.function,
    functionArguments: multisigEntryFunction.functionArguments,
    aptosConfig: config,
  });
  const createMultisigTx = await aptos.transaction.build.simple({
    sender: owner.accountAddress,
    data: {
      function: "0x1::multisig_account::create_transaction",
      functionArguments: [multisigAddress, transactionPayload.multiSig.transaction_payload!.bcsToBytes()],
    },
  });

  const createMultisigTxAuthenticator = aptos.transaction.sign({ signer: owner, transaction: createMultisigTx });

  const createMultisigTxResponse = await aptos.transaction.submit.simple({
    senderAuthenticator: createMultisigTxAuthenticator,
    transaction: createMultisigTx,
  });
  await aptos.waitForTransaction({ transactionHash: createMultisigTxResponse.hash });
}

export async function createMultisigScriptTransaction(
  owner: Account,
  multisigAddress: string,
  scriptData: InputScriptData,
) {
  const { aptos } = getAptosClient();
  // Script / multisig-script payloads are built offline — no remote ABI / aptosConfig.
  const transactionPayload = await generateTransactionPayload({
    multisigAddress,
    bytecode: scriptData.bytecode,
    typeArguments: scriptData.typeArguments,
    functionArguments: scriptData.functionArguments,
  });
  const createMultisigTx = await aptos.transaction.build.simple({
    sender: owner.accountAddress,
    data: {
      function: "0x1::multisig_account::create_transaction",
      functionArguments: [multisigAddress, transactionPayload.multiSig.transaction_payload!.bcsToBytes()],
    },
  });

  const createMultisigTxAuthenticator = aptos.transaction.sign({ signer: owner, transaction: createMultisigTx });

  const createMultisigTxResponse = await aptos.transaction.submit.simple({
    senderAuthenticator: createMultisigTxAuthenticator,
    transaction: createMultisigTx,
  });
  await aptos.waitForTransaction({ transactionHash: createMultisigTxResponse.hash });
}

export async function simpleCoinTransactionHeler(aptos: Aptos, sender: Account, recipient: Account) {
  const senderFundTxn = await aptos.fundAccount({
    accountAddress: sender.accountAddress,
    amount: FUND_AMOUNT,
  });
  const recipientFundTxn = await aptos.fundAccount({
    accountAddress: recipient.accountAddress,
    amount: FUND_AMOUNT,
  });

  const senderOldBalance = await aptos.getAccountAPTAmount({
    accountAddress: sender.accountAddress,
    minimumLedgerVersion: Number(senderFundTxn.version),
  });
  const recipientOldBalance = await aptos.getAccountAPTAmount({
    accountAddress: recipient.accountAddress,
    minimumLedgerVersion: Number(recipientFundTxn.version),
  });

  const transaction = await aptos.transferCoinTransaction({
    sender: sender.accountAddress,
    recipient: recipient.accountAddress,
    amount: TRANSFER_AMOUNT,
  });

  const pendingTxn = await aptos.signAndSubmitTransaction({ signer: sender, transaction });
  const committedTxn = await aptos.waitForTransaction({ transactionHash: pendingTxn.hash });
  const version = Number(committedTxn.version);

  const senderNewBalance = await aptos.getAccountAPTAmount({
    accountAddress: sender.accountAddress,
    minimumLedgerVersion: version,
  });
  const recipientNewBalance = await aptos.getAccountAPTAmount({
    accountAddress: recipient.accountAddress,
    minimumLedgerVersion: version,
  });

  expect(senderOldBalance - senderNewBalance).toBeGreaterThan(TRANSFER_AMOUNT);
  expect(recipientNewBalance - recipientOldBalance).toEqual(TRANSFER_AMOUNT);
}

// Transaction builder helpers
// single signer
export async function rawTransactionHelper(
  aptos: Aptos,
  senderAccount: Account,
  functionName: string,
  typeArgs: TypeTag[],
  args: Array<EntryFunctionArgumentTypes | SimpleEntryFunctionArgumentTypes>,
): Promise<UserTransactionResponse> {
  const rawTransaction = await aptos.transaction.build.simple({
    sender: senderAccount.accountAddress,
    data: {
      function: `${senderAccount.accountAddress}::tx_args_module::${functionName}`,
      typeArguments: typeArgs,
      functionArguments: args,
    },
  });
  const senderAuthenticator = await aptos.transaction.sign({
    signer: senderAccount,
    transaction: rawTransaction,
  });
  const transactionResponse = await aptos.transaction.submit.simple({
    transaction: rawTransaction,
    senderAuthenticator,
  });
  const response = await aptos.waitForTransaction({
    transactionHash: transactionResponse.hash,
  });
  if (!isUserTransactionResponse(response)) {
    throw new Error("Expected user transaction response");
  }
  return response;
}

// multi agent/fee payer
export const rawTransactionMultiAgentHelper = async (
  aptos: Aptos,
  senderAccount: Account,
  functionName: string,
  typeArgs: Array<TypeTag>,
  args: Array<EntryFunctionArgumentTypes | SimpleEntryFunctionArgumentTypes>,
  secondarySignerAccounts: Array<Account>,
  feePayerAccount?: Account,
): Promise<UserTransactionResponse> => {
  let transactionData: InputGenerateTransactionData;
  let generatedTransaction: AnyRawTransaction;
  // Fee payer
  if (feePayerAccount) {
    transactionData = {
      sender: senderAccount.accountAddress,
      data: {
        function: `${senderAccount.accountAddress}::tx_args_module::${functionName}`,
        typeArguments: typeArgs,
        functionArguments: args,
      },
      secondarySignerAddresses: secondarySignerAccounts?.map((account) => account.accountAddress.data),
      withFeePayer: true,
    };
    generatedTransaction = await aptos.transaction.build.multiAgent(transactionData);
  } else if (secondarySignerAccounts) {
    transactionData = {
      sender: senderAccount.accountAddress,
      data: {
        function: `${senderAccount.accountAddress}::tx_args_module::${functionName}`,
        typeArguments: typeArgs,
        functionArguments: args,
      },
      secondarySignerAddresses: secondarySignerAccounts?.map((account) => account.accountAddress.data),
    };
    generatedTransaction = await aptos.transaction.build.multiAgent(transactionData);
  } else {
    transactionData = {
      sender: senderAccount.accountAddress,
      data: {
        function: `${senderAccount.accountAddress}::tx_args_module::${functionName}`,
        typeArguments: typeArgs,
        functionArguments: args,
      },
    };
    generatedTransaction = await aptos.transaction.build.simple(transactionData);
  }

  const senderAuthenticator = aptos.transaction.sign({
    signer: senderAccount,
    transaction: generatedTransaction,
  });

  const secondaryAuthenticators = secondarySignerAccounts.map((account) =>
    aptos.transaction.sign({
      signer: account,
      transaction: generatedTransaction,
    }),
  );

  let feePayerAuthenticator;
  let transactionResponse;
  if (feePayerAccount !== undefined) {
    feePayerAuthenticator = aptos.transaction.signAsFeePayer({
      signer: feePayerAccount,
      transaction: generatedTransaction,
    });
    transactionResponse = await aptos.transaction.submit.multiAgent({
      transaction: generatedTransaction,
      senderAuthenticator,
      additionalSignersAuthenticators: secondaryAuthenticators,
      feePayerAuthenticator,
    });
  } else {
    transactionResponse = await aptos.transaction.submit.multiAgent({
      transaction: generatedTransaction,
      senderAuthenticator,
      additionalSignersAuthenticators: secondaryAuthenticators,
    });
  }

  const response = await aptos.waitForTransaction({
    transactionHash: transactionResponse.hash,
  });
  if (!isUserTransactionResponse(response)) {
    throw new Error("Expected user transaction response");
  }
  return response;
};

export const PUBLISHER_ACCOUNT_PK = "ed25519-priv-0xc694948143dea59c195a4918d7fe06c2329624318a073b95f6078ce54940dae9";
export const PUBLISHER_ACCOUNT_ADDRESS = "2cca48b8b0d7f77ef28bfd608883c599680c5b8db8192c5e3baaae1aee45114c";

// script function byte code form `transfer/sources/script_coin_transfer.move`
export const TYPED_SCRIPT_TEST =
  "a11ceb0b060000000701000202020603080c04140405181a07321b084d2000000001040100010002030101000003040501000002010203060c0305010b0001090001090002060c0302050b000109000004636f696e04436f696e087769746864726177076465706f736974000000000000000000000000000000000000000000000000000000000000000101000001080b000b0138000c030b020b03380102";

// script function byte code from `arguments/sources/script.move` for the transaction_arguments.test.ts script function tests
export const MULTI_SIGNER_SCRIPT_ARGUMENT_TEST = `a11ceb0b060000000601000802080e03160a05203907596408bd0140000000010002010302040700000507010001030608000107020300030804010015060c060c060c060c060c050505050501020d0e03040f0508000b010108020a020001060c01050b01020d0e03040f0508000b010108020a02066f626a656374067369676e657206737472696e670e74785f617267735f6d6f64756c6506537472696e67064f626a6563740d456d7074795265736f757263650a616464726573735f6f66186173736572745f76616c7565735f666f725f7363726970740000000000000000000000000000000000000000000000000000000000000001${PUBLISHER_ACCOUNT_ADDRESS}000001490b0011000b0521040605100b04010b03010b02010b0101066400000000000000270b0111000b06210416051e0b04010b03010b0201066500000000000000270b0211000b07210424052a0b04010b0301066600000000000000270b0311000b0821043005340b0401066700000000000000270b0411000b0921043a053c066800000000000000270b0a0b0b0b0c0b0d0b0e0b0f0b100b110b120b130b14110102${PUBLISHER_ACCOUNT_ADDRESS}000001490b0011000b0521040605100b04010b03010b02010b0101066400000000000000270b0111000b06210416051e0b04010b03010b0201066500000000000000270b0211000b07210424052a0b04010b0301066600000000000000270b0311000b0821043005340b0401066700000000000000270b0411000b0921043a053c066800000000000000270b0a0b0b0b0c0b0d0b0e0b0f0b100b110b120b130b14110102${PUBLISHER_ACCOUNT_ADDRESS}000001150b0011000b012104060508066400000000000000270b020b030b040b050b060b070b080b090b0a0b0b0b0c110102`;

// Pre-compiled publish payload for `tests/move/arguments` (recompiled with Aptos CLI 9.7.0, bytecode v10)
const argumentTestsPublishPayload: {
  args: [{ value: string }, { value: [string] }];
} = JSON.parse(readFileSync(new URL("../../move/arguments/publish.json", import.meta.url), "utf8"));
export const ARGUMENT_TESTS_CONTRACT_METADATA: string = argumentTestsPublishPayload.args[0].value;
export const ARGUMENT_TESTS_CONTRACT_BYTECODE: string = argumentTestsPublishPayload.args[1].value[0];

export async function publishArgumentTestModule(
  aptos: Aptos,
  senderAccount: Account,
): Promise<UserTransactionResponse> {
  const response = await publishPackage(aptos, senderAccount, ARGUMENT_TESTS_CONTRACT_METADATA, [
    ARGUMENT_TESTS_CONTRACT_BYTECODE,
  ]);
  return response;
}

export const singleSignerScriptBytecode =
  "a11ceb0b060000000701000402040a030e0c041a04051e20073e30086e2000000001010204010001000308000104030401000105050601000002010203060c0305010b0001080101080102060c03010b0001090002050b00010900000a6170746f735f636f696e04636f696e04436f696e094170746f73436f696e087769746864726177076465706f7369740000000000000000000000000000000000000000000000000000000000000001000001080b000b0138000c030b020b03380102";

export const multiSignerScriptBytecode =
  "a11ceb0b060000000701000402040a030e18042608052e4307713e08af01200000000101020401000100030800010403040100010505060100010607040100010708060100000201020202030207060c060c0303050503030b000108010b000108010b0001080101080102060c03010b0001090002070b000109000b000109000002070b000109000302050b000109000a6170746f735f636f696e04636f696e04436f696e094170746f73436f696e087769746864726177056d657267650765787472616374076465706f73697400000000000000000000000000000000000000000000000000000000000000010000011a0b000a0238000c070b010a0338000c080d070b0838010d070b020b03160b061738020c090b040b0738030b050b09380302";

// Pre-compiled publish payload for `tests/move/transfer` (bytecode v10)
export const TRANSFER_PACKAGE_METADATA =
  "0x107472616e73616374696f6e5f746573740100000000000000004037423138443431364334314242373843313937364242354433323043313532443143413741393331343843324342454142394643434535433833453130303137ba011f8b08000000000002ff5d8f310ec2300c45779fa2ca928914562406162e81aaca4d4c1b9524559c168e4f524a07e4c54fffdbfebe4fa847eca9018f8eaa4b255244cfa8930dbe4dc449c042913315f1a8720980bba189bc21af2db1ba4e29f02de605af10c7067a9bb2590e294d7caeeb8cc3dc291d5c8dc5797862c75bab4324950d12222d65c8a1f51278ee8c8d85bf361716aa1fbf0bdbecce3207426322311337b0aaedaeaeb9df2701ff9f15a1151fec1509190201000001087472616e736665720000000300000000000000000000000000000000000000000000000000000000000000010e4170746f734672616d65776f726b00000000000000000000000000000000000000000000000000000000000000010b4170746f735374646c696200000000000000000000000000000000000000000000000000000000000000010a4d6f76655374646c696200";

export function getTransferPackageBytecode(accountAddress: AccountAddress): string {
  return `0xa11ceb0b0a00000a0901000602060a031034044408054c490795015208e7014010a7021f0cc6024c0000010201030101080002050401000100000001000101010204030401000101010206050101000101010007070100010101020808010100010101020909040100010101010202020402050203060c03050001080002060c03010b0101090002050b01010900010b0101080007060c060c030305050302070b010109000b0101090002070b0101090003020b010108000b01010800087472616e73666572094170746f73436f696e0a6170746f735f636f696e04636f696e08776974686472617704436f696e076465706f7369740a74776f5f62795f74776f056d657267650765787472616374${accountAddress.toStringWithoutPrefix()}000000000000000000000000000000000000000000000000000000000000000114636f6d70696c6174696f6e5f6d65746164617461090003322e3003322e340001040006080b000b0138000c030b020b03380102030104000a1a0b000a0238000c070b010a0338000c080d070b0838020d070b020b03160b061738030c080b040b0738010b050b0838010200`;
}

export async function publishTransferPackage(aptos: Aptos, senderAccount: Account) {
  await publishPackage(aptos, senderAccount, TRANSFER_PACKAGE_METADATA, [
    getTransferPackageBytecode(senderAccount.accountAddress),
  ]);
}

export const addPermissionDelegationScriptBytecode =
  "a11ceb0b0700000a0801001002101603262c04520405563d079301d70208ea034010aa041f0103010401060109010d010e011201140002080002080700030b0700040c0f0005100701000001050301010001020704050001030a05060001050f01080100010311090a000106130b01000107150b0100010002030702060c0a020001080001060c010a02010801010802010803010b0401090004060c08020b0401080303010c03060c060c03050802030b04010803060c0c083c53454c463e5f30046d61696e094170746f73436f696e0a6170746f735f636f696e04636f696e196d6967726174655f746f5f66756e6769626c655f73746f72650765643235353139256e65775f756e76616c6964617465645f7075626c69635f6b65795f66726f6d5f627974657314556e76616c6964617465645075626c69634b6579177065726d697373696f6e65645f64656c65676174696f6e0f67656e5f656432353531395f6b65790d44656c65676174696f6e4b65790b526174654c696d697465720c726174655f6c696d69746572066f7074696f6e046e6f6e65064f7074696f6e176164645f7065726d697373696f6e65645f68616e646c65167072696d6172795f66756e6769626c655f73746f7265146772616e745f6170745f7065726d697373696f6e167472616e73616374696f6e5f76616c69646174696f6e146772616e745f6761735f7065726d697373696f6effffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff000000000000000000000000000000000000000000000000000000000000000114636f6d70696c6174696f6e5f6d65746164617461090003322e3003322e3100000c170a0038000b01110111020c020a0038010c040b020b040600a0724e1809000011040c060a000e060600ca9a3b0000000011050b000e060600ca9a3b00000000110602";

// Pre-compiled publish payload for `tests/move/account_abstraction` (bytecode v10)
const ACCOUNT_ABSTRACTION_PACKAGE_METADATA =
  "0x136163636f756e745f6162737472616374696f6e0100000000000000004038444344393935443043323535313731363235324545383043453645383737443933313332373237333545333430374533383333343337363335424231413142aa011f8b08000000000002ff5d8db10ec2300c44777f45959d94198981859fa8aaca4d4c1bb575a2382de2ef71102cc8cbd9f7ced725740b4ed403e346cdb531e85cdcb90c384ac9e84a886ce0a02c2aaa7fb63a06a043ef338990f4e029adf145b9fa43f5f440ec895d20b1b754a2dcb3fe7fc6bcf4308552c1b9942497b6d575de47ebe2d662254fab567fe5e397b24a19c874d4e486819974977df4e1d3fa871b7803f9f65f2cd90000000211616e795f61757468656e74696361746f720000001968656c6c6f5f776f726c645f61757468656e74696361746f720000000300000000000000000000000000000000000000000000000000000000000000010e4170746f734672616d65776f726b00000000000000000000000000000000000000000000000000000000000000010b4170746f735374646c696200000000000000000000000000000000000000000000000000000000000000010a4d6f76655374646c696200";

function getAccountAbstractionModuleBytecode(accountAddress: AccountAddress): Array<string> {
  const addr = accountAddress.toStringWithoutPrefix();
  return [
    `0xa11ceb0b0a00000a0801000402040403080805100707173d0854401094011f0cb3010900000103010203000001000100010101020c0800010c0011616e795f61757468656e74696361746f720c61757468656e746963617465134162737472616374696f6e417574684461746109617574685f64617461${addr}000000000000000000000000000000000000000000000000000000000000000114636f6d70696c6174696f6e5f6d65746164617461090003322e3003322e340001000002020b000200`,
    `0xa11ceb0b0a00000a0901000402040403081005180f072753087a4006ba010f10c901520c9b021d000001030102030000010001000101010104030400010101020c0800010c000106080001060a021968656c6c6f5f776f726c645f61757468656e74696361746f720c61757468656e746963617465134162737472616374696f6e417574684461746109617574685f646174610d61757468656e74696361746f72${addr}00000000000000000000000000000000000000000000000000000000000000010a020c0b68656c6c6f20776f726c6414636f6d70696c6174696f6e5f6d65746164617461090003322e3003322e34126170746f733a3a6d657461646174615f76311f0101000000000000001245494e56414c49445f5349474e415455524500000000010000020a0e0111011407002104080b00020601000000000000002700`,
  ];
}

export async function publishAnyAuthenticatorAAPackage(aptos: Aptos, senderAccount: Account) {
  return publishPackage(
    aptos,
    senderAccount,
    ACCOUNT_ABSTRACTION_PACKAGE_METADATA,
    getAccountAbstractionModuleBytecode(senderAccount.accountAddress),
  );
}

export async function publishHelloWorldAAPackage(aptos: Aptos, senderAccount: Account) {
  return publishPackage(
    aptos,
    senderAccount,
    ACCOUNT_ABSTRACTION_PACKAGE_METADATA,
    getAccountAbstractionModuleBytecode(senderAccount.accountAddress),
  );
}
