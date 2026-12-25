import { secp256k1WalletTestObject, wallet } from "./helper.js";
import { Ed25519PrivateKey, Hex, Secp256k1PrivateKey } from "../../src/index.js";
import { isValidBIP44Path, isValidHardenedPath, mnemonicToSeed } from "../../src/core/crypto/hdKey.js";
import { MlDsa44PrivateKey } from "../../src/ml-dsa-44.js";
import { SlhDsaSha2128sPrivateKey } from "../../src/slh-dsa-sha2-128s.js";

describe("Hierarchical Deterministic Key (hdkey)", () => {
  describe("mnemonicToSeed", () => {
    it("accepts valid BIP-39 word counts (12, 15, 18, 21, 24) and normalizes whitespace and casing", () => {
      for (const count of [12, 15, 18, 21, 24]) {
        const phrase = Array.from({ length: count }, (_, i) => `word${i}`).join(" ");
        const seed = mnemonicToSeed(phrase);
        expect(seed).toBeInstanceOf(Uint8Array);
        expect(seed).toHaveLength(64);
      }

      const expected = mnemonicToSeed(wallet.mnemonic);
      const messy = `  ${wallet.mnemonic.toUpperCase().replace(/ /g, "\t  ")}  `;
      expect(mnemonicToSeed(messy)).toEqual(expected);
    });

    it("rejects incomplete or invalid word counts after normalization", () => {
      const invalidPhrases = [
        "",
        "   ",
        "word",
        // 11-word incomplete phrase (missing a word from a 12-word mnemonic)
        wallet.mnemonic.split(" ").slice(0, 11).join(" "),
        Array.from({ length: 13 }, () => "abandon").join(" "),
        Array.from({ length: 25 }, () => "abandon").join(" "),
        // 11 words where NFKD expands U+00A8 into " \u0308", verifying the check runs after NFKD
        `${Array.from({ length: 11 }, () => "abandon").join(" ")} \u00a8`,
      ];

      for (const phrase of invalidPhrases) {
        expect(() => mnemonicToSeed(phrase)).toThrow("Invalid mnemonic");
      }
    });
  });

  describe("hardened path", () => {
    it("Parsing a valid path should work", () => {
      expect(isValidHardenedPath(wallet.path)).toBe(true);
      expect(isValidHardenedPath("m/44'/637'/0'/0'/1'")).toBe(true);
      expect(isValidHardenedPath("m/44'/637'/0'/0'/2'")).toBe(true);
      expect(isValidHardenedPath("m/44'/637'/0'/2'/2'")).toBe(true);
      expect(isValidHardenedPath("m/44'/637'/22'/22'/22'")).toBe(true);
    });

    it("Parsing a invalid path should not work", () => {
      // All beginning fields have to be hardened
      expect(isValidHardenedPath("m/44/637/0/0/1")).toBe(false);
      expect(isValidHardenedPath("m/44'/637/0/0/1")).toBe(false);
      expect(isValidHardenedPath("m/44'/637'/0/0/1")).toBe(false);
      expect(isValidHardenedPath("m/44'/637'/0'/0/1")).toBe(false);
      // We don't accept `h`, only `'` is accepted
      expect(isValidHardenedPath("m/44'/637'/0h/0/0")).toBe(false);
      // No number
      expect(isValidHardenedPath("m/44'/637'/a/0/0")).toBe(false);
      // Invalid chain code
      expect(isValidHardenedPath("m/44'/638'/0/0/0")).toBe(false);
      // Not enough pieces
      expect(isValidHardenedPath("m/44'/637'/")).toBe(false);
      expect(isValidHardenedPath("m/44'/637'/0")).toBe(false);
      expect(isValidHardenedPath("m/44'/637'/0/0")).toBe(false);
      // Extra slash
      expect(isValidHardenedPath("m/44'/637'/0/0/0/")).toBe(false);
    });
  });

  describe("BIP44 Path", () => {
    it("Parsing a valid path should work", () => {
      expect(isValidBIP44Path(secp256k1WalletTestObject.path)).toBe(true);
      expect(isValidBIP44Path("m/44'/637'/0'/0/1")).toBe(true);
      expect(isValidBIP44Path("m/44'/637'/0'/2/2")).toBe(true);
      expect(isValidBIP44Path("m/44'/637'/22'/2/22")).toBe(true);
    });

    it("Parsing a invalid path should not work", () => {
      expect(isValidBIP44Path("m/44'/637'/0'/0'/1")).toBe(false);
      expect(isValidBIP44Path("m/44'/637'/0'/0'/1'")).toBe(false);
      // All beginning fields have to be hardened
      expect(isValidBIP44Path("m/44/637/0/0/1")).toBe(false);
      expect(isValidBIP44Path("m/44'/637/0/0/1")).toBe(false);
      expect(isValidBIP44Path("m/44'/637'/0/0/1")).toBe(false);
      // We don't accept `h`, only `'` is accepted
      expect(isValidBIP44Path("m/44'/637'/0h/0/0")).toBe(false);
      // No number
      expect(isValidBIP44Path("m/44'/637'/a/0/0")).toBe(false);
      // Invalid chain code
      expect(isValidBIP44Path("m/44'/638'/0/0/0")).toBe(false);
      // Not enough pieces
      expect(isValidBIP44Path("m/44'/637'/")).toBe(false);
      expect(isValidBIP44Path("m/44'/637'/0")).toBe(false);
      expect(isValidBIP44Path("m/44'/637'/0/0")).toBe(false);
      // Extra slash
      expect(isValidBIP44Path("m/44'/637'/0/0/0/")).toBe(false);
    });
  });

  // testing against https://github.com/satoshilabs/slips/blob/master/slip-0010.md#test-vector-1-for-ed25519
  describe("Ed25519", () => {
    const ed25519 = [
      {
        seed: Hex.fromHexInput("000102030405060708090a0b0c0d0e0f"),
        vectors: [
          {
            chain: "m",
            private: "2b4be7f19ee27bbf30c667b642d5f4aa69fd169872f8fc3059c08ebae2eb19e7",
            public: "00a4b2856bfec510abab89753fac1ac0e1112364e7d250545963f135f2a33188ed",
          },
          {
            chain: "m/0'",
            private: "68e0fe46dfb67e368c75379acec591dad19df3cde26e63b93a8e704f1dade7a3",
            public: "008c8a13df77a28f3445213a0f432fde644acaa215fc72dcdf300d5efaa85d350c",
          },
          {
            chain: "m/0'/1'",
            private: "b1d0bad404bf35da785a64ca1ac54b2617211d2777696fbffaf208f746ae84f2",
            public: "001932a5270f335bed617d5b935c80aedb1a35bd9fc1e31acafd5372c30f5c1187",
          },
          {
            chain: "m/0'/1'/2'",
            private: "92a5b23c0b8a99e37d07df3fb9966917f5d06e02ddbd909c7e184371463e9fc9",
            public: "00ae98736566d30ed0e9d2f4486a64bc95740d89c7db33f52121f8ea8f76ff0fc1",
          },
          {
            chain: "m/0'/1'/2'/2'",
            private: "30d1dc7e5fc04c31219ab25a27ae00b50f6fd66622f6e9c913253d6511d1e662",
            public: "008abae2d66361c879b900d204ad2cc4984fa2aa344dd7ddc46007329ac76c429c",
          },
          {
            chain: "m/0'/1'/2'/2'/1000000000'",
            private: "8f94d394a8e8fd6b1bc2f3f49f5c47e385281d5c17e65324b0f62483e37e8793",
            public: "003c24da049451555d51a7014a37337aa4e12d41e485abccfa46b47dfb2af54b7a",
          },
        ],
      },
    ];

    ed25519.forEach(({ seed, vectors }) => {
      vectors.forEach(({ chain, private: privateKey }) => {
        it(`should generate correct key pair for ${chain}`, () => {
          // biome-ignore lint/complexity/useLiteralKeys: bracket notation required for private method access in tests
          const key = Ed25519PrivateKey["fromDerivationPathInner"](chain, seed.toUint8Array());
          expect(key.toHexString()).toBe(`0x${privateKey}`);
        });
      });
    });
  });

  // testing against https://github.com/satoshilabs/slips/blob/master/slip-0010.md#test-vector-1-for-secp256k1
  describe("secp256k1", () => {
    const secp256k1 = [
      {
        seed: Hex.fromHexInput("000102030405060708090a0b0c0d0e0f"),
        vectors: [
          {
            chain: "m",
            private: "e8f32e723decf4051aefac8e2c93c9c5b214313817cdb01a1494b917c8436b35",
            public: "0339a36013301597daef41fbe593a02cc513d0b55527ec2df1050e2e8ff49c85c2",
          },
          {
            chain: "m/0'",
            private: "edb2e14f9ee77d26dd93b4ecede8d16ed408ce149b6cd80b0715a2d911a0afea",
            public: "035a784662a4a20a65bf6aab9ae98a6c068a81c52e4b032c0fb5400c706cfccc56",
          },
          {
            chain: "m/0'/1",
            private: "3c6cb8d0f6a264c91ea8b5030fadaa8e538b020f0a387421a12de9319dc93368",
            public: "03501e454bf00751f24b1b489aa925215d66af2234e3891c3b21a52bedb3cd711c",
          },
          {
            chain: "m/0'/1/2'",
            private: "cbce0d719ecf7431d88e6a89fa1483e02e35092af60c042b1df2ff59fa424dca",
            public: "0357bfe1e341d01c69fe5654309956cbea516822fba8a601743a012a7896ee8dc2",
          },
          {
            chain: "m/0'/1/2'/2",
            private: "0f479245fb19a38a1954c5c7c0ebab2f9bdfd96a17563ef28a6a4b1a2a764ef4",
            public: "02e8445082a72f29b75ca48748a914df60622a609cacfce8ed0e35804560741d29",
          },
          {
            chain: "m/0'/1/2'/2/1000000000",
            private: "471b76e389e528d6de6d816857e012c5455051cad6660850e58372a6c3e6e7c8",
            public: "022a471424da5e657499d1ff51cb43c47481a03b1e77f951fe64cec9f5a48f7011",
          },
        ],
      },
    ];

    secp256k1.forEach(({ seed, vectors }) => {
      vectors.forEach(({ chain, private: privateKey }) => {
        it(`should generate correct key pair for ${chain}`, () => {
          // biome-ignore lint/complexity/useLiteralKeys: bracket notation required for private method access in tests
          const key = Secp256k1PrivateKey["fromDerivationPathInner"](chain, seed.toUint8Array());
          expect(key.toHexString()).toBe(`0x${privateKey}`);
        });
      });
    });
  });

  // testing HD derivation for slh-dsa-sha2-128s
  describe("slh-dsa-sha2-128s", () => {
    const slhDsaSha2128s = [
      {
        seed: Hex.fromHexInput("000102030405060708090a0b0c0d0e0f"),
        vectors: [
          {
            chain: "m",
            private: "53c14b2681fcca8600d3ac7ce3459d6ceece7abc0a3b4c0376fc845c1b6503d66c5107d9484171c02f9eb0409849fceb",
          },
          {
            chain: "m/0'",
            private: "473049c70d5414379363b94f52de6b194c9f1651cb6a11b80cfee19f6ca67975201cdbec137ff57e2e9cd434fca0680d",
          },
          {
            chain: "m/0'/1'",
            private: "b609bf21df9baae65045e2bb8c200e97fbf86201f58e4187197a60bfc827158e6ba452ffe50f57849c022b24d01ac123",
          },
          {
            chain: "m/0'/1'/2'",
            private: "60b55f07c62916f7f27a96be371a9e87adedb9acabd84d25c41e8aa5c8c326e2e64024132f8833181bc2ab008541ef2b",
          },
          {
            chain: "m/0'/1'/2'/2'",
            private: "fb7242320fc3bc620587cfdfa54c2abed7d034f6c616ade3a9ad1780a099b268ed7a5bea0297711e997ff199b24bb82b",
          },
          {
            chain: "m/0'/1'/2'/2'/1000000000'",
            private: "c72d4e3fb352a785aa375be20e0767ae20edbce1e18de90e0ea6e9d1677d17e84a410bb833bf091655dfabde17cc2011",
          },
        ],
      },
    ];

    slhDsaSha2128s.forEach(({ seed, vectors }) => {
      vectors.forEach(({ chain, private: privateKey }) => {
        it(`should generate correct key pair for ${chain}`, () => {
          // biome-ignore lint/complexity/useLiteralKeys: bracket notation required for private method access in tests
          const key = SlhDsaSha2128sPrivateKey["fromDerivationPathInner"](chain, seed.toUint8Array());
          expect(key.toHexString()).toBe(`0x${privateKey}`);
        });
      });
    });

    it("fromDerivationPath accepts strictly hardened 5-segment Aptos paths", () => {
      const key = SlhDsaSha2128sPrivateKey.fromDerivationPath("m/44'/637'/0'/0'/0'", wallet.mnemonic);
      expect(key.toUint8Array().length).toBe(SlhDsaSha2128sPrivateKey.LENGTH);

      // Accepts the maximum valid hardened index (HARDENED_OFFSET - 1)
      const maxIndexKey = SlhDsaSha2128sPrivateKey.fromDerivationPath("m/44'/637'/2147483647'/0'/0'", wallet.mnemonic);
      expect(maxIndexKey.toUint8Array().length).toBe(SlhDsaSha2128sPrivateKey.LENGTH);
      expect(maxIndexKey.toHexString()).not.toBe(key.toHexString());

      // Normalizes mnemonic whitespace and casing consistently
      const normalized = SlhDsaSha2128sPrivateKey.fromDerivationPath(
        "m/44'/637'/0'/0'/0'",
        `  ${wallet.mnemonic.toUpperCase().replace(/ /g, "   ")}  `,
      );
      expect(normalized.toHexString()).toBe(key.toHexString());
    });

    it("fromDerivationPath rejects unhardened, short, or malformed paths", () => {
      const invalidPaths = [
        "m/44'/637'/0'/0'/0", // unhardened last segment
        "m/44'/637'/0'/0/0'",
        "m",
        "m/0'",
        "m/44'/637'/0'/0'",
        "m/44'/637'/0'/0'/0'/0'",
        "m/44'/638'/0'/0'/0'",
        "m/44'/637'/-1'/0'/0'",
        "m/44'/637'/+1'/0'/0'",
        "m/44'/637'/0h/0'/0'",
        "m/44'/637'/2147483648'/0'/0'",
        "m/44'/637'/9007199254740992'/0'/0'", // exceeds Number.MAX_SAFE_INTEGER
      ];
      for (const path of invalidPaths) {
        expect(() => SlhDsaSha2128sPrivateKey.fromDerivationPath(path, wallet.mnemonic)).toThrow(
          `Invalid derivation path ${path}`,
        );
      }
    });

    it("fromDerivationPath rejects mnemonics with invalid BIP-39 checksums, unknown words, or wrong length", () => {
      const invalidMnemonics = [
        // 12 valid English BIP-39 words, invalid checksum (last word changed from "above" to "abandon")
        "shoot island position soft burden budget tooth cruel issue economy destroy abandon",
        // Unknown word not in the BIP-39 English wordlist
        "shoot island position soft burden budget tooth cruel issue economy destroy notaword",
        // Wrong word count (11 words)
        "shoot island position soft burden budget tooth cruel issue economy destroy",
        // Empty / whitespace-only input
        "",
        "   ",
      ];
      for (const mnemonic of invalidMnemonics) {
        expect(() => SlhDsaSha2128sPrivateKey.fromDerivationPath("m/44'/637'/0'/0'/0'", mnemonic)).toThrow(
          "Invalid BIP-39 mnemonic phrase",
        );
      }
    });
  });

  // testing HD derivation for ml-dsa-44 (SLIP-0010 with HMAC key "ML-DSA-44 seed")
  describe("ml-dsa-44", () => {
    const mlDsa44 = [
      {
        seed: Hex.fromHexInput("000102030405060708090a0b0c0d0e0f"),
        vectors: [
          {
            chain: "m",
            private: "ac756033129f91856e7e6c5d02a250082b4bc06ca9c1fc0cbd2a4daf4b355c41",
          },
          {
            chain: "m/0'",
            private: "6d00b54eedfac86da354a5573b962bffe5bd03ff5fcf08b1d1fca2f86a515902",
          },
          {
            chain: "m/0'/1'",
            private: "d64f0f29c286773b984229e6b03e4485eea1b16ff4aaa9caedeab673028ca934",
          },
          {
            chain: "m/0'/1'/2'",
            private: "873dd58e4fd6dbe62cf9ac035d6f721d441c6b83c9402d9aa0d3e3327e631fa3",
          },
          {
            chain: "m/0'/1'/2'/2'",
            private: "592f13d4784e1065b2e8e14086e89f0e8ce296656be2f6d0b61ff6bb28bfdcd1",
          },
          {
            chain: "m/0'/1'/2'/2'/1000000000'",
            private: "17f5ffd1d7d7bbd29e75401709f1628b2af6f269682350ed76fc3106a646b9e0",
          },
        ],
      },
    ];

    mlDsa44.forEach(({ seed, vectors }) => {
      vectors.forEach(({ chain, private: privateKey }) => {
        it(`should generate correct key pair for ${chain}`, () => {
          // biome-ignore lint/complexity/useLiteralKeys: bracket notation required for private method access in tests
          const key = MlDsa44PrivateKey["fromDerivationPathInner"](chain, seed.toUint8Array());
          expect(key.toHexString()).toBe(`0x${privateKey}`);
        });
      });
    });

    it("fromDerivationPath accepts strictly hardened 5-segment Aptos paths", () => {
      const key = MlDsa44PrivateKey.fromDerivationPath("m/44'/637'/0'/0'/0'", wallet.mnemonic);
      expect(key.toUint8Array().length).toBe(MlDsa44PrivateKey.LENGTH);

      // Accepts the maximum valid hardened index (HARDENED_OFFSET - 1)
      const maxIndexKey = MlDsa44PrivateKey.fromDerivationPath("m/44'/637'/2147483647'/0'/0'", wallet.mnemonic);
      expect(maxIndexKey.toUint8Array().length).toBe(MlDsa44PrivateKey.LENGTH);
      expect(maxIndexKey.toHexString()).not.toBe(key.toHexString());

      // Normalizes mnemonic whitespace and casing consistently
      const normalized = MlDsa44PrivateKey.fromDerivationPath(
        "m/44'/637'/0'/0'/0'",
        `  ${wallet.mnemonic.toUpperCase().replace(/ /g, "   ")}  `,
      );
      expect(normalized.toHexString()).toBe(key.toHexString());
    });

    it("fromDerivationPath rejects unhardened, short, or malformed paths", () => {
      const invalidPaths = [
        "m/44'/637'/0'/0'/0", // unhardened last segment
        "m/44'/637'/0'/0/0'",
        "m",
        "m/0'",
        "m/44'/637'/0'/0'",
        "m/44'/637'/0'/0'/0'/0'",
        "m/44'/638'/0'/0'/0'",
        "m/44'/637'/-1'/0'/0'",
        "m/44'/637'/+1'/0'/0'",
        "m/44'/637'/0h/0'/0'",
        "m/44'/637'/00'/0'/0'", // leading zeros
        "m/44'/637'/01'/0'/0'",
        "m/44'/637'/0'/00'/0'",
        "m/44'/637'/0'/0'/07'",
        "m/44'/637'/2147483648'/0'/0'",
        "m/44'/637'/9007199254740992'/0'/0'", // exceeds Number.MAX_SAFE_INTEGER
      ];
      for (const path of invalidPaths) {
        expect(() => MlDsa44PrivateKey.fromDerivationPath(path, wallet.mnemonic)).toThrow(
          `Invalid derivation path ${path}`,
        );
      }
    });

    it("fromDerivationPath rejects mnemonics with invalid BIP-39 checksums, unknown words, or wrong length", () => {
      const invalidMnemonics = [
        // 12 valid English BIP-39 words, invalid checksum (last word changed from "above" to "abandon")
        "shoot island position soft burden budget tooth cruel issue economy destroy abandon",
        // Unknown word not in the BIP-39 English wordlist
        "shoot island position soft burden budget tooth cruel issue economy destroy notaword",
        // Wrong word count (11 words)
        "shoot island position soft burden budget tooth cruel issue economy destroy",
        // Empty / whitespace-only input
        "",
        "   ",
      ];
      for (const mnemonic of invalidMnemonics) {
        expect(() => MlDsa44PrivateKey.fromDerivationPath("m/44'/637'/0'/0'/0'", mnemonic)).toThrow(
          "Invalid BIP-39 mnemonic phrase",
        );
      }
    });
  });
  describe("derivation path index range", () => {
    it("rejects hardened path segments outside [0, 2^31)", () => {
      expect(isValidHardenedPath("m/44'/637'/2147483647'/0'/0'")).toBe(true);
      expect(isValidHardenedPath("m/44'/637'/2147483648'/0'/0'")).toBe(false);
      expect(isValidHardenedPath("m/44'/637'/4294967296'/0'/0'")).toBe(false);
      expect(isValidHardenedPath("m/44'/637'/0'/0'/99999999999999999999'")).toBe(false);
    });

    it("rejects BIP-44 path segments outside [0, 2^31)", () => {
      expect(isValidBIP44Path("m/44'/637'/0'/0/2147483647")).toBe(true);
      expect(isValidBIP44Path("m/44'/637'/0'/0/2147483648")).toBe(false);
      expect(isValidBIP44Path("m/44'/637'/0'/0/4294967296")).toBe(false);
    });

    it("does not let Ed25519 indices wrap around to another account's key", () => {
      expect(() => Ed25519PrivateKey.fromDerivationPath("m/44'/637'/4294967296'/0'/0'", wallet.mnemonic)).toThrow(
        "Invalid derivation path",
      );
      expect(() => Ed25519PrivateKey.fromDerivationPath("m/44'/637'/2147483648'/0'/0'", wallet.mnemonic)).toThrow(
        "Invalid derivation path",
      );
      // The largest valid index still derives
      expect(Ed25519PrivateKey.fromDerivationPath("m/44'/637'/2147483647'/0'/0'", wallet.mnemonic)).toBeInstanceOf(
        Ed25519PrivateKey,
      );
    });
  });
});
