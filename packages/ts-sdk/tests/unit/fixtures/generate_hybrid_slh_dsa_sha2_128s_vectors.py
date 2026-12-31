# Copyright © Aptos Foundation
# SPDX-License-Identifier: Apache-2.0

"""Generates hybrid_slh_dsa_sha2_128s_vectors.json without the ts-sdk, so the tests check the SDK
against an independent implementation.

Python's standard library computes BIP-39 (PBKDF2-HMAC-SHA512), SLIP-0010 Ed25519, HKDF-SHA512
(RFC 5869), BCS and SHA3-256 auth keys. OpenSSL 3.5 or later computes the Ed25519 public keys and
the seeded SLH-DSA-SHA2-128s key generation.

From packages/ts-sdk/tests/unit/fixtures:

    python3 -I generate_hybrid_slh_dsa_sha2_128s_vectors.py [path to openssl] \
        > hybrid_slh_dsa_sha2_128s_vectors.json
    npx biome format --write hybrid_slh_dsa_sha2_128s_vectors.json
"""

import hashlib
import hmac
import json
import subprocess
import sys
import tempfile
import unicodedata
from pathlib import Path

OPENSSL = sys.argv[1] if len(sys.argv) > 1 else "openssl"

HKDF_SALT = b"aptos-slh-dsa-sha2-128s-v1"
HKDF_INFO = b"SLH-DSA-SHA2-128s private key from Ed25519 private key"
SLH_DSA_PRIVATE_KEY_LENGTH = 48

# PKCS#8 prefix of a raw 32-byte Ed25519 private key (RFC 8410).
ED25519_PKCS8_PREFIX = bytes.fromhex("302e020100300506032b657004220420")

# Auth key scheme bytes (aptos-core AuthenticationKey).
SCHEME_ED25519 = 0x00
SCHEME_SINGLE_KEY = 0x02
SCHEME_MULTI_KEY = 0x03
# AnyPublicKey variants.
ANY_PUBLIC_KEY_ED25519 = 0x00
ANY_PUBLIC_KEY_SLH_DSA_SHA2_128S = 0x05


def openssl(*args: str, stdin: bytes | None = None) -> bytes:
    return subprocess.run([OPENSSL, *args], input=stdin, capture_output=True, check=True).stdout


def ed25519_public_key(private_key: bytes) -> bytes:
    spki = openssl(
        "pkey", "-inform", "DER", "-pubout", "-outform", "DER", stdin=ED25519_PKCS8_PREFIX + private_key
    )
    return spki[-32:]


def slh_dsa_public_key(seed: bytes) -> bytes:
    with tempfile.TemporaryDirectory() as directory:
        key_path = Path(directory) / "slh.der"
        openssl(
            "genpkey",
            "-algorithm",
            "SLH-DSA-SHA2-128s",
            "-pkeyopt",
            f"hexseed:{seed.hex()}",
            "-outform",
            "DER",
            "-out",
            str(key_path),
        )
        spki = openssl("pkey", "-inform", "DER", "-in", str(key_path), "-pubout", "-outform", "DER")
    public_key = spki[-32:]
    # PK = PK.seed || PK.root, and PK.seed is the last 16 bytes of the 48.
    assert public_key[:16] == seed[32:], "OpenSSL did not use the seed"
    return public_key


def hkdf_sha512(ikm: bytes, salt: bytes, info: bytes, length: int) -> bytes:
    prk = hmac.new(salt, ikm, hashlib.sha512).digest()
    okm, block = b"", b""
    counter = 1
    while len(okm) < length:
        block = hmac.new(prk, block + info + bytes([counter]), hashlib.sha512).digest()
        okm += block
        counter += 1
    return okm[:length]


def bip39_seed(mnemonic: str, passphrase: str = "") -> bytes:
    password = unicodedata.normalize("NFKD", mnemonic).encode()
    salt = unicodedata.normalize("NFKD", "mnemonic" + passphrase).encode()
    return hashlib.pbkdf2_hmac("sha512", password, salt, 2048, 64)


def slip10_ed25519(seed: bytes, path: str) -> bytes:
    digest = hmac.new(b"ed25519 seed", seed, hashlib.sha512).digest()
    key, chain_code = digest[:32], digest[32:]
    segments = path.split("/")
    assert segments[0] == "m"
    for segment in segments[1:]:
        assert segment.endswith("'"), "SLIP-0010 Ed25519 derives hardened children only"
        index = int(segment[:-1]) + 0x80000000
        digest = hmac.new(chain_code, b"\x00" + key + index.to_bytes(4, "big"), hashlib.sha512).digest()
        key, chain_code = digest[:32], digest[32:]
    return key


def sha3_256(data: bytes) -> bytes:
    return hashlib.sha3_256(data).digest()


def vector(description: str, ed25519_private_key: bytes, **origin: str) -> dict:
    ed25519_pk = ed25519_public_key(ed25519_private_key)
    slh_dsa_sk = hkdf_sha512(ed25519_private_key, HKDF_SALT, HKDF_INFO, SLH_DSA_PRIVATE_KEY_LENGTH)
    slh_dsa_pk = slh_dsa_public_key(slh_dsa_sk)
    # BCS MultiKey: uleb128 key count, each AnyPublicKey (variant, uleb128 length, bytes), u8 threshold.
    multi_key = (
        bytes([2])
        + bytes([ANY_PUBLIC_KEY_ED25519, 32])
        + ed25519_pk
        + bytes([ANY_PUBLIC_KEY_SLH_DSA_SHA2_128S, 32])
        + slh_dsa_pk
        + bytes([2])
    )
    assert len(multi_key) == 70
    single_key = bytes([ANY_PUBLIC_KEY_ED25519, 32]) + ed25519_pk
    authentication_key = sha3_256(multi_key + bytes([SCHEME_MULTI_KEY]))
    address = lambda value: "0x" + value.hex()
    return {
        "description": description,
        **origin,
        "ed25519_private_key_hex": ed25519_private_key.hex(),
        "ed25519_public_key_hex": ed25519_pk.hex(),
        "slh_dsa_private_key_hex": slh_dsa_sk.hex(),
        "slh_dsa_public_key_hex": slh_dsa_pk.hex(),
        "bcs_multi_key_hex": multi_key.hex(),
        "auth_key_hex": authentication_key.hex(),
        "address": address(authentication_key),
        "legacy_ed25519_address": address(sha3_256(ed25519_pk + bytes([SCHEME_ED25519]))),
        "single_key_ed25519_address": address(sha3_256(single_key + bytes([SCHEME_SINGLE_KEY]))),
    }


def from_phrase(description: str, mnemonic: str, path: str) -> dict:
    private_key = slip10_ed25519(bip39_seed(mnemonic), path)
    return vector(description, private_key, mnemonic=mnemonic, path=path)


ABANDON = "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about"
LEGAL_WINNER = "legal winner thank year wave sausage worth useful legal winner thank yellow"

vectors = [
    vector(
        "Ed25519 private key of RFC 8032 section 7.1, test 1",
        bytes.fromhex("9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60"),
    ),
    from_phrase("BIP-39 test phrase, first account", ABANDON, "m/44'/637'/0'/0'/0'"),
    vector(
        "Ed25519 private key of RFC 8032 section 7.1, test 2",
        bytes.fromhex("4ccd089b28ff96da9db6c346ec114e0f5b8a319f35aba624da8cf6ed4fb8a6fb"),
    ),
    vector(
        "Ed25519 private key of RFC 8032 section 7.1, test 3",
        bytes.fromhex("c5aa8df43f9f837bedb7442f31dcb7b166d38535076f094b85ce3a2e0b4458f7"),
    ),
    from_phrase("BIP-39 test phrase, second account", ABANDON, "m/44'/637'/1'/0'/0'"),
    from_phrase("Another BIP-39 test phrase, first account", LEGAL_WINNER, "m/44'/637'/0'/0'/0'"),
]

fixture = {
    "derivation_scheme": "ed25519-hkdf-sha512-v1",
    "hkdf": {
        "hash": "sha512",
        "salt_utf8": HKDF_SALT.decode(),
        "info_utf8": HKDF_INFO.decode(),
        "output_length": SLH_DSA_PRIVATE_KEY_LENGTH,
    },
    "multi_key": {
        "any_public_key_variants": [ANY_PUBLIC_KEY_ED25519, ANY_PUBLIC_KEY_SLH_DSA_SHA2_128S],
        "signatures_required": 2,
    },
    "vectors": vectors,
}
json.dump(fixture, sys.stdout, indent=2)
print()
