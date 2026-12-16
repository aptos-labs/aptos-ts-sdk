// Copyright © Aptos Foundation
// SPDX-License-Identifier: Apache-2.0

/**
 * This file contains the underlying implementations for exposed API surface in
 * the {@link api/keyless}. By moving the methods out into a separate file,
 * other namespaces and processes can access these methods without depending on the entire
 * keyless namespace and without having a dependency cycle error.
 * @group Implementation
 */
import { jwtDecode, JwtPayload } from "jwt-decode";
import { AptosConfig } from "../api/aptosConfig.js";
import { postAptosPepperService, postAptosProvingService } from "../client/index.js";
import { AccountAddress, AccountAddressInput } from "../core/accountAddress.js";
import { Hex } from "../core/hex.js";
import { EphemeralSignature } from "../core/crypto/ephemeral.js";
import {
  Groth16Zkp,
  KeylessPublicKey,
  MoveJWK,
  ZeroKnowledgeSig,
  ZkProof,
  getKeylessConfig,
} from "../core/crypto/keyless.js";
import { HexInput, ZkpVariant } from "../types/index.js";
import { Account } from "../account/index.js";
import { EphemeralKeyPair } from "../account/EphemeralKeyPair.js";
import { KeylessAccount } from "../account/KeylessAccount.js";
import { ProofFetchCallback } from "../account/AbstractKeylessAccount.js";
import {
  PepperFetchRequest,
  PepperFetchResponse,
  ProverRequest,
  ProverResponse,
  SignatureFetchResponse,
} from "../types/keyless.js";
import { lookupOriginalAccountAddress } from "./account.js";
import { FederatedKeylessPublicKey } from "../core/crypto/federatedKeyless.js";
import { FederatedKeylessAccount } from "../account/FederatedKeylessAccount.js";
import { MoveVector } from "../bcs/index.js";
import { generateTransaction } from "./transactionSubmission.js";
import { InputGenerateTransactionOptions, SimpleTransaction } from "../transactions/index.js";
import { KeylessError, KeylessErrorType } from "../errors/index.js";
import { FIREBASE_AUTH_ISS_PATTERN } from "../utils/const.js";
import { isError } from "../utils/typeChecks.js";

async function fetchPepper(args: {
  aptosConfig: AptosConfig;
  jwt: string;
  ephemeralPublicKey: HexInput;
  expiryDateSecs: number;
  blinder: HexInput;
  uidKey: string;
  derivationPath?: string;
  originMethod: string;
}): Promise<PepperFetchResponse> {
  const { aptosConfig, jwt, ephemeralPublicKey, expiryDateSecs, blinder, uidKey, derivationPath, originMethod } = args;
  const body: PepperFetchRequest = {
    jwt_b64: jwt,
    epk: Hex.fromHexInput(ephemeralPublicKey).toStringWithoutPrefix(),
    exp_date_secs: expiryDateSecs,
    epk_blinder: Hex.fromHexInput(blinder).toStringWithoutPrefix(),
    uid_key: uidKey,
    derivation_path: derivationPath,
  };
  const { data } = await postAptosPepperService<PepperFetchRequest, PepperFetchResponse>({
    aptosConfig,
    path: "fetch",
    body,
    originMethod,
    overrides: { WITH_CREDENTIALS: false },
  });
  return data;
}

/**
 * Retrieves a pepper value based on the provided configuration and authentication details.
 *
 * @param args - The arguments required to fetch the pepper.
 * @param args.aptosConfig - The configuration object for Aptos.
 * @param args.jwt - The JSON Web Token used for authentication.
 * @param args.ephemeralKeyPair - The ephemeral key pair used for the operation.
 * @param args.uidKey - An optional unique identifier key (defaults to "sub").
 * @param args.derivationPath - An optional derivation path for the key.
 * @returns A Uint8Array containing the fetched pepper value.
 * @group Implementation
 */
export async function getPepper(args: {
  aptosConfig: AptosConfig;
  jwt: string;
  ephemeralKeyPair: EphemeralKeyPair;
  uidKey?: string;
  derivationPath?: string;
}): Promise<Uint8Array> {
  const { aptosConfig, jwt, ephemeralKeyPair, uidKey = "sub", derivationPath } = args;

  const data = await fetchPepper({
    aptosConfig,
    jwt,
    ephemeralPublicKey: ephemeralKeyPair.getPublicKey().bcsToBytes(),
    expiryDateSecs: ephemeralKeyPair.expiryDateSecs,
    blinder: ephemeralKeyPair.blinder,
    uidKey,
    derivationPath,
    originMethod: "getPepper",
  });
  return Hex.fromHexInput(data.pepper).toUint8Array();
}

/**
 * Retrieves pepper bytes and the initial Keyless account address from public
 * ephemeral key components.
 *
 * The ephemeral public key must be BCS-serialized. The returned address is the
 * initial address derived by the pepper service; it does not account for later
 * authentication-key rotation. This lookup does not prove possession of the
 * ephemeral private key. Off-chain authentication must additionally verify a
 * signature over a fresh, replay-protected challenge.
 *
 * @group Implementation
 */
export async function getPepperAndAddress(args: {
  aptosConfig: AptosConfig;
  jwt: string;
  ephemeralPublicKey: HexInput;
  expiryDateSecs: number;
  blinder: HexInput;
  uidKey?: string;
  derivationPath?: string;
}): Promise<{ pepper: Uint8Array; address: AccountAddress }> {
  const { aptosConfig, jwt, ephemeralPublicKey, expiryDateSecs, blinder, uidKey = "sub", derivationPath } = args;
  const data = await fetchPepper({
    aptosConfig,
    jwt,
    ephemeralPublicKey,
    expiryDateSecs,
    blinder,
    uidKey,
    derivationPath,
    originMethod: "getPepperAndAddress",
  });
  return {
    pepper: Hex.fromHexInput(data.pepper).toUint8Array(),
    address: AccountAddress.from(data.address),
  };
}

/**
 * Retrieves the `pepper_base` for an account — the VUF signature from which the final pepper is derived.
 *
 * Unlike {@link getPepper} (which hits the pepper service `fetch` endpoint and returns the 31-byte derived
 * pepper), this hits the `signature` endpoint and returns the raw 48-byte `pepper_base` (a compressed
 * BLS12-381 G1 point). `pepper_base` is deterministic for a given OIDC identity, independent of the ephemeral
 * key and of the derivation path, which makes it a stable seed for deriving a confidential-asset decryption
 * key (see `@aptos-labs/confidential-asset`'s `TwistedEd25519PrivateKey.fromPepperBase`). Deriving secrets
 * from `pepper_base` rather than the final pepper also ensures a leaked pepper does not compromise them.
 *
 * @param args - The arguments required to fetch the pepper base.
 * @param args.aptosConfig - The configuration object for Aptos.
 * @param args.jwt - The JSON Web Token used for authentication.
 * @param args.ephemeralKeyPair - The ephemeral key pair used for the operation.
 * @param args.uidKey - An optional unique identifier key (defaults to "sub").
 * @param args.derivationPath - An optional derivation path for the key.
 * @returns A Uint8Array containing the 48-byte `pepper_base`.
 * @group Implementation
 */
export async function getPepperBase(args: {
  aptosConfig: AptosConfig;
  jwt: string;
  ephemeralKeyPair: EphemeralKeyPair;
  uidKey?: string;
  derivationPath?: string;
}): Promise<Uint8Array> {
  const { aptosConfig, jwt, ephemeralKeyPair, uidKey = "sub", derivationPath } = args;

  const body = {
    jwt_b64: jwt,
    epk: ephemeralKeyPair.getPublicKey().bcsToHex().toStringWithoutPrefix(),
    exp_date_secs: ephemeralKeyPair.expiryDateSecs,
    epk_blinder: Hex.fromHexInput(ephemeralKeyPair.blinder).toStringWithoutPrefix(),
    uid_key: uidKey,
    derivation_path: derivationPath,
  };
  const { data } = await postAptosPepperService<PepperFetchRequest, SignatureFetchResponse>({
    aptosConfig,
    path: "signature",
    body,
    originMethod: "getPepperBase",
    overrides: { WITH_CREDENTIALS: false },
  });
  return Hex.fromHexInput(data.signature).toUint8Array();
}

/**
 * Generates a zero-knowledge proof based on the provided parameters.
 * This function is essential for creating a signed proof that can be used in various cryptographic operations.
 *
 * @param args - The parameters required to generate the proof.
 * @param args.aptosConfig - The configuration settings for Aptos.
 * @param args.jwt - The JSON Web Token used for authentication.
 * @param args.ephemeralKeyPair - The ephemeral key pair used for generating the proof.
 * @param args.pepper - An optional hex input used to enhance security (default is generated if not provided).
 * @param args.uidKey - An optional string that specifies the unique identifier key (defaults to "sub").
 * @throws Error if the pepper length is not valid or if the ephemeral key pair's lifespan exceeds the maximum allowed.
 * @group Implementation
 */
export async function getProof(args: {
  aptosConfig: AptosConfig;
  jwt: string;
  ephemeralKeyPair: EphemeralKeyPair;
  pepper?: HexInput;
  uidKey?: string;
  maxExpHorizonSecs?: number;
}): Promise<ZeroKnowledgeSig> {
  const {
    aptosConfig,
    jwt,
    ephemeralKeyPair,
    pepper = await getPepper(args),
    uidKey = "sub",
    maxExpHorizonSecs = (await getKeylessConfig({ aptosConfig })).maxExpHorizonSecs,
  } = args;
  if (Hex.fromHexInput(pepper).toUint8Array().length !== KeylessAccount.PEPPER_LENGTH) {
    throw new Error(`Pepper needs to be ${KeylessAccount.PEPPER_LENGTH} bytes`);
  }
  // SECURITY: jwtDecode does NOT verify the JWT signature. The prover service
  // is the next hop and will reject a tampered JWT, and the on-chain keyless
  // verifier validates the signature against the JWK set published on-chain.
  // Callers must still source `jwt` from a trusted IdP redirect flow — accepting
  // a user-supplied JWT here will produce a useless proof, not a forged one,
  // but it also leaks the (unverified) claims to the prover.
  const decodedJwt = jwtDecode<JwtPayload>(jwt);
  if (typeof decodedJwt.iat !== "number") {
    throw new Error("iat was not found");
  }
  if (maxExpHorizonSecs < ephemeralKeyPair.expiryDateSecs - decodedJwt.iat) {
    throw new Error(`The EphemeralKeyPair is too long lived. Its lifespan must be less than ${maxExpHorizonSecs}`);
  }
  const json = {
    jwt_b64: jwt,
    epk: ephemeralKeyPair.getPublicKey().bcsToHex().toStringWithoutPrefix(),
    epk_blinder: Hex.fromHexInput(ephemeralKeyPair.blinder).toStringWithoutPrefix(),
    exp_date_secs: ephemeralKeyPair.expiryDateSecs,
    exp_horizon_secs: maxExpHorizonSecs,
    pepper: Hex.fromHexInput(pepper).toStringWithoutPrefix(),
    uid_key: uidKey,
  };

  const { data } = await postAptosProvingService<ProverRequest, ProverResponse>({
    aptosConfig,
    path: "prove",
    body: json,
    originMethod: "getProof",
    overrides: { WITH_CREDENTIALS: false },
  });

  const proofPoints = data.proof;
  const groth16Zkp = new Groth16Zkp({
    a: proofPoints.a,
    b: proofPoints.b,
    c: proofPoints.c,
  });

  const signedProof = new ZeroKnowledgeSig({
    proof: new ZkProof(groth16Zkp, ZkpVariant.Groth16),
    trainingWheelsSignature: EphemeralSignature.fromHex(data.training_wheels_signature),
    expHorizonSecs: maxExpHorizonSecs,
  });
  return signedProof;
}

/**
 * Derives a keyless account by fetching the necessary proof and looking up the original account address.
 * This function helps in creating a keyless account that can be used without managing private keys directly.
 *
 * @param args - The arguments required to derive the keyless account.
 * @param args.aptosConfig - The configuration settings for Aptos.
 * @param args.jwt - The JSON Web Token used for authentication.
 * @param args.ephemeralKeyPair - The ephemeral key pair used for cryptographic operations.
 * @param args.uidKey - An optional unique identifier key for the user.
 * @param args.pepper - An optional hexadecimal input used for additional security.
 * @param args.proofFetchCallback - An optional callback function to handle the proof fetch outcome.
 * @returns A keyless account object.
 * @group Implementation
 */
export async function deriveKeylessAccount(args: {
  aptosConfig: AptosConfig;
  jwt: string;
  ephemeralKeyPair: EphemeralKeyPair;
  uidKey?: string;
  pepper?: HexInput;
  proofFetchCallback?: ProofFetchCallback;
}): Promise<KeylessAccount>;

export async function deriveKeylessAccount(args: {
  aptosConfig: AptosConfig;
  jwt: string;
  ephemeralKeyPair: EphemeralKeyPair;
  jwkAddress: AccountAddressInput;
  uidKey?: string;
  pepper?: HexInput;
  proofFetchCallback?: ProofFetchCallback;
}): Promise<FederatedKeylessAccount>;

export async function deriveKeylessAccount(args: {
  aptosConfig: AptosConfig;
  jwt: string;
  ephemeralKeyPair: EphemeralKeyPair;
  jwkAddress?: AccountAddressInput;
  uidKey?: string;
  pepper?: HexInput;
  proofFetchCallback?: ProofFetchCallback;
}): Promise<KeylessAccount | FederatedKeylessAccount>;

export async function deriveKeylessAccount(args: {
  aptosConfig: AptosConfig;
  jwt: string;
  ephemeralKeyPair: EphemeralKeyPair;
  jwkAddress?: AccountAddressInput;
  uidKey?: string;
  pepper?: HexInput;
  proofFetchCallback?: ProofFetchCallback;
}): Promise<KeylessAccount | FederatedKeylessAccount> {
  const { aptosConfig, jwt, jwkAddress, uidKey, proofFetchCallback, pepper = await getPepper(args) } = args;
  const { verificationKey, maxExpHorizonSecs } = await getKeylessConfig({ aptosConfig });

  const proofPromise = getProof({ ...args, pepper, maxExpHorizonSecs });
  if (proofFetchCallback) {
    // The proof fetch runs in the background while the address lookup below is awaited, and nothing else
    // observes the promise until the account is constructed. Mark it handled now so that a prover failure
    // that settles first (or one that is orphaned because the lookup throws) is not reported as an
    // unhandled rejection, which crashes Node by default. The rejection still reaches the account's
    // `init`, which reports it to `proofFetchCallback` as `{ status: "Failed" }`.
    proofPromise.catch(() => {});
  }
  // If a callback is provided, pass in the proof as a promise to KeylessAccount.create.  This will make the proof be fetched in the
  // background and the callback will handle the outcome of the fetch.  This allows the developer to not have to block on the proof fetch
  // allowing for faster rendering of UX.
  //
  // If no callback is provided, the just await the proof fetch and continue synchronously.
  const proof = proofFetchCallback ? proofPromise : await proofPromise;

  // Look up the original address to handle key rotations and then instantiate the account.
  if (jwkAddress !== undefined) {
    const publicKey = FederatedKeylessPublicKey.fromJwtAndPepper({ jwt, pepper, jwkAddress, uidKey });
    const address = await lookupOriginalAccountAddress({
      aptosConfig,
      authenticationKey: publicKey.authKey().derivedAddress(),
    });

    return FederatedKeylessAccount.create({
      ...args,
      address,
      proof,
      pepper,
      proofFetchCallback,
      jwkAddress,
      verificationKey,
    });
  }

  const publicKey = KeylessPublicKey.fromJwtAndPepper({ jwt, pepper, uidKey });
  const address = await lookupOriginalAccountAddress({
    aptosConfig,
    authenticationKey: publicKey.authKey().derivedAddress(),
  });
  return KeylessAccount.create({ ...args, address, proof, pepper, proofFetchCallback, verificationKey });
}

export interface JWKS {
  keys: MoveJWK[];
}

/**
 * Builds a transaction that updates the federated keyless JWK set for an issuer.
 *
 * @param args - The arguments for updating the JWK set.
 * @param args.aptosConfig - The configuration settings for the Aptos client.
 * @param args.sender - The account that will install the JWK set.
 * @param args.iss - The issuer claim of the federated OIDC provider.
 * @param args.jwksUrl - The optional URL from which to fetch the JWK set.
 * @param args.withFeePayer - Whether to build a sponsored transaction.
 * @param args.options - Optional settings for generating the transaction.
 * @returns A transaction that updates the federated JWK set.
 * @group Implementation
 */
export async function updateFederatedKeylessJwkSetTransaction(args: {
  aptosConfig: AptosConfig;
  sender: Account;
  iss: string;
  jwksUrl?: string;
  withFeePayer?: boolean;
  options?: InputGenerateTransactionOptions;
}): Promise<SimpleTransaction> {
  const { aptosConfig, sender, iss, withFeePayer, options } = args;

  let { jwksUrl } = args;

  if (jwksUrl === undefined) {
    if (FIREBASE_AUTH_ISS_PATTERN.test(iss)) {
      jwksUrl = "https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com";
    } else {
      jwksUrl = iss.endsWith("/") ? `${iss}.well-known/jwks.json` : `${iss}/.well-known/jwks.json`;
    }
  }

  // SSRF guard: require HTTPS. Without this check a caller-supplied `iss` or
  // `jwksUrl` could redirect the fetch to plaintext HTTP, cloud-metadata
  // endpoints (e.g., `http://169.254.169.254/...`), internal services, or
  // non-network schemes like `file:` / `data:`. The on-chain JWKS update is
  // a privileged operation, so we refuse to source key material over an
  // untrusted transport.
  let parsedJwksUrl: URL;
  try {
    parsedJwksUrl = new URL(jwksUrl);
  } catch {
    throw KeylessError.fromErrorType({
      type: KeylessErrorType.JWK_FETCH_FAILED_FEDERATED,
      details: "JWKS URL is not a valid URL",
    });
  }
  if (parsedJwksUrl.protocol !== "https:") {
    throw KeylessError.fromErrorType({
      type: KeylessErrorType.JWK_FETCH_FAILED_FEDERATED,
      details: `JWKS URL must use https: (got ${parsedJwksUrl.protocol})`,
    });
  }

  let response: Response;

  try {
    response = await fetch(jwksUrl);
    if (!response.ok) {
      throw new Error(`${response.status} ${response.statusText}`);
    }
  } catch (error) {
    let errorMessage: string;
    if (isError(error)) {
      errorMessage = `${error.message}`;
    } else {
      errorMessage = `error unknown - ${error}`;
    }
    // Surface only the origin (scheme + host + port) of the JWKS URL in the
    // user-facing error. The full URL, which may include `iss`-derived path
    // segments or tenant identifiers from enterprise IdPs, is intentionally
    // omitted to avoid leaking infrastructure details into logs / crash
    // reporters.
    throw KeylessError.fromErrorType({
      type: KeylessErrorType.JWK_FETCH_FAILED_FEDERATED,
      details: `Failed to fetch JWKS from ${parsedJwksUrl.origin}: ${errorMessage}`,
    });
  }

  const rawJwks: unknown = await response.json();
  const jwks = validateJwksResponse(rawJwks, parsedJwksUrl.origin);
  return generateTransaction({
    aptosConfig,
    sender: sender.accountAddress,
    withFeePayer,
    data: {
      function: "0x1::jwks::update_federated_jwk_set",
      functionArguments: [
        iss,
        MoveVector.MoveString(jwks.keys.map((key) => key.kid)),
        MoveVector.MoveString(jwks.keys.map((key) => key.alg)),
        MoveVector.MoveString(jwks.keys.map((key) => key.e)),
        MoveVector.MoveString(jwks.keys.map((key) => key.n)),
      ],
    },
    options,
  });
}

/**
 * Caller can supply any IdP URL, so the JWKS response is untrusted. The shape
 * isn't enforced by the TS cast above, and `jwks.keys.map(...)` would throw a
 * confusing `TypeError: Cannot read properties of ... 'map'` on malformed
 * payloads. Worse, a hostile/buggy IdP could return an unboundedly large
 * `keys` array and we'd pack the whole thing into the on-chain transaction.
 *
 * Validate the four fields we actually use (kid, alg, e, n), cap the key
 * count, and surface a single descriptive error when anything is off.
 */
const MAX_FEDERATED_JWKS_KEYS = 32;

function validateJwksResponse(raw: unknown, originForError: string): JWKS {
  if (raw === null || typeof raw !== "object" || !Array.isArray((raw as { keys?: unknown }).keys)) {
    throw KeylessError.fromErrorType({
      type: KeylessErrorType.JWK_FETCH_FAILED_FEDERATED,
      details: `JWKS response from ${originForError} is missing a 'keys' array`,
    });
  }
  const keys = (raw as { keys: unknown[] }).keys;
  if (keys.length === 0) {
    throw KeylessError.fromErrorType({
      type: KeylessErrorType.JWK_FETCH_FAILED_FEDERATED,
      details: `JWKS response from ${originForError} has an empty 'keys' array`,
    });
  }
  if (keys.length > MAX_FEDERATED_JWKS_KEYS) {
    throw KeylessError.fromErrorType({
      type: KeylessErrorType.JWK_FETCH_FAILED_FEDERATED,
      details: `JWKS response from ${originForError} has ${keys.length} keys (max ${MAX_FEDERATED_JWKS_KEYS})`,
    });
  }
  for (let i = 0; i < keys.length; i += 1) {
    const key = keys[i];
    if (key === null || typeof key !== "object") {
      throw KeylessError.fromErrorType({
        type: KeylessErrorType.JWK_FETCH_FAILED_FEDERATED,
        details: `JWKS response from ${originForError}: key at index ${i} is not an object`,
      });
    }
    for (const field of ["kid", "alg", "e", "n"] as const) {
      if (typeof (key as Record<string, unknown>)[field] !== "string") {
        throw KeylessError.fromErrorType({
          type: KeylessErrorType.JWK_FETCH_FAILED_FEDERATED,
          details: `JWKS response from ${originForError}: key at index ${i} is missing string field '${field}'`,
        });
      }
    }
  }
  return raw as JWKS;
}
