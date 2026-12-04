# Upgrade Guide: v7.x → v8.0.0

## Overview

v8.0.0 adds post-quantum **SLH-DSA-SHA2-128s (AIP-137)** signature support via `@aptos-labs/ts-sdk/slh-dsa-sha2-128s`, adds `@noble/post-quantum` as a required runtime dependency (kept out of non-SLH bundles via subpath isolation), moves `@aptos-labs/aptos-cli` to an optional peer dependency, types `MoveStructType` for ABI lookups, and hardens BCS ULEB128 deserialization.

## Breaking Changes

### 1. `@aptos-labs/aptos-cli` is now an optional peer dependency (`^3.0.0`)

`@aptos-labs/aptos-cli` is no longer installed automatically as a runtime dependency of `@aptos-labs/ts-sdk`. It is only needed if you use the `@aptos-labs/ts-sdk/cli` subpath (`LocalNode` or `Move`).

**If you use `@aptos-labs/ts-sdk/cli`**, install `@aptos-labs/aptos-cli` explicitly in your project:

```bash
npm install --save-dev @aptos-labs/aptos-cli
# or
pnpm add -D @aptos-labs/aptos-cli
# or
yarn add -D @aptos-labs/aptos-cli
```

If `@aptos-labs/aptos-cli` is not installed when calling `LocalNode.start()` or any `Move` command, the SDK now throws an actionable error instead of falling back to `npx aptos`.

Browser and server applications that do not import `@aptos-labs/ts-sdk/cli` require no changes and benefit from a smaller install footprint.

### 2. `@noble/post-quantum` added as a required runtime dependency

`@noble/post-quantum` (`0.5.4`) is now a runtime dependency of `@aptos-labs/ts-sdk` to support SLH-DSA-SHA2-128s (AIP-137) post-quantum signatures.

Like `poseidon-lite` for `@aptos-labs/ts-sdk/keyless`, `@noble/post-quantum` is **isolated behind the `@aptos-labs/ts-sdk/slh-dsa-sha2-128s` subpath**, so bundlers keep it out of browser/application bundles unless you explicitly import that subpath.

### 3. `MoveStructType` is now typed as an ABI-friendly struct

`MoveStructType` was previously an empty placeholder type. It is now a structured interface (`type`, `fields`, and optional `genericTypeParams` / `abilities`), and `MoveValue` now accepts `{ vec: MoveValue[] }` values and struct field maps.

If your TypeScript code previously assigned arbitrary objects to `MoveStructType` without matching the struct shape, update those types to satisfy the new interface.

### 4. `Deserializer.deserializeUleb128AsU32` rejects non-canonical 5-byte ULEB128 prefixes

Previously, 5-byte ULEB128 inputs with a set continuation bit on the fifth byte (such as `[0xff, 0xff, 0xff, 0xff, 0x8f]` or `[0x80, 0x80, 0x80, 0x80, 0x80]`) could decode as a `u32`. They now throw an error to match canonical BCS decoding.

### 5. `Ed25519PublicKey.isInstance` rejects non-Ed25519 typed 32-byte keys

`Ed25519PublicKey.isInstance` previously checked only for a 32-byte `key.data` payload, which matched 32-byte `SlhDsaSha2128sPublicKey` instances. It now rejects keys carrying a `keyType` other than `"ed25519"`.

## New Features

### SLH-DSA-SHA2-128s Post-Quantum Signatures (AIP-137)

Import SLH-DSA primitives from `@aptos-labs/ts-sdk/slh-dsa-sha2-128s` (or use a bare side-effect import to register SLH-DSA support for `Account.generate`, `AnyPublicKey.deserialize`, `AnySignature.deserialize`, and `AccountUtils`):

```typescript
import { Account, SigningSchemeInput } from "@aptos-labs/ts-sdk";
import "@aptos-labs/ts-sdk/slh-dsa-sha2-128s";

const account = Account.generate({ scheme: SigningSchemeInput.SlhDsaSha2128s });
```

Or import the cryptographic primitives directly:

```typescript
import {
  SlhDsaSha2128sPrivateKey,
  SlhDsaSha2128sPublicKey,
  SlhDsaSha2128sSignature,
} from "@aptos-labs/ts-sdk/slh-dsa-sha2-128s";

const privateKey = SlhDsaSha2128sPrivateKey.generate();
const publicKey = privateKey.publicKey();
const signature = privateKey.sign(new TextEncoder().encode("hello aptos"));
```

## Questions?

If you encounter issues during migration, please open an issue at:
https://github.com/aptos-labs/aptos-ts-sdk/issues
