// Copyright © Aptos Foundation
// SPDX-License-Identifier: Apache-2.0

import { slh_dsa_sha2_128s } from "@noble/post-quantum/slh-dsa.js";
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
import { PrivateKey } from "./privateKey.js";
import { PublicKey } from "./publicKey.js";
import { Signature } from "./signature.js";
import { registerSingleKeyScheme } from "./singleKeySchemeRegistry.js";
import { convertSigningMessage } from "./utils.js";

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
    return slh_dsa_sha2_128s.verify(signatureBytes, messageBytes, publicKeyBytes);
  }

  /**
   * Note: SLH-DSA-SHA2-128s signatures can be verified synchronously.
   *
   * Verifies the provided signature against the given message.
   * This function helps ensure the integrity and authenticity of the message by confirming that the signature is valid.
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

/**
 * Represents a SLH-DSA-SHA2-128s private key, providing functionality to create, sign messages,
 * derive public keys, and serialize/deserialize the key.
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
   * The 48-byte three seeds (SK seed + PRF seed + PK seed) used for serialization
   * @private
   * @group Implementation
   * @category Serialization
   */
  private readonly threeSeeds: Hex;

  /**
   * The full secret key from noble-post-quantum, computed from the three seeds.
   * @private
   * @group Implementation
   * @category Serialization
   */
  private readonly secretKey: Uint8Array;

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

    this.threeSeeds = privateKeyHex;
    // Compute the secret key immediately from the three seeds
    const threeSeedsBytes = this.threeSeeds.toUint8Array();
    const keys = slh_dsa_sha2_128s.keygen(threeSeedsBytes);
    this.secretKey = keys.secretKey;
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
    const threeSeeds = new Uint8Array(48);
    crypto.getRandomValues(threeSeeds);
    const privateKey = new SlhDsaSha2128sPrivateKey(threeSeeds, false);
    return privateKey;
  }

  // endregion

  // region PrivateKey

  /**
   * Sign the given message with the private key.
   * This function generates a cryptographic signature for the provided message.
   *
   * @param message - A message in HexInput format to be signed.
   * @returns Signature - The generated signature for the provided message.
   * @group Implementation
   * @category Serialization
   */
  sign(message: HexInput): SlhDsaSha2128sSignature {
    const messageToSign = convertSigningMessage(message);
    const messageBytes = Hex.fromHexInput(messageToSign).toUint8Array();
    // Use the pre-computed secret key for fast signing
    const signatureBytes = slh_dsa_sha2_128s.sign(messageBytes, this.secretKey);
    return new SlhDsaSha2128sSignature(signatureBytes);
  }

  /**
   * Derive the SlhDsaSha2128sPublicKey from this private key.
   * The public key is extracted from the pre-computed secret key.
   *
   * @returns SlhDsaSha2128sPublicKey The derived public key.
   * @group Implementation
   * @category Serialization
   */
  publicKey(): SlhDsaSha2128sPublicKey {
    // Use getPublicKey to extract the public key from the secret key
    const publicKeyBytes = slh_dsa_sha2_128s.getPublicKey(this.secretKey);
    return new SlhDsaSha2128sPublicKey(publicKeyBytes);
  }

  /**
   * Get the private key in bytes (Uint8Array).
   * Returns the 48-byte three seeds (SK seed + PRF seed + PK seed) for serialization.
   *
   * @returns The 48-byte three seeds
   * @group Implementation
   * @category Serialization
   */
  toUint8Array(): Uint8Array {
    return this.threeSeeds.toUint8Array();
  }

  /**
   * Get the private key as a string representation.
   *
   * @returns string representation of the private key
   * @group Implementation
   * @category Serialization
   */
  toString(): string {
    return this.toAIP80String();
  }

  /**
   * Get the private key as a hex string with the 0x prefix.
   *
   * @returns string representation of the private key.
   */
  toHexString(): string {
    return this.threeSeeds.toString();
  }

  /**
   * Get the private key as a AIP-80 compliant hex string.
   *
   * [Read about AIP-80](https://github.com/aptos-foundation/AIPs/blob/main/aips/aip-80.md)
   *
   * @returns AIP-80 compliant string representation of the private key.
   */
  toAIP80String(): string {
    return PrivateKey.formatPrivateKey(this.threeSeeds.toString(), PrivateKeyVariants.SlhDsaSha2128s);
  }

  // endregion

  // region Serializable

  serialize(serializer: Serializer): void {
    // Serialize only the 48-byte three seeds (not the full secret key)
    serializer.serializeBytes(this.threeSeeds.toUint8Array());
  }

  static deserialize(deserializer: Deserializer): SlhDsaSha2128sPrivateKey {
    // Deserialize the 48-byte three seeds
    const bytes = deserializer.deserializeBytes();
    // The constructor will compute the secret key immediately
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
  deserializePrivateKey: (deserializer) => SlhDsaSha2128sPrivateKey.deserialize(deserializer),
  isPrivateKey: (value): value is SlhDsaSha2128sPrivateKey => value instanceof SlhDsaSha2128sPrivateKey,
});
