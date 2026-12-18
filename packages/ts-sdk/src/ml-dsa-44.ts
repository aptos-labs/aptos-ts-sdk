// Copyright © Aptos Foundation
// SPDX-License-Identifier: Apache-2.0

/**
 * FIPS 204 ML-DSA-44 (post-quantum) signing primitives.
 *
 * Import from `@aptos-labs/ts-sdk/ml-dsa-44` so your bundle only pulls in
 * `@noble/post-quantum` when you use this scheme.
 *
 * @packageDocumentation
 */
export * from "./core/crypto/mlDsa44.js";
