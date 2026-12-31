// Copyright © Aptos Foundation
// SPDX-License-Identifier: Apache-2.0

/**
 * SLH-DSA-SHA2-128s (post-quantum) signing primitives, and hybrid accounts: 2-of-2 MultiKey accounts
 * of an Ed25519 key and the SLH-DSA-SHA2-128s key derived from its private key.
 *
 * Import from `@aptos-labs/ts-sdk/slh-dsa-sha2-128s` so your bundle only pulls in
 * `@noble/post-quantum` when you use this scheme.
 *
 * @packageDocumentation
 */
export * from "./core/crypto/slhDsaSha2128s.js";
export * from "./core/crypto/hybridSlhDsaSha2128s.js";
export * from "./account/hybridAccount.js";
