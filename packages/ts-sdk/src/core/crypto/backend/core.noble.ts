// Copyright © Aptos Foundation
// SPDX-License-Identifier: Apache-2.0

import { gcm } from "@noble/ciphers/aes.js";
import { ed25519 } from "@noble/curves/ed25519.js";
import { p256 } from "@noble/curves/nist.js";
import { secp256k1 } from "@noble/curves/secp256k1.js";
import { hkdf } from "@noble/hashes/hkdf.js";
import { hmac } from "@noble/hashes/hmac.js";
import { pbkdf2 } from "@noble/hashes/pbkdf2.js";
import { sha256, sha512 } from "@noble/hashes/sha2.js";
import { sha3_256 } from "@noble/hashes/sha3.js";
import { HDKey } from "@scure/bip32";
import { TEXT_ENCODER } from "../../../utils/const.js";
import { nativeBytesToHex, nativeHexToBytes } from "./hex.js";
import type { CoreCryptoBackend } from "./types.js";
import {
  aes128GcmEncryptWebCrypto,
  createEd25519EphemeralSignerWebCrypto,
  hkdfSha256WebCrypto,
  verifyEd25519WebCrypto,
} from "./webcrypto.js";

function getRandomBytes(length: number): Uint8Array {
  const bytes = new Uint8Array(length);
  globalThis.crypto.getRandomValues(bytes);
  return bytes;
}

/**
 * Creates a `CoreCryptoBackend` backed by `@noble/*` for synchronous operations,
 * `globalThis.crypto.getRandomValues` for CSPRNG, native ES2025 hex where
 * available, and `globalThis.crypto.subtle` for asynchronous operations.
 */
export function createNobleCoreCrypto(): CoreCryptoBackend {
  const backend: CoreCryptoBackend = {
    name: "noble",

    sha3_256(data: Uint8Array): Uint8Array {
      return sha3_256(data);
    },

    sha3_256Chunks(chunks: readonly Uint8Array[]): Uint8Array {
      const hash = sha3_256.create();
      for (const chunk of chunks) {
        hash.update(chunk);
      }
      return hash.digest();
    },

    sha256(data: Uint8Array): Uint8Array {
      return sha256(data);
    },

    sha512(data: Uint8Array): Uint8Array {
      return sha512(data);
    },

    hmacSha512(key: Uint8Array, data: Uint8Array): Uint8Array {
      return hmac.create(sha512, key).update(data).digest();
    },

    hkdfSha256(ikm: Uint8Array, salt: Uint8Array, info: Uint8Array, length: number): Uint8Array {
      return hkdf(sha256, ikm, salt, info, length);
    },

    pbkdf2Sha512(password: string, salt: string, iterations: number, keyLength: number): Uint8Array {
      return pbkdf2(sha512, TEXT_ENCODER.encode(password), TEXT_ENCODER.encode(salt), {
        c: iterations,
        dkLen: keyLength,
      });
    },

    aes128GcmEncrypt(key: Uint8Array, nonce: Uint8Array, plaintext: Uint8Array): Uint8Array {
      return gcm(key, nonce).encrypt(plaintext);
    },

    randomBytes: getRandomBytes,
    bytesToHex: nativeBytesToHex,
    hexToBytes: nativeHexToBytes,

    ed25519: {
      randomSecretKey(): Uint8Array {
        return ed25519.utils.randomSecretKey();
      },
      getPublicKey(privateKey: Uint8Array): Uint8Array {
        return ed25519.getPublicKey(privateKey);
      },
      sign(message: Uint8Array, privateKey: Uint8Array): Uint8Array {
        return ed25519.sign(message, privateKey);
      },
      verify(signature: Uint8Array, message: Uint8Array, publicKey: Uint8Array): boolean {
        return ed25519.verify(signature, message, publicKey);
      },
      async verifyAsync(signature: Uint8Array, message: Uint8Array, publicKey: Uint8Array): Promise<boolean> {
        const subtleResult = await verifyEd25519WebCrypto(signature, message, publicKey);
        if (subtleResult !== undefined) {
          return subtleResult;
        }
        return ed25519.verify(signature, message, publicKey);
      },
      async createEphemeralSignerAsync(): Promise<{
        publicKey: Uint8Array;
        sign(message: Uint8Array): Promise<Uint8Array>;
      }> {
        const subtleSigner = await createEd25519EphemeralSignerWebCrypto();
        if (subtleSigner !== undefined) {
          return subtleSigner;
        }
        const secretKey = ed25519.utils.randomSecretKey();
        const publicKey = ed25519.getPublicKey(secretKey);
        return {
          publicKey,
          async sign(message: Uint8Array): Promise<Uint8Array> {
            return ed25519.sign(message, secretKey);
          },
        };
      },
    },

    secp256k1: {
      randomSecretKey(): Uint8Array {
        return secp256k1.utils.randomSecretKey();
      },
      getPublicKey(privateKey: Uint8Array): Uint8Array {
        return secp256k1.getPublicKey(privateKey, false);
      },
      decompressPublicKey(compressed: Uint8Array): Uint8Array {
        return secp256k1.Point.fromBytes(compressed).toBytes(false);
      },
      signSha3(message: Uint8Array, privateKey: Uint8Array): Uint8Array {
        const digest = sha3_256(message);
        return secp256k1.sign(digest, privateKey, { lowS: true, prehash: false });
      },
      verifySha3(signature: Uint8Array, message: Uint8Array, publicKey: Uint8Array): boolean {
        const digest = sha3_256(message);
        return secp256k1.verify(signature, digest, publicKey, { lowS: true, prehash: false });
      },
      deriveBip32PrivateKey(path: string, seed: Uint8Array): Uint8Array {
        const { privateKey } = HDKey.fromMasterSeed(seed).derive(path);
        if (privateKey === null) {
          throw new Error("Invalid key");
        }
        return privateKey;
      },
    },

    secp256r1: {
      randomSecretKey(): Uint8Array {
        return p256.utils.randomSecretKey();
      },
      getPublicKey(privateKey: Uint8Array): Uint8Array {
        return p256.getPublicKey(privateKey, false);
      },
      decompressPublicKey(compressed: Uint8Array): Uint8Array {
        return p256.Point.fromBytes(compressed).toBytes(false);
      },
      signSha3(message: Uint8Array, privateKey: Uint8Array): Uint8Array {
        const digest = sha3_256(message);
        return p256.sign(digest, privateKey, { prehash: false });
      },
      verifySha3(signature: Uint8Array, message: Uint8Array, publicKey: Uint8Array): boolean {
        const digest = sha3_256(message);
        return p256.verify(signature, digest, publicKey, { prehash: false, lowS: true });
      },
    },

    async hkdfSha256Async(ikm: Uint8Array, salt: Uint8Array, info: Uint8Array, length: number): Promise<Uint8Array> {
      const subtleResult = await hkdfSha256WebCrypto(ikm, salt, info, length);
      if (subtleResult !== undefined) {
        return subtleResult;
      }
      return hkdf(sha256, ikm, salt, info, length);
    },

    async aes128GcmEncryptAsync(key: Uint8Array, nonce: Uint8Array, plaintext: Uint8Array): Promise<Uint8Array> {
      const subtleResult = await aes128GcmEncryptWebCrypto(key, nonce, plaintext);
      if (subtleResult !== undefined) {
        return subtleResult;
      }
      return gcm(key, nonce).encrypt(plaintext);
    },
  };

  return backend;
}
