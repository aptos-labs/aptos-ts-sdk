// Copyright © Aptos Foundation
// SPDX-License-Identifier: Apache-2.0

import { type H2COpts, hash_to_field } from "@noble/curves/abstract/hash-to-curve.js";
import type { Fp2 } from "@noble/curves/abstract/tower.js";
import type { WeierstrassPoint } from "@noble/curves/abstract/weierstrass.js";
import { bls12_381 } from "@noble/curves/bls12-381.js";
import { Deserializer } from "../../../bcs/deserializer.js";
import { Serializable, Serializer } from "../../../bcs/serializer.js";
import { getCoreCrypto } from "../backend/registry.js";
import { g2ToBytes } from "./curveSerialization.js";
import { leBytesToBigint } from "./fieldSerialization.js";

const HASH_G2_ELEMENT_DST = "APTOS_BATCH_ENCRYPTION_HASH_G2_ELEMENT";
const HKDF_SALT = new TextEncoder().encode("APTOS_BATCH_ENCRYPTION_OTP");

/** AES-128 key length and OTP length (both 16 bytes). */
const SYMMETRIC_KEY_LENGTH = 16;
/** AES-GCM nonce length. */
const GCM_NONCE_LENGTH = 12;

/** Domain separation tag for Id::from_verifying_key_and_ad. Must match Rust ID_HASH_DST. */
export const ID_HASH_DST = new TextEncoder().encode("APTOS_BATCH_ENCRYPTION_HASH_ID");

/**
 * Adapts the active `CoreCryptoBackend.sha256` to the `CHash` shape expected by
 * `@noble/curves/abstract/hash-to-curve`'s `expand_message_xmd`.
 */
function createCoreSha256CHash(): H2COpts["hash"] {
  const fn = (msg: Uint8Array): Uint8Array => getCoreCrypto().sha256(msg);
  const hashObj = Object.assign(fn, {
    outputLen: 32,
    blockLen: 64,
    create() {
      const chunks: Uint8Array[] = [];
      let totalLen = 0;
      const instance = {
        blockLen: 64,
        outputLen: 32,
        update(buf: Uint8Array) {
          chunks.push(buf);
          totalLen += buf.length;
          return instance;
        },
        digest(): Uint8Array {
          const merged = new Uint8Array(totalLen);
          let offset = 0;
          for (const chunk of chunks) {
            merged.set(chunk, offset);
            offset += chunk.length;
          }
          return getCoreCrypto().sha256(merged);
        },
        digestInto(out: Uint8Array): void {
          out.set(instance.digest());
        },
        destroy(): void {
          chunks.length = 0;
          totalLen = 0;
        },
        clone() {
          const copy = hashObj.create();
          for (const chunk of chunks) {
            copy.update(chunk);
          }
          return copy;
        },
      };
      return instance;
    },
  });
  return hashObj as unknown as H2COpts["hash"];
}

const CORE_SHA256_CHASH = createCoreSha256CHash();

export class OneTimePad extends Serializable {
  otp: Uint8Array;

  constructor(otp: Uint8Array) {
    super();
    if (otp.length !== SYMMETRIC_KEY_LENGTH) {
      throw new Error(`One-time-pad length must be ${SYMMETRIC_KEY_LENGTH} bytes`);
    }
    this.otp = otp;
  }

  static fromSourceBytes(otpSource: Uint8Array): OneTimePad {
    const derived = hmacKdf(otpSource);
    return new OneTimePad(derived.slice(0, SYMMETRIC_KEY_LENGTH));
  }

  static async fromSourceBytesAsync(otpSource: Uint8Array): Promise<OneTimePad> {
    const derived = await hmacKdfAsync(otpSource);
    return new OneTimePad(derived.slice(0, SYMMETRIC_KEY_LENGTH));
  }

  padKey(value: SymmetricKey): SymmetricKey {
    const paddedKey = new Uint8Array(SYMMETRIC_KEY_LENGTH);
    for (let i = 0; i < SYMMETRIC_KEY_LENGTH; i++) {
      paddedKey[i] = value.key[i] ^ this.otp[i];
    }
    return new SymmetricKey(paddedKey);
  }

  serialize(serializer: Serializer): void {
    serializer.serializeFixedBytes(this.otp);
  }

  static deserialize(deserializer: Deserializer): OneTimePad {
    return new OneTimePad(deserializer.deserializeFixedBytes(SYMMETRIC_KEY_LENGTH));
  }
}

export class SymmetricCiphertext extends Serializable {
  nonce: Uint8Array;
  ctBody: Uint8Array;

  constructor(nonce: Uint8Array, ctBody: Uint8Array) {
    super();
    if (nonce.length !== GCM_NONCE_LENGTH) {
      throw new Error(`Nonce must be ${GCM_NONCE_LENGTH} bytes`);
    }
    this.nonce = nonce;
    this.ctBody = ctBody;
  }

  serialize(serializer: Serializer): void {
    serializer.serializeFixedBytes(this.nonce);
    serializer.serializeBytes(this.ctBody);
  }

  static deserialize(deserializer: Deserializer): SymmetricCiphertext {
    const nonce = deserializer.deserializeFixedBytes(GCM_NONCE_LENGTH);
    const ctBody = deserializer.deserializeBytes();
    return new SymmetricCiphertext(nonce, ctBody);
  }
}

export class SymmetricKey extends Serializable {
  key: Uint8Array;

  constructor(key?: Uint8Array) {
    super();
    if (key) {
      if (key.length !== SYMMETRIC_KEY_LENGTH) {
        throw new Error(`Must provide a key of size ${SYMMETRIC_KEY_LENGTH}`);
      }
      this.key = key;
    } else {
      this.key = getCoreCrypto().randomBytes(SYMMETRIC_KEY_LENGTH);
    }
  }

  encrypt(msg: Serializable): SymmetricCiphertext {
    const crypto = getCoreCrypto();
    const nonce = crypto.randomBytes(GCM_NONCE_LENGTH);
    const serializer = new Serializer();
    msg.serialize(serializer);
    const bytes = serializer.toUint8Array();
    const ctBody = crypto.aes128GcmEncrypt(this.key, nonce, bytes);
    return new SymmetricCiphertext(nonce, ctBody);
  }

  async encryptAsync(msg: Serializable): Promise<SymmetricCiphertext> {
    const crypto = getCoreCrypto();
    const nonce = crypto.randomBytes(GCM_NONCE_LENGTH);
    const serializer = new Serializer();
    msg.serialize(serializer);
    const bytes = serializer.toUint8Array();
    const ctBody = crypto.aes128GcmEncryptAsync
      ? await crypto.aes128GcmEncryptAsync(this.key, nonce, bytes)
      : crypto.aes128GcmEncrypt(this.key, nonce, bytes);
    return new SymmetricCiphertext(nonce, ctBody);
  }

  serialize(serializer: Serializer): void {
    serializer.serializeFixedBytes(this.key);
  }

  static deserialize(deserializer: Deserializer): SymmetricKey {
    return new SymmetricKey(deserializer.deserializeFixedBytes(SYMMETRIC_KEY_LENGTH));
  }
}

export function hmacKdf(otpSource: Uint8Array): Uint8Array {
  return getCoreCrypto().hkdfSha256(otpSource, HKDF_SALT, new Uint8Array(), 32);
}

export async function hmacKdfAsync(otpSource: Uint8Array): Promise<Uint8Array> {
  const crypto = getCoreCrypto();
  if (crypto.hkdfSha256Async) {
    return crypto.hkdfSha256Async(otpSource, HKDF_SALT, new Uint8Array(), 32);
  }
  return crypto.hkdfSha256(otpSource, HKDF_SALT, new Uint8Array(), 32);
}

export function getRandomFr(): bigint {
  const randomBigint = leBytesToBigint(getCoreCrypto().randomBytes(128));
  return bls12_381.fields.Fr.create(randomBigint);
}

/**
 * Hash bytes to a field element in Fr. Used for Id and other hashes.
 * @param input - bytes to hash (e.g. vk || BCS(associated_data) for Id)
 * @param dst - optional domain separation tag; use ID_HASH_DST for Id::from_verifying_key_and_ad
 */
export function hashToFr(input: Uint8Array, dst: Uint8Array = new Uint8Array(0)): bigint {
  const options: H2COpts = {
    DST: dst,
    expand: "xmd",
    hash: CORE_SHA256_CHASH,
    p: bls12_381.fields.Fr.ORDER,
    m: 1,
    k: 128,
  };
  return hash_to_field(Uint8Array.from(input), 1, options)[0][0];
}

export function hashG2Element(g2Element: WeierstrassPoint<Fp2>) {
  const bytes = g2ToBytes(g2Element);
  return bls12_381.G1.hashToCurve(bytes, { DST: HASH_G2_ELEMENT_DST });
}
