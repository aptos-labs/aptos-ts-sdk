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
import { CKDPriv, deriveKey, HARDENED_OFFSET, mnemonicToSeed, splitPath } from "./hdKey.js";
import { mlDsa44Backend } from "./mlDsa44Backend.js";
import { nativeRandomBytes } from "./nativeHash.js";
import { PrivateKey } from "./privateKey.js";
import { PublicKey } from "./publicKey.js";
import { Signature } from "./signature.js";
import { registerSingleKeyScheme } from "./singleKeySchemeRegistry.js";
import { convertSigningMessage } from "./utils.js";

const ML_DSA_44_HARDENED_PATH_REGEX = /^m\/44'\/637'\/(?:0|[1-9][0-9]*)'\/(?:0|[1-9][0-9]*)'\/(?:0|[1-9][0-9]*)'$/;

function isValidMlDsa44DerivationPath(path: string): boolean {
  if (!ML_DSA_44_HARDENED_PATH_REGEX.test(path)) {
    return false;
  }
  return splitPath(path).every((segment) => {
    const index = Number(segment);
    return Number.isSafeInteger(index) && index >= 0 && index < HARDENED_OFFSET;
  });
}

function parseMlDsa44HexInput(hexInput: HexInput, aip80Prefix: string, kind: string, strict?: boolean): Hex {
  if (typeof hexInput === "string") {
    if (strict) {
      if (!hexInput.startsWith(`${aip80Prefix}0x`)) {
        throw new Error(`Invalid AIP-80 ML-DSA-44 ${kind}. Must start with '${aip80Prefix}0x'.`);
      }
      return Hex.fromHexString(hexInput.slice(aip80Prefix.length));
    }
    if (hexInput.startsWith(aip80Prefix)) {
      const remainder = hexInput.slice(aip80Prefix.length);
      if (!remainder.startsWith("0x")) {
        throw new Error(`Invalid AIP-80 ML-DSA-44 ${kind}. Must start with '${aip80Prefix}0x'.`);
      }
      return Hex.fromHexString(remainder);
    }
    return Hex.fromHexString(hexInput);
  }
  if (strict) {
    throw new Error(`Invalid AIP-80 ML-DSA-44 ${kind}. Strict mode requires an AIP-80 string.`);
  }
  return Hex.fromHexInput(hexInput);
}

function normalizeMnemonic(mnemonic: string): string {
  return mnemonic
    .trim()
    .split(/\s+/)
    .map((part) => part.toLowerCase())
    .join(" ");
}

/**
 * Represents a FIPS 204 ML-DSA-44 public key.
 *
 * @extends PublicKey
 * @property LENGTH - The length of the ML-DSA-44 public key in bytes (1,312 bytes).
 * @group Implementation
 * @category Serialization
 */
export class MlDsa44PublicKey extends PublicKey {
  /**
   * Length of ML-DSA-44 public key (1,312 bytes)
   * @group Implementation
   * @category Serialization
   */
  static readonly LENGTH: number = 1312;

  /**
   * AIP-80 prefix for ML-DSA-44 public keys
   * @group Implementation
   * @category Serialization
   */
  static readonly AIP80_PREFIX: string = "ml-dsa-44-pub-";

  /**
   * Hex value of the public key
   * @private
   * @group Implementation
   * @category Serialization
   */
  private readonly key: Hex;

  /**
   * Identifier to distinguish from other public key types
   * @group Implementation
   * @category Serialization
   */
  public readonly keyType: string = "ml-dsa-44";

  /**
   * Create a new PublicKey instance from a HexInput, which can be a hex string, AIP-80 string (`ml-dsa-44-pub-0x...`),
   * or Uint8Array. This constructor validates the length of the provided public key data.
   *
   * @param hexInput - A HexInput (string or Uint8Array) representing the public key data.
   * @param strict - If true, the input must be an AIP-80 string starting with `ml-dsa-44-pub-0x`.
   * @throws Error if the length of the public key data is not equal to MlDsa44PublicKey.LENGTH.
   * @group Implementation
   * @category Serialization
   */
  constructor(hexInput: HexInput, strict?: boolean) {
    super();

    const hex = parseMlDsa44HexInput(hexInput, MlDsa44PublicKey.AIP80_PREFIX, "public key", strict);
    const { length } = hex.toUint8Array();
    if (length !== MlDsa44PublicKey.LENGTH) {
      throw new Error(`PublicKey length should be ${MlDsa44PublicKey.LENGTH}, received ${length}`);
    }
    this.key = hex;
  }

  // region PublicKey

  /**
   * Verifies a FIPS 204 ML-DSA-44 signature against the public key.
   *
   * @param args - The arguments for verifying the signature.
   * @param args.message - The message that was signed.
   * @param args.signature - The signature to verify against the public key.
   * @group Implementation
   * @category Serialization
   */
  verifySignature(args: { message: HexInput; signature: Signature }): boolean {
    const { message, signature } = args;
    if (!(signature instanceof MlDsa44Signature)) {
      return false;
    }
    const signatureBytes = signature.toUint8Array();
    if (signatureBytes.length !== MlDsa44Signature.LENGTH) {
      return false;
    }
    const messageToVerify = convertSigningMessage(message);
    const messageBytes = Hex.fromHexInput(messageToVerify).toUint8Array();
    const publicKeyBytes = this.key.toUint8Array();
    return mlDsa44Backend.verify(signatureBytes, messageBytes, publicKeyBytes);
  }

  /**
   * Note: ML-DSA-44 signatures can be verified synchronously.
   *
   * @param args - The arguments for signature verification.
   * @param args.aptosConfig - The configuration object for connecting to the Aptos network
   * @param args.message - The message that was signed.
   * @param args.signature - The signature to verify, which must be an instance of MlDsa44Signature.
   * @returns A boolean indicating whether the signature is valid for the given message.
   * @group Implementation
   * @category Serialization
   */
  async verifySignatureAsync(args: {
    aptosConfig: AptosConfig;
    message: HexInput;
    signature: Signature;
  }): Promise<boolean> {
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

  /**
   * Get the public key as an AIP-80 compliant hex string (`ml-dsa-44-pub-0x...`).
   *
   * [Read about AIP-80](https://github.com/aptos-foundation/AIPs/blob/main/aips/aip-80.md)
   *
   * @returns AIP-80 compliant string representation of the public key.
   * @group Implementation
   * @category Serialization
   */
  toAIP80String(): string {
    return `${MlDsa44PublicKey.AIP80_PREFIX}${this.key.toString()}`;
  }

  // endregion

  // region Serializable

  /**
   * Serializes the data into a byte array using the provided serializer.
   *
   * @param serializer - The serializer instance used to convert the data.
   * @group Implementation
   * @category Serialization
   */
  serialize(serializer: Serializer): void {
    serializer.serializeBytes(this.key.toUint8Array());
  }

  /**
   * Deserializes a MlDsa44PublicKey from the provided deserializer.
   *
   * @param deserializer - The deserializer instance used to read the serialized data.
   * @group Implementation
   * @category Serialization
   */
  static deserialize(deserializer: Deserializer): MlDsa44PublicKey {
    const bytes = deserializer.deserializeBytes();
    return new MlDsa44PublicKey(bytes);
  }

  // endregion

  /**
   * Determine if the provided public key is an instance of MlDsa44PublicKey.
   *
   * @deprecated use `instanceof MlDsa44PublicKey` instead
   * @param publicKey - The public key to check.
   * @group Implementation
   * @category Serialization
   */
  static isPublicKey(publicKey: PublicKey): publicKey is MlDsa44PublicKey {
    return publicKey instanceof MlDsa44PublicKey;
  }

  /**
   * Determines if the provided public key is a valid instance of an ML-DSA-44 public key.
   *
   * @param publicKey - The public key to validate.
   * @returns A boolean indicating whether the public key is a valid ML-DSA-44 public key.
   * @group Implementation
   * @category Serialization
   */
  static isInstance(publicKey: PublicKey): publicKey is MlDsa44PublicKey {
    return (
      publicKey != null &&
      typeof publicKey === "object" &&
      "key" in publicKey &&
      (publicKey.key as any)?.data?.length === MlDsa44PublicKey.LENGTH &&
      "keyType" in publicKey &&
      (publicKey as any).keyType === "ml-dsa-44"
    );
  }
}

const REDACTED_PRIVATE_KEY = "MlDsa44PrivateKey([REDACTED])";

/**
 * Represents a FIPS 204 ML-DSA-44 private key (32-byte key-generation seed `ξ`),
 * providing functionality to create, sign messages, derive public keys, and
 * serialize/deserialize the key.
 *
 * Signing uses hedged (randomized) FIPS 204 pure ML-DSA-44 with an empty context,
 * matching `aptos-core`: each `sign()` call draws fresh 32-byte randomness and
 * produces a distinct valid signature. Verification uses native `node:crypto`
 * where available (Node.js 24.8+ / OpenSSL 3.5+) and `@noble/post-quantum` elsewhere.
 *
 * @group Implementation
 * @category Serialization
 */
export class MlDsa44PrivateKey extends Serializable implements PrivateKey {
  /**
   * Length of ML-DSA-44 private key (32-byte FIPS 204 key-generation seed `ξ`).
   * The expanded 2,560-byte `skEncode` representation is derived lazily and never serialized.
   * @group Implementation
   * @category Serialization
   */
  static readonly LENGTH: number = 32;

  /**
   * The ML-DSA-44 key seed to use for BIP-32 / SLIP-0010 compatibility.
   * See {@link https://alinush.github.io/bip-32#ml-dsa-observation}
   * @group Implementation
   * @category Serialization
   */
  static readonly SLIP_0010_SEED = "ML-DSA-44 seed";

  /**
   * The 32-byte FIPS 204 seed `ξ` used for serialization
   * @private
   * @group Implementation
   * @category Serialization
   */
  private readonly seed: Hex;

  /**
   * The expanded 2,560-byte secret key from noble-post-quantum, derived lazily on first use.
   * @private
   * @group Implementation
   * @category Serialization
   */
  private secretKey?: Uint8Array;

  /**
   * Cached 1,312-byte public key derived alongside `secretKey` during key expansion.
   * @private
   * @group Implementation
   * @category Serialization
   */
  private cachedPublicKey?: Uint8Array;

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
   * @param strict If true, private key must be AIP-80 compliant.
   * @group Implementation
   * @category Serialization
   */
  constructor(hexInput: HexInput, strict?: boolean) {
    super();

    if (strict && typeof hexInput === "string") {
      const aip80Prefix = PrivateKey.AIP80_PREFIXES[PrivateKeyVariants.MlDsa44];
      if (!hexInput.startsWith(`${aip80Prefix}0x`)) {
        throw new Error(`Invalid AIP-80 ML-DSA-44 private key. Must start with '${aip80Prefix}0x'.`);
      }
    }
    const privateKeyHex = PrivateKey.parseHexInput(hexInput, PrivateKeyVariants.MlDsa44, strict);
    if (privateKeyHex.toUint8Array().length !== MlDsa44PrivateKey.LENGTH) {
      throw new Error(`PrivateKey length should be ${MlDsa44PrivateKey.LENGTH}`);
    }

    // Expanded 2,560-byte secret key and 1,312-byte public key are derived lazily, see getKeyPair().
    this.seed = privateKeyHex;
  }

  /**
   * Generate a new random private key (32-byte FIPS 204 seed `ξ`).
   *
   * @returns MlDsa44PrivateKey - A newly generated ML-DSA-44 private key.
   * @group Implementation
   * @category Serialization
   */
  static generate(): MlDsa44PrivateKey {
    const seed = nativeRandomBytes(MlDsa44PrivateKey.LENGTH);
    return new MlDsa44PrivateKey(seed, false);
  }

  /**
   * Derives a private key from a BIP-39 English mnemonic seed phrase using a specified BIP44 path.
   * To derive multiple keys from the same phrase, change the path.
   *
   * IMPORTANT: ML-DSA-44 supports hardened derivation only, as it lacks a key homomorphism,
   * making non-hardened derivation impossible. Unlike legacy Ed25519/Secp256k1 derivation,
   * this validates the normalized mnemonic against the BIP-39 English wordlist and checksum.
   *
   * @param path - The BIP44 hardened path used for key derivation (e.g. `m/44'/637'/0'/0'/0'`).
   * @param mnemonics - The BIP-39 English mnemonic seed phrase from which the key will be derived.
   * @throws Error if the provided path is not a valid hardened path or if the mnemonic is not a valid BIP-39 English phrase.
   * @group Implementation
   * @category Serialization
   */
  static fromDerivationPath(path: string, mnemonics: string): MlDsa44PrivateKey {
    if (!isValidMlDsa44DerivationPath(path)) {
      throw new Error(`Invalid derivation path ${path}`);
    }
    const normalizedMnemonic = normalizeMnemonic(mnemonics);
    if (!bip39.validateMnemonic(normalizedMnemonic, englishWordlist)) {
      throw new Error("Invalid BIP-39 mnemonic phrase");
    }
    return MlDsa44PrivateKey.fromDerivationPathInner(path, mnemonicToSeed(normalizedMnemonic));
  }

  /**
   * Derives a child private key from a given BIP44 path and seed.
   *
   * The 32-byte ML-DSA-44 seed `ξ` is the 32-byte BIP-32/SLIP-0010 derived key `k_d` directly
   * (no chain code bytes are used).
   *
   * @param path - The BIP44 path used for key derivation.
   * @param seed - The seed phrase created by the mnemonics, represented as a Uint8Array.
   * @param offset - The offset used for key derivation, defaults to HARDENED_OFFSET.
   * @returns An instance of MlDsa44PrivateKey derived from the specified path and seed.
   * @group Implementation
   * @category Serialization
   */
  private static fromDerivationPathInner(path: string, seed: Uint8Array, offset = HARDENED_OFFSET): MlDsa44PrivateKey {
    const { key, chainCode } = deriveKey(MlDsa44PrivateKey.SLIP_0010_SEED, seed);

    const segments = splitPath(path).map((el) => parseInt(el, 10));

    // Derive the child key based on the path
    const { key: privateKey } = segments.reduce((parentKeys, segment) => CKDPriv(parentKeys, segment + offset), {
      key,
      chainCode,
    });

    return new MlDsa44PrivateKey(privateKey, false);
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
   * Expands the 32-byte seed into the 2,560-byte secret key and 1,312-byte public key on first use
   * and caches both.
   * @private
   */
  private getKeyPair(): { secretKey: Uint8Array; publicKey: Uint8Array } {
    this.ensureNotCleared();
    if (this.secretKey === undefined || this.cachedPublicKey === undefined) {
      const { secretKey, publicKey } = mlDsa44Backend.keygen(this.seed.toUint8Array());
      this.secretKey = secretKey;
      this.cachedPublicKey = publicKey;
    }
    return { secretKey: this.secretKey, publicKey: this.cachedPublicKey };
  }

  /**
   * Overwrites the 32-byte seed and the expanded 2,560-byte secret key with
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
      const buffers = [this.seed.toUint8Array()];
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
      this.secretKey = undefined;
      this.cachedPublicKey = undefined;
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
   *
   * Produces a FIPS 204 pure ML-DSA-44 signature with an empty context using the
   * hedged (randomized) variant, matching `aptos-core`.
   *
   * @param message - A message in HexInput format to be signed.
   * @returns MlDsa44Signature - The generated signature for the provided message.
   * @throws Error if the private key has been cleared from memory.
   * @group Implementation
   * @category Serialization
   */
  sign(message: HexInput): MlDsa44Signature {
    const { secretKey } = this.getKeyPair();
    const messageToSign = convertSigningMessage(message);
    const messageBytes = Hex.fromHexInput(messageToSign).toUint8Array();
    const signatureBytes = mlDsa44Backend.sign(messageBytes, secretKey);
    return new MlDsa44Signature(signatureBytes);
  }

  /**
   * Derive the MlDsa44PublicKey from this private key.
   *
   * @returns MlDsa44PublicKey The derived public key.
   * @throws Error if the private key has been cleared from memory.
   * @group Implementation
   * @category Serialization
   */
  publicKey(): MlDsa44PublicKey {
    // Return a copy so mutating the returned public key cannot corrupt the cached bytes.
    return new MlDsa44PublicKey(new Uint8Array(this.getKeyPair().publicKey));
  }

  /**
   * Get the private key in bytes (Uint8Array).
   * Returns a fresh copy of the 32-byte FIPS 204 seed `ξ` for serialization.
   *
   * @returns A fresh copy of the 32-byte seed; mutating or transferring it does not affect the key.
   * @throws Error if the private key has been cleared from memory.
   * @group Implementation
   * @category Serialization
   */
  toUint8Array(): Uint8Array {
    this.ensureNotCleared();
    // Return a copy: handing out the internal buffer would let callers zero or transfer (detach) it, silently
    // corrupting the key while `sign()` keeps using the cached expanded secret key.
    return new Uint8Array(this.seed.toUint8Array());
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
    return this.seed.toString();
  }

  /**
   * Get the private key as an AIP-80 compliant hex string.
   *
   * [Read about AIP-80](https://github.com/aptos-foundation/AIPs/blob/main/aips/aip-80.md)
   *
   * @returns AIP-80 compliant string representation of the private key.
   * @throws Error if the private key has been cleared from memory.
   */
  toAIP80String(): string {
    this.ensureNotCleared();
    return PrivateKey.formatPrivateKey(this.seed.toString(), PrivateKeyVariants.MlDsa44);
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
    // Serialize only the 32-byte seed `ξ` (never the expanded 2,560-byte secret key)
    serializer.serializeBytes(this.toUint8Array());
  }

  static deserialize(deserializer: Deserializer): MlDsa44PrivateKey {
    const bytes = deserializer.deserializeBytes();
    return new MlDsa44PrivateKey(bytes, false);
  }

  // endregion

  /**
   * Determines if the provided private key is an instance of MlDsa44PrivateKey.
   *
   * @param privateKey - The private key to be checked.
   *
   * @deprecated use `instanceof MlDsa44PrivateKey` instead
   * @group Implementation
   * @category Serialization
   */
  static isPrivateKey(privateKey: PrivateKey): privateKey is MlDsa44PrivateKey {
    return privateKey instanceof MlDsa44PrivateKey;
  }
}

/**
 * Represents a signature of a message signed using an ML-DSA-44 private key.
 *
 * @group Implementation
 * @category Serialization
 */
export class MlDsa44Signature extends Signature {
  /**
   * FIPS 204 ML-DSA-44 signatures are 2,420 bytes.
   * @group Implementation
   * @category Serialization
   */
  static readonly LENGTH = 2420;

  /**
   * AIP-80 prefix for ML-DSA-44 signatures
   * @group Implementation
   * @category Serialization
   */
  static readonly AIP80_PREFIX: string = "ml-dsa-44-sig-";

  /**
   * The signature bytes
   * @private
   * @group Implementation
   * @category Serialization
   */
  private readonly data: Hex;

  // region Constructors

  /**
   * Create a new Signature instance from a Uint8Array, hex string, or AIP-80 string (`ml-dsa-44-sig-0x...`).
   *
   * @param hexInput A HexInput (string or Uint8Array)
   * @param strict If true, the input must be an AIP-80 string starting with `ml-dsa-44-sig-0x`.
   * @group Implementation
   * @category Serialization
   */
  constructor(hexInput: HexInput, strict?: boolean) {
    super();
    const data = parseMlDsa44HexInput(hexInput, MlDsa44Signature.AIP80_PREFIX, "signature", strict);
    if (data.toUint8Array().length !== MlDsa44Signature.LENGTH) {
      throw new Error(`Signature length should be ${MlDsa44Signature.LENGTH}, received ${data.toUint8Array().length}`);
    }
    this.data = data;
  }

  // endregion

  // region Signature

  toUint8Array(): Uint8Array {
    return this.data.toUint8Array();
  }

  /**
   * Get the signature as an AIP-80 compliant hex string (`ml-dsa-44-sig-0x...`).
   *
   * [Read about AIP-80](https://github.com/aptos-foundation/AIPs/blob/main/aips/aip-80.md)
   *
   * @returns AIP-80 compliant string representation of the signature.
   * @group Implementation
   * @category Serialization
   */
  toAIP80String(): string {
    return `${MlDsa44Signature.AIP80_PREFIX}${this.data.toString()}`;
  }

  // endregion

  // region Serializable

  serialize(serializer: Serializer): void {
    serializer.serializeBytes(this.data.toUint8Array());
  }

  static deserialize(deserializer: Deserializer): MlDsa44Signature {
    const bytes = deserializer.deserializeBytes();
    return new MlDsa44Signature(bytes);
  }

  /**
   * Returns a zero-filled 2,420-byte placeholder signature for transaction simulation
   * so gas estimation accounts for the full ML-DSA-44 signature size.
   *
   * @group Implementation
   * @category Serialization
   */
  static getSimulationSignature(): MlDsa44Signature {
    return new MlDsa44Signature(new Uint8Array(MlDsa44Signature.LENGTH));
  }

  // endregion
}

registerPublicKeyVariant(
  AnyPublicKeyVariant.MlDsa44,
  (deserializer) => MlDsa44PublicKey.deserialize(deserializer),
  (key: PublicKey) => (key instanceof MlDsa44PublicKey ? AnyPublicKeyVariant.MlDsa44 : undefined),
);

registerSignatureVariant(
  AnySignatureVariant.MlDsa44,
  (deserializer) => MlDsa44Signature.deserialize(deserializer),
  (signature: Signature) => (signature instanceof MlDsa44Signature ? AnySignatureVariant.MlDsa44 : undefined),
);

registerSingleKeyScheme(SigningSchemeInput.MlDsa44, {
  generate: () => MlDsa44PrivateKey.generate(),
  fromDerivationPath: (path, mnemonic) => MlDsa44PrivateKey.fromDerivationPath(path, mnemonic),
  deserializePrivateKey: (deserializer) => MlDsa44PrivateKey.deserialize(deserializer),
  isPrivateKey: (value): value is MlDsa44PrivateKey => value instanceof MlDsa44PrivateKey,
});
