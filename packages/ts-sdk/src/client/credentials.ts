// Copyright © Aptos Foundation
// SPDX-License-Identifier: Apache-2.0

import type { AptosRequest } from "../types/index.js";
import { AptosApiType } from "../utils/const.js";

/**
 * Request headers that carry credentials. `request()` turns `API_KEY` / `AUTH_TOKEN` into `Authorization`;
 * callers can also pass any of these directly through `HEADERS`.
 */
const CREDENTIAL_HEADERS: ReadonlySet<string> = new Set([
  "authorization",
  "proxy-authorization",
  "cookie",
  "x-api-key",
]);

/** API types whose request bodies carry keyless secrets (JWT, pepper, ephemeral key blinder). */
const SENSITIVE_REQUEST_BODY_API_TYPES: ReadonlySet<AptosApiType> = new Set([AptosApiType.PEPPER, AptosApiType.PROVER]);

/** Placeholder stored in place of a credential, so an error still shows that one was set. */
const REDACTED = "[REDACTED]";

function isCredentialHeader(name: string): boolean {
  return CREDENTIAL_HEADERS.has(name.toLowerCase());
}

/** Whether the request overrides carry an API key, auth token or credential header. */
export function hasCredentials(overrides: AptosRequest["overrides"]): boolean {
  if (!overrides) {
    return false;
  }
  if (overrides.API_KEY || overrides.AUTH_TOKEN) {
    return true;
  }
  return Object.keys(overrides.HEADERS ?? {}).some(isCredentialHeader);
}

/** Returns the overrides with the API key, auth token and credential headers removed. */
export function withoutCredentials(overrides: AptosRequest["overrides"]): AptosRequest["overrides"] {
  if (!overrides) {
    return overrides;
  }
  const { API_KEY, AUTH_TOKEN, HEADERS, ...rest } = overrides;
  if (!HEADERS) {
    return rest;
  }
  return {
    ...rest,
    HEADERS: Object.fromEntries(Object.entries(HEADERS).filter(([name]) => !isCredentialHeader(name))),
  };
}

function redactOverrides(overrides: AptosRequest["overrides"]): AptosRequest["overrides"] {
  if (!overrides) {
    return overrides;
  }
  const redacted = { ...overrides };
  if (redacted.API_KEY !== undefined) {
    redacted.API_KEY = REDACTED;
  }
  if (redacted.AUTH_TOKEN !== undefined) {
    redacted.AUTH_TOKEN = REDACTED;
  }
  if (redacted.HEADERS) {
    redacted.HEADERS = Object.fromEntries(
      Object.entries(redacted.HEADERS).map(([name, value]) => [name, isCredentialHeader(name) ? REDACTED : value]),
    );
  }
  return redacted;
}

/**
 * Returns a copy of the request that is safe to keep on an error, which may be logged, serialized or sent to a
 * crash reporter: credentials in the overrides are replaced with a placeholder, and the body is dropped for
 * services whose bodies carry keyless secrets. Method, URL, path, params and other settings are kept.
 */
export function redactRequestForError(request: AptosRequest, apiType: AptosApiType): AptosRequest {
  const redacted: AptosRequest = { ...request, overrides: redactOverrides(request.overrides) };
  if (redacted.overrides === undefined) {
    delete redacted.overrides;
  }
  if (SENSITIVE_REQUEST_BODY_API_TYPES.has(apiType)) {
    delete redacted.body;
  }
  return redacted;
}
