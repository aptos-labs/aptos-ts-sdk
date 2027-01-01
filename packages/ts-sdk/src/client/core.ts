// Copyright © Aptos Foundation
// SPDX-License-Identifier: Apache-2.0

import { AptosConfig } from "../api/aptosConfig.js";
import { VERSION } from "../version.js";
import {
  AnyNumber,
  AptosRequest,
  AptosResponse,
  Client,
  ClientRequest,
  ClientResponse,
  MimeType,
} from "../types/index.js";
import { AptosApiType, DEFAULT_REQUEST_TIMEOUT_MS } from "../utils/index.js";
import { getRuntimePlatformTag } from "../utils/runtime.js";
import { AptosApiError, RequestTimeoutError } from "../errors/index.js";
import { hasCredentials, withoutCredentials } from "./credentials.js";

/**
 * Sends a request using the specified options and returns the response.
 *
 * @param options - The options for the request.
 * @param options.url - The URL to send the request to.
 * @param options.method - The HTTP method to use for the request.
 * @param options.body - The body of the request.
 * @param options.contentType - The content type of the request.
 * @param options.params - The query parameters to include in the request.
 * @param options.overrides - Additional overrides for the request.
 * @param options.overrides.HEADERS - Custom headers to include in the request.
 * @param options.overrides.AUTH_TOKEN - The authorization token for the request.
 * @param options.overrides.API_KEY - The API key for the request.
 * @param options.overrides.http2 - Whether to use HTTP/2 for the request.
 * @param options.originMethod - The origin method for the request.
 * @param options.signal - Passed to the client so it can cancel the request.
 * @param client - The client used to make the request.
 *
 * @returns The response from the request.
 * @group Implementation
 * @category Client
 */
export async function request<Req, Res>(options: ClientRequest<Req>, client: Client): Promise<ClientResponse<Res>> {
  const { url, method, body, contentType, params, overrides, originMethod, signal } = options;
  const headers: Record<string, string | AnyNumber | boolean | undefined> = {
    ...overrides?.HEADERS,
    "x-aptos-client": `aptos-typescript-sdk/${VERSION}; platform=${getRuntimePlatformTag()}`,
    "content-type": contentType ?? MimeType.JSON,
    "x-aptos-typescript-sdk-origin-method": originMethod,
  };

  if (overrides?.AUTH_TOKEN) {
    headers.Authorization = `Bearer ${overrides?.AUTH_TOKEN}`;
  }
  if (overrides?.API_KEY) {
    headers.Authorization = `Bearer ${overrides?.API_KEY}`;
  }

  /*
   * make a call using the @aptos-labs/aptos-client package
   * {@link https://www.npmjs.com/package/@aptos-labs/aptos-client}
   */
  return client.provider<Req, Res>({
    url,
    method,
    body,
    params,
    headers,
    overrides,
    http2: overrides?.http2,
    signal,
  });
}

const HTTP_STATUS_GONE = 410;

const warnedArchivalEndpoints = new Set<string>();

type ArchivalRetryTarget = {
  url: string;
  forwardCredentials: boolean;
};

/** Domain of the Aptos Labs nodes, whose archival endpoints (e.g. `archive.mainnet.aptoslabs.com`) accept the same API keys. */
const APTOS_LABS_DOMAIN = "aptoslabs.com";

/**
 * Whether the URL is an https URL on the default port of `aptoslabs.com` or one of its subdomains. The Aptos
 * Labs nodes (`api.mainnet.aptoslabs.com`, `api.testnet.aptoslabs.com`) advertise archival endpoints on a
 * different host (`archive.mainnet.aptoslabs.com`, `archive.testnet.aptoslabs.com`) that takes the same keys.
 */
function isAptosLabsHost(url: URL): boolean {
  const host = url.hostname.toLowerCase();
  return (
    url.protocol === "https:" &&
    url.port === "" &&
    (host === APTOS_LABS_DOMAIN || host.endsWith(`.${APTOS_LABS_DOMAIN}`))
  );
}

/**
 * Validates the archival endpoint advertised in a pruning error, returning undefined if it is unusable.
 *
 * The endpoint is chosen by the node rather than the caller, so it must be an absolute http(s) URL that does
 * not downgrade an https request, and credentials are only forwarded to it when it has the same origin
 * (scheme, host and port) as the original request, or when both are Aptos Labs hosts (see
 * {@link isAptosLabsHost}). Comparing hostname suffixes in general is not safe: hosts under a shared suffix
 * such as `vercel.app` or `co.uk`, or unrelated IP addresses, can belong to different parties.
 */
function resolveArchivalRetryTarget(originalUrl: string, responseData: any): ArchivalRetryTarget | undefined {
  const advertisedEndpoint = responseData?.archival_endpoint;
  if (typeof advertisedEndpoint !== "string" || advertisedEndpoint.length === 0) {
    return undefined;
  }

  let archivalUrl: URL;
  let originUrl: URL;
  try {
    archivalUrl = new URL(advertisedEndpoint);
    originUrl = new URL(originalUrl);
  } catch {
    return undefined;
  }

  if (archivalUrl.protocol !== "https:" && archivalUrl.protocol !== "http:") {
    return undefined;
  }
  if (originUrl.protocol === "https:" && archivalUrl.protocol !== "https:") {
    return undefined;
  }

  return {
    url: advertisedEndpoint.replace(/\/+$/, ""),
    forwardCredentials:
      archivalUrl.origin === originUrl.origin || (isAptosLabsHost(originUrl) && isAptosLabsHost(archivalUrl)),
  };
}

function warnOnceAboutDroppedCredentials(originalUrl: string, archivalUrl: string): void {
  if (warnedArchivalEndpoints.has(archivalUrl)) {
    return;
  }
  warnedArchivalEndpoints.add(archivalUrl);
  console.warn(
    `[Aptos SDK] ${originalUrl} reported pruned data and advertised the archival endpoint ${archivalUrl}. ` +
      "Retrying there without credentials because it is not the same origin as the node. If that endpoint requires " +
      "authentication, set it as your `fullnode` URL, or disable this retry with `archivalFallback: false`.",
  );
}

/** Longest delay `setTimeout` supports; larger values fire immediately. */
const MAX_TIMER_MS = 2 ** 31 - 1;

/** The timeout for a request in milliseconds, or `undefined` if it is disabled. */
function resolveRequestTimeoutMs(aptosRequestOpts: AptosRequest, aptosConfig: AptosConfig): number | undefined {
  // Not every request type copies `clientConfig` into its overrides (e.g. pepper and prover), so read both.
  const timeoutMs =
    aptosRequestOpts.overrides?.requestTimeoutMs ??
    aptosConfig.clientConfig?.requestTimeoutMs ??
    DEFAULT_REQUEST_TIMEOUT_MS;
  if (Number.isNaN(timeoutMs) || timeoutMs < 0) {
    throw new Error(`requestTimeoutMs must be 0 or a positive number of milliseconds, got ${timeoutMs}`);
  }
  return timeoutMs === 0 || timeoutMs > MAX_TIMER_MS ? undefined : timeoutMs;
}

/**
 * Runs `send`, rejecting with a `RequestTimeoutError` if it has not settled after `timeoutMs`. The signal given to
 * `send` is aborted at that point, but the rejection does not depend on the client honouring it.
 */
async function withRequestTimeout<T>(
  url: string,
  timeoutMs: number | undefined,
  send: (signal?: AbortSignal) => Promise<T>,
): Promise<T> {
  if (timeoutMs === undefined) {
    return send();
  }
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timedOut = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      // Reject first, so that the caller sees the timeout and not the client's own abort error.
      reject(new RequestTimeoutError(url, timeoutMs));
      controller.abort();
    }, timeoutMs);
  });
  try {
    return await Promise.race([send(controller.signal), timedOut]);
  } finally {
    clearTimeout(timer);
  }
}

/** Sends a request and shapes the client response into an `AptosResponse`, without interpreting the status. */
async function sendAptosRequest<Req extends {}, Res extends {}>(
  aptosRequestOpts: AptosRequest,
  aptosConfig: AptosConfig,
): Promise<AptosResponse<Req, Res>> {
  const { url, path } = aptosRequestOpts;
  const fullUrl = path ? `${url}/${path}` : url;
  const clientResponse = await withRequestTimeout(
    fullUrl,
    resolveRequestTimeoutMs(aptosRequestOpts, aptosConfig),
    (signal) => request<Req, Res>({ ...aptosRequestOpts, url: fullUrl, signal }, aptosConfig.client),
  );

  return {
    status: clientResponse.status,
    statusText: clientResponse.statusText ?? "No status text provided",
    data: clientResponse.data,
    headers: clientResponse.headers,
    config: clientResponse.config,
    request: clientResponse.request,
    url: fullUrl,
  };
}

/** Returns the response on success, or throws an `AptosApiError` describing the failure. */
function handleAptosResponse<Req extends {}, Res extends {}>(
  aptosResponse: AptosResponse<Req, Res>,
  aptosRequestOpts: AptosRequest,
  apiType: AptosApiType,
): AptosResponse<Req, Res> {
  // Handle case for `Unauthorized` error (i.e. API_KEY error)
  if (aptosResponse.status === 401) {
    throw new AptosApiError({ apiType, aptosRequest: aptosRequestOpts, aptosResponse });
  }

  // to support both fullnode and indexer responses,
  // check if it is an indexer query, and adjust response.data
  if (apiType === AptosApiType.INDEXER) {
    const indexerResponse = aptosResponse.data;
    // Only probe for `errors`/`data` keys on actual objects; `in` throws a
    // `TypeError` on primitives/null and would mask the underlying API error.
    if (typeof indexerResponse === "object" && indexerResponse !== null) {
      // Handle Indexer general errors
      if ("errors" in indexerResponse && indexerResponse.errors) {
        throw new AptosApiError({
          apiType,
          aptosRequest: aptosRequestOpts,
          aptosResponse,
        });
      }
      if ("data" in indexerResponse) {
        aptosResponse.data = indexerResponse.data as Res;
      }
    }
  } else if (apiType === AptosApiType.PEPPER || apiType === AptosApiType.PROVER) {
    if (aptosResponse.status >= 400) {
      throw new AptosApiError({ apiType, aptosRequest: aptosRequestOpts, aptosResponse });
    }
  }

  if (aptosResponse.status >= 200 && aptosResponse.status < 300) {
    return aptosResponse;
  }

  // We have to explicitly check for all request types, because if the error is a non-indexer error, but
  // comes from an indexer request (e.g. 404), we'll need to mention it appropriately
  throw new AptosApiError({ apiType, aptosRequest: aptosRequestOpts, aptosResponse });
}

/**
 * The main function to use when making an API request, returning the response or throwing an AptosApiError on failure.
 *
 * A Node API read of pruned data answers `410 Gone` with an `archival_endpoint`. Such requests are replayed
 * once against that endpoint and the result returned transparently. Opt out with `archivalFallback: false`.
 *
 * @param aptosRequestOpts - Options for the Aptos request, including the URL and path.
 * @param aptosConfig - The configuration information for the SDK client instance.
 * @param apiType - The type of API being accessed, which determines how the response is handled.
 * @returns The response from the API request or throws an AptosApiError if the request fails.
 * @group Implementation
 * @category Client
 */
export async function aptosRequest<Req extends {}, Res extends {}>(
  aptosRequestOpts: AptosRequest,
  aptosConfig: AptosConfig,
  apiType: AptosApiType,
): Promise<AptosResponse<Req, Res>> {
  const aptosResponse = await sendAptosRequest<Req, Res>(aptosRequestOpts, aptosConfig);

  const archivalTarget =
    apiType === AptosApiType.FULLNODE && aptosResponse.status === HTTP_STATUS_GONE && aptosConfig.archivalFallback
      ? resolveArchivalRetryTarget(aptosResponse.url, aptosResponse.data)
      : undefined;

  if (archivalTarget === undefined) {
    return handleAptosResponse<Req, Res>(aptosResponse, aptosRequestOpts, apiType);
  }

  if (!archivalTarget.forwardCredentials && hasCredentials(aptosRequestOpts.overrides)) {
    warnOnceAboutDroppedCredentials(aptosResponse.url, archivalTarget.url);
  }

  const archivalRequestOpts: AptosRequest = {
    ...aptosRequestOpts,
    url: archivalTarget.url,
    overrides: archivalTarget.forwardCredentials
      ? aptosRequestOpts.overrides
      : withoutCredentials(aptosRequestOpts.overrides),
  };

  let archivalResponse: AptosResponse<Req, Res>;
  try {
    archivalResponse = await sendAptosRequest<Req, Res>(archivalRequestOpts, aptosConfig);
  } catch {
    // Archival was unreachable, so the pruning error remains the more useful one to surface.
    throw new AptosApiError({ apiType, aptosRequest: aptosRequestOpts, aptosResponse });
  }

  return handleAptosResponse<Req, Res>(archivalResponse, archivalRequestOpts, apiType);
}
