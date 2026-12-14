// Copyright © Aptos Foundation
// SPDX-License-Identifier: Apache-2.0

import * as bip39 from "@scure/bip39";
import { wordlist as englishWordlist } from "@scure/bip39/wordlists/english.js";
import { AptosConfig } from "../../api/aptosConfig.js";
import { Deserializer, Serializable, Serializer } from "../../bcs/index.js";
import {
  AnyPublicKeyVariant,
  AnySignatureVariant,
  HexInput,
  PrivateKeyVariants,
  SigningSchemeInput,
} from "../../types/index.js";
import { Hex } from "../hex.js";
import { registerPublicKeyVariant, registerSignatureVariant } from "./anyKeyRegistry.js";
import { getCoreCrypto } from "./backend/registry.js";
import { getSlhDsaBackend } from "./backend/slhDsaRegistry.js";
import type { SlhDsaBackend, SlhDsaSignOptions } from "./backend/types.js";
import { CKDPriv, deriveKey, HARDENED_OFFSET, mnemonicToSeed, splitPath } from "./hdKey.js";
import { PrivateKey } from "./privateKey.js";
import { PublicKey } from "./publicKey.js";
import { Signature } from "./signature.js";
import { registerSingleKeyScheme } from "./singleKeySchemeRegistry.js";
import { convertSigningMessage } from "./utils.js";

const SLH_DSA_HARDENED_PATH_REGEX = /^m\/44'\/637'\/[0-9]+'\/[0-9]+'\/[0-9]+'$/;

function isValidSlhDsaDerivationPath(path: string): boolean {
  if (!SLH_DSA_HARDENED_PATH_REGEX.test(path)) {
    return false;
  }
  return splitPath(path).every((segment) => {
    const index = Number(segment);
    return Number.isSafeInteger(index) && index >= 0 && index < HARDENED_OFFSET;
  });
}

function normalizeMnemonic(mnemonic: string): string {
  return mnemonic
    .trim()
    .split(/\s+/)
    .map((part) => part.toLowerCase())
    .join(" ");
}

/**
 * Represents a SLH-DSA-SHA2-128s public key.
 *
 * @extends PublicKey
 * @property LENGTH - The length of the SLH-DSA-SHA2-128s public key in bytes (32 bytes).
 * @group Implementation
 * @category Serialization
 */
export class SlhDsaSha2128sPublicKey extends PublicKey {
  /**
   * Length of SLH-DSA-SHA2-128s public key
   * @group Implementation
   * @category Serialization
   */
  static readonly LENGTH: number = 32;

  /**
   * Hex value of the public key
   * @private
   * @group Implementation
   * @category Serialization
   */
  private readonly key: Hex;

  private cachedKeyHandle?: unknown;

  private cachedKeyBackend?: SlhDsaBackend;

  private getKeyHandle(backend: SlhDsaBackend): unknown {
    if (!backend.createPublicKeyHandle) return undefined;
    if (this.cachedKeyBackend !== backend) {
      this.cachedKeyHandle = backend.createPublicKeyHandle(this.key.toUint8Array());
      this.cachedKeyBackend = backend;
    }
    return this.cachedKeyHandle;
  }

  /**
   * Identifier to distinguish from other public key types
   * @group Implementation
   * @category Serialization
   */
  public readonly keyType: string = "slh-dsa-sha2-128s";

  /**
   * Create a new PublicKey instance from a HexInput, which can be a string or Uint8Array.
   * This constructor validates the length of the provided public key data.
   *
   * @param hexInput - A HexInput (string or Uint8Array) representing the public key data.
   * @throws Error if the length of the public key data is not equal to SlhDsaSha2128sPublicKey.LENGTH.
   * @group Implementation
   * @category Serialization
   */
  constructor(hexInput: HexInput) {
    super();

    const hex = Hex.fromHexInput(hexInput);
    const { length } = hex.toUint8Array();
    if (length !== SlhDsaSha2128sPublicKey.LENGTH) {
      throw new Error(`PublicKey length should be ${SlhDsaSha2128sPublicKey.LENGTH}, received ${length}`);
    }
    this.key = hex;
  }

  // region PublicKey

  /**
   * Verifies a SLH-DSA-SHA2-128s signature against the public key.
   *
   * This function checks the validity of a signature for a given message.
   *
   * @param args - The arguments for verifying the signature.
   * @param args.message - The message that was signed.
   * @param args.signature - The signature to verify against the public key.
   * @group Implementation
   * @category Serialization
   */
  verifySignature(args: { message: HexInput; signature: Signature }): boolean {
    const { message, signature } = args;
    if (!(signature instanceof SlhDsaSha2128sSignature)) {
      return false;
    }
    const signatureBytes = signature.toUint8Array();
    if (signatureBytes.length !== SlhDsaSha2128sSignature.LENGTH) {
      return false;
    }
    const messageToVerify = convertSigningMessage(message);
    const messageBytes = Hex.fromHexInput(messageToVerify).toUint8Array();
    const publicKeyBytes = this.key.toUint8Array();
    const backend = getSlhDsaBackend();
    return backend.verify(signatureBytes, messageBytes, publicKeyBytes, this.getKeyHandle(backend));
  }

  /**
   * Verifies the provided signature against the given message.
   * Uses native asynchronous verification (`crypto.subtle`) when supported by the
   * active backend and runtime, falling back to synchronous verification otherwise.
   *
   * @param args - The arguments for signature verification.
   * @param args.aptosConfig - The configuration object for connecting to the Aptos network
   * @param args.message - The message that was signed.
   * @param args.signature - The signature to verify, which must be an instance of SlhDsaSha2128sSignature.
   * @returns A boolean indicating whether the signature is valid for the given message.
   * @group Implementation
   * @category Serialization
   */
  async verifySignatureAsync(args: {
    aptosConfig: AptosConfig;
    message: HexInput;
    signature: Signature;
  }): Promise<boolean> {
    const { message, signature } = args;
    if (!(signature instanceof SlhDsaSha2128sSignature)) {
      return false;
    }
    const signatureBytes = signature.toUint8Array();
    if (signatureBytes.length !== SlhDsaSha2128sSignature.LENGTH) {
      return false;
    }
    const backend = getSlhDsaBackend();
    if (backend.verifyAsync) {
      const messageToVerify = convertSigningMessage(message);
      const messageBytes = Hex.fromHexInput(messageToVerify).toUint8Array();
      return backend.verifyAsync(signatureBytes, messageBytes, this.key.toUint8Array());
    }
    return this.verifySignature(args);
  }

  /**
   * Get the data as a Uint8Array representation.
   *
   * @returns Uint8Array representation of the data.
   * @group Implementation
   * @category Serialization
   */
  toUint8Array(): Uint8Array {
    return this.key.toUint8Array();
  }

  // endregion

  // region Serializable

  /**
   * Serializes the data into a byte array using the provided serializer.
   * This function is essential for converting data into a format suitable for transmission or storage.
   *
   * @param serializer - The serializer instance used to convert the data.
   * @group Implementation
   * @category Serialization
   */
  serialize(serializer: Serializer): void {
    serializer.serializeBytes(this.key.toUint8Array());
  }

  /**
   * Deserializes a SlhDsaSha2128sPublicKey from the provided deserializer.
   * This function allows you to reconstruct a SlhDsaSha2128sPublicKey object from its serialized byte representation.
   *
   * @param deserializer - The deserializer instance used to read the serialized data.
   * @group Implementation
   * @category Serialization
   */
  static deserialize(deserializer: Deserializer): SlhDsaSha2128sPublicKey {
    const bytes = deserializer.deserializeBytes();
    return new SlhDsaSha2128sPublicKey(bytes);
  }

  // endregion

  /**
   * Determine if the provided public key is an instance of SlhDsaSha2128sPublicKey.
   *
   * @deprecated use `instanceof SlhDsaSha2128sPublicKey` instead
   * @param publicKey - The public key to check.
   * @group Implementation
   * @category Serialization
   */
  static isPublicKey(publicKey: PublicKey): publicKey is SlhDsaSha2128sPublicKey {
    return publicKey instanceof SlhDsaSha2128sPublicKey;
  }

  /**
   * Determines if the provided public key is a valid instance of a SLH-DSA-SHA2-128s public key.
   * This function checks for the presence of a "key" property and validates the length of the key data.
   *
   * @param publicKey - The public key to validate.
   * @returns A boolean indicating whether the public key is a valid SLH-DSA-SHA2-128s public key.
   * @group Implementation
   * @category Serialization
   */
  static isInstance(publicKey: PublicKey): publicKey is SlhDsaSha2128sPublicKey {
    return (
      "key" in publicKey &&
      (publicKey.key as any)?.data?.length === SlhDsaSha2128sPublicKey.LENGTH &&
      "keyType" in publicKey &&
      (publicKey as any).keyType === "slh-dsa-sha2-128s"
    );
  }
}

const REDACTED_PRIVATE_KEY = "SlhDsaSha2128sPrivateKey([REDACTED])";

/**
 * Represents a SLH-DSA-SHA2-128s private key, providing functionality to create, sign messages,
 * derive public keys, and serialize/deserialize the key.
 *
 * PERFORMANCE: SLH-DSA is CPU-intensive in pure JavaScript and every operation below runs
 * synchronously on the calling thread. Rough single-core timings with `@noble/post-quantum`:
 * - constructing, `generate()`, `fromDerivationPath()`, `deserialize()`: cheap; only the 48-byte seed is stored.
 * - first `publicKey()` or `sign()`: ~100 ms to derive PK.root (a full top-layer XMSS tree). The
 *   result is cached, so later calls skip it. Creating a `SingleKeyAccount` calls `publicKey()`.
 * - each `sign()`: ~0.8 s.
 * - `SlhDsaSha2128sPublicKey.verifySignature()`: ~1 ms.
 *
 * In a browser or a latency-sensitive server, run signing in a Web Worker / `worker_threads`
 * worker (pass the AIP-80 string or the 48 bytes from `toUint8Array()`, and send back
 * `signature.toUint8Array()`) instead of on the main thread.
 *
 * Signing is deterministic (FIPS 205 `opt_rand = PK.seed`), matching the Aptos node and the
 * other Aptos SDKs: the same key and message always produce the same signature.
 * @group Implementation
 * @category Serialization
 */
export class SlhDsaSha2128sPrivateKey extends Serializable implements PrivateKey {
  /**
   * Length of SLH-DSA-SHA2-128s private key (48 bytes: SK seed + PRF seed + PK seed)
   * @group Implementation
   * @category Serialization
   */
  static readonly LENGTH: number = 48;

  /**
   * The SLH-DSA-SHA2-128s key seed to use for BIP-32 compatibility
   * See more {@link https://github.com/satoshilabs/slips/blob/master/slip-0010.md}
   *
   * Note: This is not standardized but is described in AIP-137.
   *
   * @group Implementation
   * @category Serialization
   */
  static readonly SLIP_0010_SEED = "SLH-DSA-SHA2-128s seed";

  /**
   * The 48-byte three seeds (SK seed + PRF seed + PK seed) used for serialization
   * @private
   * @group Implementation
   * @category Serialization
   */
  private readonly threeSeeds: Hex;

  /**
   * The full 64-byte secret key from noble-post-quantum (seeds + PK.root), derived lazily
   * from the three seeds on first use because computing PK.root is expensive.
   * @private
   * @group Implementation
   * @category Serialization
   */
  private secretKey?: Uint8Array;

  private cachedKeyHandle?: unknown;

  private cachedKeyBackend?: SlhDsaBackend;

  private getKeyHandle(backend: SlhDsaBackend, secretKey: Uint8Array): unknown {
    if (!backend.createPrivateKeyHandle) return undefined;
    if (this.cachedKeyBackend !== backend) {
      this.cachedKeyHandle = backend.createPrivateKeyHandle(secretKey);
      this.cachedKeyBackend = backend;
    }
    return this.cachedKeyHandle;
  }

  /**
   * Whether the key has been cleared from memory
   * @private
   */
  private cleared: boolean = false;

  // region Constructors

  /**
   * Create a new PrivateKey instance from a Uint8Array or String.
   *
   * [Read about AIP-80](https://github.com/aptos-foundation/AIPs/blob/main/aips/aip-80.md)
   *
   * @param hexInput A HexInput (string or Uint8Array)
   * @param strict If true, private key must AIP-80 compliant.
   * @group Implementation
   * @category Serialization
   */
  constructor(hexInput: HexInput, strict?: boolean) {
    super();

    const privateKeyHex = PrivateKey.parseHexInput(hexInput, PrivateKeyVariants.SlhDsaSha2128s, strict);
    if (privateKeyHex.toUint8Array().length !== SlhDsaSha2128sPrivateKey.LENGTH) {
      throw new Error(`PrivateKey length should be ${SlhDsaSha2128sPrivateKey.LENGTH}`);
    }

    // PK.root (and so the full secret key) is derived lazily, see getSecretKey().
    this.threeSeeds = privateKeyHex;
  }

  /**
   * Generate a new random private key.
   * The private key contains the 48-byte three seeds (SK seed + PRF seed + PK seed).
   * The public key can be derived from these seeds using the publicKey() method.
   *
   * @returns SlhDsaSha2128sPrivateKey - A newly generated SLH-DSA-SHA2-128s private key.
   * @group Implementation
   * @category Serialization
   */
  static generate(): SlhDsaSha2128sPrivateKey {
    // Generate a random 48-byte three seeds (3 * 16 bytes: SK seed + PRF seed + PK seed)
    const threeSeeds = getCoreCrypto().randomBytes(SlhDsaSha2128sPrivateKey.LENGTH);
    const privateKey = new SlhDsaSha2128sPrivateKey(threeSeeds, false);
    return privateKey;
  }

  /**
   * Derives a private key from a BIP-39 English mnemonic seed phrase using a specified BIP44 path.
   * To derive multiple keys from the same phrase, change the path.
   *
   * IMPORTANT: SLH-DSA-SHA2-128s supports hardened derivation only, as it lacks a key homomorphism, making non-hardened derivation impossible.
   * Unlike legacy Ed25519/Secp256k1 derivation, this validates the normalized mnemonic against the BIP-39 English wordlist and checksum.
   *
   * @param path - The BIP44 path used for key derivation.
   * @param mnemonics - The BIP-39 English mnemonic seed phrase from which the key will be derived.
   * @throws Error if the provided path is not a valid hardened path or if the mnemonic is not a valid BIP-39 English phrase.
   * @group Implementation
   * @category Serialization
   */
  static fromDerivationPath(path: string, mnemonics: string): SlhDsaSha2128sPrivateKey {
    if (!isValidSlhDsaDerivationPath(path)) {
      throw new Error(`Invalid derivation path ${path}`);
    }
    const normalizedMnemonic = normalizeMnemonic(mnemonics);
    if (!bip39.validateMnemonic(normalizedMnemonic, englishWordlist)) {
      throw new Error("Invalid BIP-39 mnemonic phrase");
    }
    return SlhDsaSha2128sPrivateKey.fromDerivationPathInner(path, mnemonicToSeed(normalizedMnemonic));
  }

  /**
   * Derives a child private key from a given BIP44 path and seed.
   *
   * We derive our 48-byte SLH-DSA key (three 16-byte seeds) from:
   *  - the 32-byte, BIP-32-derived, secret key
   *  - the first 16 bytes of the BIP-32-derived chain code
   *
   * @param path - The BIP44 path used for key derivation.
   * @param seed - The seed phrase created by the mnemonics, represented as a Uint8Array.
   * @param offset - The offset used for key derivation, defaults to HARDENED_OFFSET.
   * @returns An instance of SlhDsaSha2128sPrivateKey derived from the specified path and seed.
   * @group Implementation
   * @category Serialization
   */
  private static fromDerivationPathInner(
    path: string,
    seed: Uint8Array,
    offset = HARDENED_OFFSET,
  ): SlhDsaSha2128sPrivateKey {
    const { key, chainCode } = deriveKey(SlhDsaSha2128sPrivateKey.SLIP_0010_SEED, seed);

    const segments = splitPath(path).map((el) => parseInt(el, 10));

    // Derive the child key based on the path
    const { key: privateKey, chainCode: finalChainCode } = segments.reduce(
      (parentKeys, segment) => CKDPriv(parentKeys, segment + offset),
      {
        key,
        chainCode,
      },
    );

    const threeSeeds = new Uint8Array(SlhDsaSha2128sPrivateKey.LENGTH);
    threeSeeds.set(privateKey, 0); // First 32 bytes from the derived secret key

    // See [AIP-137](https://github.com/aptos-foundation/AIPs/blob/main/aips/aip-137-post-quantum-aptos-accounts-via-slh-dsa-sha2-128s.md#support-for-slip-0010-hd-wallets) for why it is okay to rely partially on the chain code here.
    threeSeeds.set(finalChainCode.slice(0, 16), 32); // Last 16 bytes from the derived chain code

    return new SlhDsaSha2128sPrivateKey(threeSeeds, false);
  }

  // endregion

  // region PrivateKey

  /**
   * Checks if the key has been cleared and throws an error if so.
   * @private
   */
  private ensureNotCleared(): void {
    if (this.cleared) {
      throw new Error("Private key has been cleared from memory and can no longer be used");
    }
  }

  /**
   * Returns the full noble secret key, deriving PK.root from the seeds and caching it on
   * first use.
   * @private
   */
  private getSecretKey(): Uint8Array {
    this.ensureNotCleared();
    if (this.secretKey === undefined) {
      this.secretKey = getSlhDsaBackend().expandSeedToSecretKey(this.threeSeeds.toUint8Array());
    }
    return this.secretKey;
  }

  /**
   * Overwrites the 48-byte seed and the expanded 64-byte noble secret key with
   * random bytes and then zeros. After calling this method the key can no
   * longer sign, derive a public key, or be serialized.
   *
   * SECURITY: This is a best-effort window-narrowing tool, NOT a true
   * zeroization guarantee. It has the same limits as
   * `Ed25519PrivateKey.clear()`: strings already produced by
   * `toString()` / `toHexString()` / `toAIP80String()`, intermediates inside
   * `@noble/post-quantum`, JIT register/stack residue and GC-relocated copies
   * cannot be reached from JavaScript and survive `clear()`.
   *
   * @group Implementation
   * @category Serialization
   */
  clear(): void {
    if (!this.cleared) {
      const buffers = [this.threeSeeds.toUint8Array()];
      if (this.secretKey !== undefined) buffers.push(this.secretKey);
      for (const keyBytes of buffers) {
        // Pass 1: Random data
        crypto.getRandomValues(keyBytes);
        // Pass 2: Ones pattern (0xFF)
        keyBytes.fill(0xff);
        // Pass 3: Random data again
        crypto.getRandomValues(keyBytes);
        // Pass 4: Zeros pattern (final state)
        keyBytes.fill(0);
      }
      this.cachedKeyHandle = undefined;
      this.cachedKeyBackend = undefined;
      this.cleared = true;
    }
  }

  /**
   * Returns whether the private key has been cleared from memory.
   *
   * @returns true if the key has been cleared, false otherwise
   * @group Implementation
   * @category Serialization
   */
  isCleared(): boolean {
    return this.cleared;
  }

  /**
   * Sign the given message with the private key.
   * This function generates a cryptographic signature for the provided message.
   *
   * Produces a FIPS 205 pure SLH-DSA-SHA2-128s signature with an empty context.
   * When native `node:crypto` SLH-DSA is available (Node.js 24.8+ / OpenSSL 3.5+
   * or Bun), default signing uses native hedged FIPS 205 signing (~50x faster).
   * Pass `{ deterministic: true }` to force deterministic FIPS 205 signing
   * (`opt_rand = PK.seed`), matching the Aptos node and cross-SDK test vectors.
   *
   * @param message - A message in HexInput format to be signed.
   * @param options - Optional signing options (e.g. `{ deterministic: true }`).
   * @returns Signature - The generated signature for the provided message.
   * @throws Error if the private key has been cleared from memory.
   * @group Implementation
   * @category Serialization
   */
  sign(message: HexInput, options?: SlhDsaSignOptions): SlhDsaSha2128sSignature {
    const secretKey = this.getSecretKey();
    const messageToSign = convertSigningMessage(message);
    const messageBytes = Hex.fromHexInput(messageToSign).toUint8Array();
    const backend = getSlhDsaBackend();
    const keyHandle = options?.deterministic ? undefined : this.getKeyHandle(backend, secretKey);
    const signatureBytes = backend.sign(messageBytes, secretKey, options, keyHandle);
    return new SlhDsaSha2128sSignature(signatureBytes);
  }

  /**
   * Derive the SlhDsaSha2128sPublicKey from this private key.
   *
   * PERFORMANCE: the first call (or first `sign()`) derives PK.root; the
   * result is cached for later calls.
   *
   * @returns SlhDsaSha2128sPublicKey The derived public key.
   * @throws Error if the private key has been cleared from memory.
   * @group Implementation
   * @category Serialization
   */
  publicKey(): SlhDsaSha2128sPublicKey {
    // getPublicKey returns a copy of PK.seed || PK.root from the (lazily derived) secret key
    const publicKeyBytes = getSlhDsaBackend().getPublicKey(this.getSecretKey());
    return new SlhDsaSha2128sPublicKey(publicKeyBytes);
  }

  /**
   * Get the private key in bytes (Uint8Array).
   * Returns the 48-byte three seeds (SK seed + PRF seed + PK seed) for serialization.
   *
   * @returns A fresh copy of the 48-byte three seeds; mutating or transferring it does not affect the key.
   * @throws Error if the private key has been cleared from memory.
   * @group Implementation
   * @category Serialization
   */
  toUint8Array(): Uint8Array {
    this.ensureNotCleared();
    // Return a copy: handing out the internal buffer would let callers zero or transfer (detach) it, silently
    // corrupting the key while `sign()` keeps using the cached expanded secret key.
    return new Uint8Array(this.threeSeeds.toUint8Array());
  }

  /**
   * Get the private key as a string representation.
   *
   * SECURITY: This returns the AIP-80 encoded private key, i.e. the secret
   * itself, as an immutable JS string that `clear()` cannot zero. Avoid
   * calling it on long-lived keys and never log it. `JSON.stringify` and Node's
   * `util.inspect` (`console.log`) are redacted, but template literals and
   * string concatenation call `toString()` and are not.
   *
   * @returns string representation of the private key
   * @throws Error if the private key has been cleared from memory.
   * @group Implementation
   * @category Serialization
   */
  toString(): string {
    return this.toAIP80String();
  }

  /**
   * Get the private key as a hex string with the 0x prefix.
   *
   * SECURITY: Same caveat as `toString()`.
   *
   * @returns string representation of the private key.
   * @throws Error if the private key has been cleared from memory.
   */
  toHexString(): string {
    this.ensureNotCleared();
    return this.threeSeeds.toString();
  }

  /**
   * Get the private key as a AIP-80 compliant hex string.
   *
   * [Read about AIP-80](https://github.com/aptos-foundation/AIPs/blob/main/aips/aip-80.md)
   *
   * @returns AIP-80 compliant string representation of the private key.
   * @throws Error if the private key has been cleared from memory.
   */
  toAIP80String(): string {
    this.ensureNotCleared();
    return PrivateKey.formatPrivateKey(this.threeSeeds.toString(), PrivateKeyVariants.SlhDsaSha2128s);
  }

  /**
   * Redacted JSON representation, so `JSON.stringify` of this key (or of an
   * account holding it) does not dump the secret seed bytes. Use
   * `toAIP80String()` or `bcsToBytes()` to export the key deliberately.
   *
   * @group Implementation
   * @category Serialization
   */
  toJSON(): string {
    return REDACTED_PRIVATE_KEY;
  }

  /**
   * Redacted Node.js `util.inspect` / `console.log` representation.
   *
   * @group Implementation
   * @category Serialization
   */
  [Symbol.for("nodejs.util.inspect.custom")](): string {
    return REDACTED_PRIVATE_KEY;
  }

  // endregion

  // region Serializable

  serialize(serializer: Serializer): void {
    // Serialize only the 48-byte three seeds (not the full secret key)
    serializer.serializeBytes(this.toUint8Array());
  }

  static deserialize(deserializer: Deserializer): SlhDsaSha2128sPrivateKey {
    // Deserialize the 48-byte three seeds
    const bytes = deserializer.deserializeBytes();
    // PK.root is derived lazily on first publicKey()/sign()
    return new SlhDsaSha2128sPrivateKey(bytes, false);
  }

  // endregion

  /**
   * Determines if the provided private key is an instance of SlhDsaSha2128sPrivateKey.
   *
   * @param privateKey - The private key to be checked.
   *
   * @deprecated use `instanceof SlhDsaSha2128sPrivateKey` instead
   * @group Implementation
   * @category Serialization
   */
  static isPrivateKey(privateKey: PrivateKey): privateKey is SlhDsaSha2128sPrivateKey {
    return privateKey instanceof SlhDsaSha2128sPrivateKey;
  }
}

/**
 * Represents a signature of a message signed using a SLH-DSA-SHA2-128s private key.
 *
 * @group Implementation
 * @category Serialization
 */
export class SlhDsaSha2128sSignature extends Signature {
  /**
   * SLH-DSA-SHA2-128s signatures are 7,856 bytes.
   * @group Implementation
   * @category Serialization
   */
  static readonly LENGTH = 7856;

  /**
   * The signature bytes
   * @private
   * @group Implementation
   * @category Serialization
   */
  private readonly data: Hex;

  // region Constructors

  /**
   * Create a new Signature instance from a Uint8Array or String.
   *
   * @param hexInput A HexInput (string or Uint8Array)
   * @group Implementation
   * @category Serialization
   */
  constructor(hexInput: HexInput) {
    super();
    const data = Hex.fromHexInput(hexInput);
    if (data.toUint8Array().length !== SlhDsaSha2128sSignature.LENGTH) {
      throw new Error(
        `Signature length should be ${SlhDsaSha2128sSignature.LENGTH}, received ${data.toUint8Array().length}`,
      );
    }
    this.data = data;
  }

  // endregion

  // region Signature

  toUint8Array(): Uint8Array {
    return this.data.toUint8Array();
  }

  // endregion

  // region Serializable

  serialize(serializer: Serializer): void {
    serializer.serializeBytes(this.data.toUint8Array());
  }

  static deserialize(deserializer: Deserializer): SlhDsaSha2128sSignature {
    const hex = deserializer.deserializeBytes();
    return new SlhDsaSha2128sSignature(hex);
  }

  /**
   * Returns a zero-filled 7,856-byte placeholder signature for transaction simulation
   * so gas estimation accounts for the full SLH-DSA-SHA2-128s signature size.
   *
   * @group Implementation
   * @category Serialization
   */
  static getSimulationSignature(): SlhDsaSha2128sSignature {
    return new SlhDsaSha2128sSignature(new Uint8Array(SlhDsaSha2128sSignature.LENGTH));
  }

  // endregion
}

registerPublicKeyVariant(
  AnyPublicKeyVariant.SlhDsaSha2_128s,
  (deserializer) => SlhDsaSha2128sPublicKey.deserialize(deserializer),
  (key: PublicKey) => (key instanceof SlhDsaSha2128sPublicKey ? AnyPublicKeyVariant.SlhDsaSha2_128s : undefined),
);

registerSignatureVariant(
  AnySignatureVariant.SlhDsaSha2_128s,
  (deserializer) => SlhDsaSha2128sSignature.deserialize(deserializer),
  (signature: Signature) =>
    signature instanceof SlhDsaSha2128sSignature ? AnySignatureVariant.SlhDsaSha2_128s : undefined,
);

registerSingleKeyScheme(SigningSchemeInput.SlhDsaSha2128s, {
  generate: () => SlhDsaSha2128sPrivateKey.generate(),
  fromDerivationPath: (path, mnemonic) => SlhDsaSha2128sPrivateKey.fromDerivationPath(path, mnemonic),
  deserializePrivateKey: (deserializer) => SlhDsaSha2128sPrivateKey.deserialize(deserializer),
  isPrivateKey: (value): value is SlhDsaSha2128sPrivateKey => value instanceof SlhDsaSha2128sPrivateKey,
});
