import { concatBytes } from "@noble/hashes/utils.js";
import { ed25519GenRandom } from "../utils.js";
import { TwistedElGamal, TwistedElGamalCiphertext } from "./twistedElGamal.js";
import { TwistedEd25519PrivateKey, TwistedEd25519PublicKey } from "./twistedEd25519.js";
import { CHUNK_BITS, ChunkedAmount } from "./chunkedAmount.js";

export class EncryptedAmount {
  readonly publicKey: TwistedEd25519PublicKey;

  chunkedAmount: ChunkedAmount;

  /**
   * The randomness used to encrypt the amount. May not be set when constructed from on-chain ciphertext.
   */
  private readonly randomness?: bigint[];

  /**
   * The ciphertext of the encrypted amount.
   */
  private readonly cipherText: TwistedElGamalCiphertext[];

  constructor(args: {
    chunkedAmount: ChunkedAmount;
    publicKey: TwistedEd25519PublicKey;
    randomness?: bigint[];
    cipherText?: TwistedElGamalCiphertext[];
  }) {
    const { chunkedAmount, cipherText, publicKey, randomness } = args;
    this.chunkedAmount = chunkedAmount;
    this.publicKey = publicKey;
    this.randomness = randomness;

    if (cipherText) {
      this.cipherText = cipherText;
    } else {
      const encryptionRandomness =
        randomness ?? new Array(this.getAmountChunks().length).fill(0).map(() => ed25519GenRandom());
      this.randomness = encryptionRandomness;
      this.cipherText = this.getAmountChunks().map((chunk, i) =>
        TwistedElGamal.encryptWithPK(chunk, publicKey, encryptionRandomness[i]),
      );
    }
  }

  getAmount(): bigint {
    return this.chunkedAmount.amount;
  }

  getCipherText(): TwistedElGamalCiphertext[] {
    return this.cipherText;
  }

  getCipherTextBytes(): Uint8Array {
    return concatBytes(...this.cipherText.flatMap((el) => el.serialize()));
  }

  getCipherTextDPointBytes(): Uint8Array {
    return concatBytes(...this.cipherText.flatMap((el) => el.D.toBytes()));
  }

  getRandomness(): bigint[] | undefined {
    return this.randomness;
  }

  getAmountChunks(): bigint[] {
    return this.chunkedAmount.amountChunks;
  }

  getChunkCount(): number {
    return this.chunkedAmount.chunksCount;
  }

  getChunkBits(): number {
    return this.chunkedAmount.chunkBits;
  }

  static fromAmountAndPublicKey(args: {
    amount: bigint;
    publicKey: TwistedEd25519PublicKey;
    randomness?: bigint[];
    opts?: {
      chunksCount?: number;
      chunkBits?: number;
    };
  }): EncryptedAmount {
    const { amount, publicKey, randomness, opts } = args;
    const chunkedAmount = ChunkedAmount.fromAmount(amount, opts);
    return new EncryptedAmount({ chunkedAmount, publicKey, randomness, ...opts });
  }

  static decryptBalanceFn: (
    encrypted: TwistedElGamalCiphertext[],
    privateKey: TwistedEd25519PrivateKey,
  ) => Promise<bigint[]>;

  static setDecryptBalanceFn(fn: typeof EncryptedAmount.decryptBalanceFn) {
    EncryptedAmount.decryptBalanceFn = fn;
  }

  static async fromCipherTextAndPrivateKey(
    cipherText: TwistedElGamalCiphertext[],
    privateKey: TwistedEd25519PrivateKey,
    opts?: {
      chunksCount?: number;
      chunkBits?: number;
    },
  ) {
    const chunksCount = opts?.chunksCount || cipherText.length;
    const chunkBits = opts?.chunkBits || CHUNK_BITS;

    const decryptedAmountChunks: bigint[] = EncryptedAmount.decryptBalanceFn
      ? await EncryptedAmount.decryptBalanceFn(cipherText, privateKey)
      : await Promise.all(cipherText.map((el) => TwistedElGamal.decryptWithPK(el, privateKey)));

    const chunkedAmount = new ChunkedAmount({
      amountChunks: decryptedAmountChunks,
      chunksCount,
      chunkBits,
    });

    return new EncryptedAmount({
      chunkedAmount,
      cipherText,
      publicKey: privateKey.publicKey(),
    });
  }
}
