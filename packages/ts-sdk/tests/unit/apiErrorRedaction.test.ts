// Copyright © Aptos Foundation
// SPDX-License-Identifier: Apache-2.0

import { inspect } from "node:util";
import { AptosApiError, AptosConfig, ClientRequest, ClientResponse, Network } from "../../src";
import { aptosRequest } from "../../src/client/core";
import { AptosApiType } from "../../src/utils/const";

const NODE_URL = "https://api.testnet.aptoslabs.com/v1";
const PEPPER_URL = "https://api.testnet.aptoslabs.com/keyless/pepper/v0";
const PROVER_URL = "https://api.testnet.aptoslabs.com/keyless/prover/v0";

/** A transport that always answers with the given failure. */
function failingClient(response: Partial<ClientResponse<any>>) {
  return {
    provider: async <Req, Res>(_request: ClientRequest<Req>): Promise<ClientResponse<Res>> =>
      ({
        status: 500,
        statusText: "Internal Server Error",
        data: { message: "internal error" },
        headers: {},
        config: {},
        request: {},
        ...response,
      }) as ClientResponse<Res>,
  };
}

async function captureError(
  apiType: AptosApiType,
  url: string,
  requestOpts: Partial<Parameters<typeof aptosRequest>[0]>,
  response: Partial<ClientResponse<any>> = {},
): Promise<AptosApiError> {
  const config = new AptosConfig({
    network: Network.TESTNET,
    fullnode: NODE_URL,
    pepper: PEPPER_URL,
    prover: PROVER_URL,
    client: failingClient(response),
  });
  const error = await aptosRequest<{}, any>({ url, method: "GET", ...requestOpts }, config, apiType).catch((e) => e);
  expect(error).toBeInstanceOf(AptosApiError);
  return error;
}

/** Every way an error commonly ends up in a log or crash report. */
function renderings(error: AptosApiError): string[] {
  return [
    JSON.stringify(error),
    inspect(error, { depth: Infinity }),
    String(error),
    error.message,
    error.stack ?? "",
    JSON.stringify(error.request),
  ];
}

function expectNoSecret(error: AptosApiError, secrets: string[]) {
  for (const rendering of renderings(error)) {
    for (const secret of secrets) {
      expect(rendering).not.toContain(secret);
    }
  }
}

describe("AptosApiError redaction", () => {
  it("does not expose the fullnode API key", async () => {
    const error = await captureError(
      AptosApiType.FULLNODE,
      NODE_URL,
      { path: "accounts/0x1", overrides: { API_KEY: "aptoslabs_SECRET_API_KEY" } },
      { status: 404, statusText: "Not Found", data: { message: "Account not found", error_code: "account_not_found" } },
    );

    expectNoSecret(error, ["SECRET_API_KEY"]);
    expect(error.request.overrides?.API_KEY).toBe("[REDACTED]");
  });

  it("does not expose auth tokens or credential headers, and keeps other request details", async () => {
    const error = await captureError(AptosApiType.FAUCET, NODE_URL, {
      method: "POST",
      path: "fund",
      params: { amount: 100 },
      body: { address: "0x1" },
      originMethod: "fundAccount",
      overrides: {
        AUTH_TOKEN: "SECRET_AUTH_TOKEN",
        WITH_CREDENTIALS: true,
        HEADERS: {
          Authorization: "Bearer SECRET_HEADER_AUTH",
          "Proxy-Authorization": "Basic SECRET_PROXY",
          cookie: "session=SECRET_COOKIE",
          "X-API-KEY": "SECRET_X_API_KEY",
          "x-custom": "visible",
        },
      },
    });

    expectNoSecret(error, [
      "SECRET_AUTH_TOKEN",
      "SECRET_HEADER_AUTH",
      "SECRET_PROXY",
      "SECRET_COOKIE",
      "SECRET_X_API_KEY",
    ]);
    expect(error.request).toEqual({
      url: NODE_URL,
      method: "POST",
      path: "fund",
      params: { amount: 100 },
      body: { address: "0x1" },
      originMethod: "fundAccount",
      overrides: {
        AUTH_TOKEN: "[REDACTED]",
        WITH_CREDENTIALS: true,
        HEADERS: {
          Authorization: "[REDACTED]",
          "Proxy-Authorization": "[REDACTED]",
          cookie: "[REDACTED]",
          "X-API-KEY": "[REDACTED]",
          "x-custom": "visible",
        },
      },
    });
  });

  it.each([
    ["pepper", AptosApiType.PEPPER, PEPPER_URL, "fetch"],
    ["prover", AptosApiType.PROVER, PROVER_URL, "prove"],
  ])("does not expose the %s request body", async (_label, apiType, url, path) => {
    const error = await captureError(
      apiType,
      url,
      {
        method: "POST",
        path,
        body: {
          jwt_b64: "SECRET_JWT",
          epk: "0x00",
          exp_date_secs: 1,
          epk_blinder: "SECRET_BLINDER",
          uid_key: "sub",
          pepper: "SECRET_PEPPER",
        },
        overrides: { API_KEY: "SECRET_API_KEY" },
      },
      { status: 400, statusText: "Bad Request", data: { message: "bad", error_code: "bad_request" } },
    );

    expectNoSecret(error, ["SECRET_JWT", "SECRET_BLINDER", "SECRET_PEPPER", "SECRET_API_KEY"]);
    expect(error.request.body).toBeUndefined();
    expect(error.request.method).toBe("POST");
    expect(error.request.url).toBe(url);
    expect(error.request.path).toBe(path);
  });

  it("does not mutate the caller's request", async () => {
    const overrides = { API_KEY: "SECRET_API_KEY", HEADERS: { Authorization: "Bearer SECRET" } };
    const body = { jwt_b64: "SECRET_JWT" };
    await captureError(AptosApiType.PEPPER, PEPPER_URL, { method: "POST", path: "fetch", body, overrides });

    expect(overrides).toEqual({ API_KEY: "SECRET_API_KEY", HEADERS: { Authorization: "Bearer SECRET" } });
    expect(body).toEqual({ jwt_b64: "SECRET_JWT" });
  });

  it("redacts the request on an error from the archival retry", async () => {
    const archivalUrl = "https://api.testnet.aptoslabs.com/archive/v1";
    const config = new AptosConfig({
      network: Network.TESTNET,
      fullnode: NODE_URL,
      client: {
        provider: async <Req, Res>(request: ClientRequest<Req>): Promise<ClientResponse<Res>> =>
          (request.url.startsWith(NODE_URL)
            ? {
                status: 410,
                statusText: "Gone",
                data: { message: "pruned", error_code: "block_pruned", archival_endpoint: archivalUrl },
                headers: {},
              }
            : {
                status: 404,
                statusText: "Not Found",
                data: { message: "missing" },
                headers: {},
              }) as ClientResponse<Res>,
      },
    });

    const error = await aptosRequest<{}, any>(
      { url: NODE_URL, method: "GET", path: "blocks/by_height/1", overrides: { API_KEY: "SECRET_API_KEY" } },
      config,
      AptosApiType.FULLNODE,
    ).catch((e) => e);

    expect(error).toBeInstanceOf(AptosApiError);
    expect(error.url).toBe(`${archivalUrl}/blocks/by_height/1`);
    expectNoSecret(error, ["SECRET_API_KEY"]);
  });
});
