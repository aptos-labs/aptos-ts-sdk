// Copyright © Aptos Foundation
// SPDX-License-Identifier: Apache-2.0

/**
 * Maximum nesting depth of type arguments accepted when parsing a type string or
 * deserializing a BCS-encoded TypeTag (e.g. `vector<vector<u8>>` has depth 2).
 *
 * aptos-core rejects TypeTags nested deeper than 8 in transactions
 * (`safe_serialize::MAX_TYPE_TAG_NESTING`), but Move modules may declare deeper
 * parameter types that show up in ABIs, so this limit is deliberately more generous.
 * Its purpose is to fail with a clear error instead of overflowing the call stack
 * on malicious or corrupted input.
 *
 * Not part of the public API.
 * @group Implementation
 * @category Transactions
 */
export const MAX_TYPE_TAG_NESTING = 64;
