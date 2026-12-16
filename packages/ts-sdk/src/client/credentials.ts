// Copyright © Aptos Foundation
// SPDX-License-Identifier: Apache-2.0

import type { AptosRequest } from "../types/index.js";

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

/**
 * Returns the parts of a request that are safe to keep on an error, which may be logged, serialized or sent to a
 * crash reporter. `overrides` (API key, auth token, headers) and `body` (which can hold keyless secrets such as
 * the JWT and pepper) are dropped.
 */
export function requestForError(request: AptosRequest): AptosRequest {
  const { overrides, body, ...rest } = request;
  return rest;
}
