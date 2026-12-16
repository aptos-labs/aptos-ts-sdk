// Copyright © Aptos Foundation
// SPDX-License-Identifier: Apache-2.0

import { describe, expect, it } from "vitest";
import {
  getPageWithObfuscatedCursor,
  paginateWithCursor,
  paginateWithObfuscatedCursor,
} from "../../../src/client/get.js";
import { getModules, getModulesPage, getResources, getResourcesPage } from "../../../src/internal/account.js";
import { createMockClient, type MockClient } from "../../helpers/mockClient.js";

type Params = { start?: string; limit?: number; ledger_version?: number | string };

const TOTAL_ITEMS = 7;
const SERVER_PAGE_CAP = 2;

/**
 * Simulates a fullnode that holds TOTAL_ITEMS items and returns at most SERVER_PAGE_CAP per
 * request (regardless of the requested limit), with an opaque `x-aptos-cursor` header
 * pointing at the next page. The cursor is only honored when sent back as `start`.
 */
function serveCappedPages(mock: MockClient) {
  mock.setResponder((req) => {
    const params = (req.params ?? {}) as Params;
    const offset = params.start ? Number(params.start.replace("cursor-", "")) : 0;
    const pageSize = Math.min(SERVER_PAGE_CAP, params.limit ?? SERVER_PAGE_CAP);
    const end = Math.min(offset + pageSize, TOTAL_ITEMS);
    const data = Array.from({ length: end - offset }, (_, i) => ({ type: `0x1::m::R${offset + i}`, data: {} }));
    return {
      data,
      headers: end < TOTAL_ITEMS ? { "x-aptos-cursor": `cursor-${end}` } : {},
    };
  });
}

const types = (items: Array<{ type?: string }>) => items.map((r) => r.type);
const allTypes = Array.from({ length: TOTAL_ITEMS }, (_, i) => `0x1::m::R${i}`);

describe("paginateWithObfuscatedCursor", () => {
  it("sends the cursor as `start`, returns every item once, and forwards ledger_version on every page", async () => {
    const mock = createMockClient();
    serveCappedPages(mock);
    const params = { ledger_version: 123, limit: 999 };

    const rows = await paginateWithObfuscatedCursor<{}, Array<{ type: string }>>({
      aptosConfig: mock.config,
      originMethod: "test",
      path: "accounts/0x1/resources",
      params,
    });

    expect(types(rows)).toEqual(allTypes);
    expect(mock.requests).toHaveLength(4);
    const sent = mock.requests.map((r) => r.params as Params);
    expect(sent.map((p) => p.start)).toEqual([undefined, "cursor-2", "cursor-4", "cursor-6"]);
    for (const p of sent) {
      expect(p.ledger_version).toBe(123);
    }
    // Remaining limit is requested on each page.
    expect(sent.map((p) => p.limit)).toEqual([999, 997, 995, 993]);
    // Caller's params are not mutated.
    expect(params).toEqual({ ledger_version: 123, limit: 999 });
  });

  it("respects the total limit across pages", async () => {
    const mock = createMockClient();
    serveCappedPages(mock);

    const rows = await paginateWithObfuscatedCursor<{}, Array<{ type: string }>>({
      aptosConfig: mock.config,
      originMethod: "test",
      path: "accounts/0x1/resources",
      params: { limit: 5 },
    });

    expect(types(rows)).toEqual(allTypes.slice(0, 5));
    const sent = mock.requests.map((r) => r.params as Params);
    expect(sent.map((p) => p.start)).toEqual([undefined, "cursor-2", "cursor-4"]);
    expect(sent.map((p) => p.limit)).toEqual([5, 3, 1]);
  });

  it("never returns more than the limit even if a page overshoots", async () => {
    const mock = createMockClient();
    mock.setResponder(() => ({
      data: [{ type: "a" }, { type: "b" }, { type: "c" }],
      headers: { "x-aptos-cursor": "more" },
    }));

    const rows = await paginateWithObfuscatedCursor<{}, Array<{ type: string }>>({
      aptosConfig: mock.config,
      originMethod: "test",
      path: "accounts/0x1/resources",
      params: { limit: 2 },
    });

    expect(types(rows)).toEqual(["a", "b"]);
    expect(mock.requests).toHaveLength(1);
  });
});

describe("getPageWithObfuscatedCursor", () => {
  it("forwards ledger_version alongside cursor and limit, and drops undefined params", async () => {
    const mock = createMockClient();
    mock.enqueue({ data: [], headers: {} });

    await getPageWithObfuscatedCursor<{}, Array<{}>>({
      aptosConfig: mock.config,
      originMethod: "test",
      path: "accounts/0x1/resources",
      params: { cursor: "abc", limit: 10, ledger_version: 42, other: undefined },
    });

    expect(mock.requests[0]?.params).toEqual({ start: "abc", limit: 10, ledger_version: 42 });
  });
});

describe("account resource/module queries", () => {
  it.each([
    ["getResources", getResources],
    ["getModules", getModules],
  ] as const)("%s pages through every item at the requested ledger version", async (_name, fn) => {
    const mock = createMockClient();
    serveCappedPages(mock);

    const rows = await fn({ aptosConfig: mock.config, accountAddress: "0x1", options: { ledgerVersion: 77 } });

    expect(types(rows as Array<{ type?: string }>)).toEqual(allTypes);
    for (const req of mock.requests) {
      expect((req.params as Params).ledger_version).toBe(77);
    }
  });

  it("getResourcesPage forwards ledger_version and the cursor", async () => {
    const mock = createMockClient();
    serveCappedPages(mock);

    const { resources, cursor } = await getResourcesPage({
      aptosConfig: mock.config,
      accountAddress: "0x1",
      options: { ledgerVersion: 42, cursor: "cursor-2", limit: 2 },
    });

    expect(types(resources)).toEqual(["0x1::m::R2", "0x1::m::R3"]);
    expect(cursor).toBe("cursor-4");
    expect(mock.requests[0]?.params).toEqual({ ledger_version: 42, start: "cursor-2", limit: 2 });
  });

  it("getModulesPage forwards ledger_version", async () => {
    const mock = createMockClient();
    mock.enqueue({ data: [], headers: {} });

    await getModulesPage({ aptosConfig: mock.config, accountAddress: "0x1", options: { ledgerVersion: 42 } });

    expect(mock.requests[0]?.params).toEqual({ ledger_version: 42, limit: 100 });
  });
});

describe("paginateWithCursor", () => {
  it("forwards every param on each page without mutating the caller's params", async () => {
    const mock = createMockClient();
    serveCappedPages(mock);
    const params = { limit: 2, ledger_version: 9 };

    const rows = await paginateWithCursor<{}, Array<{ type: string }>>({
      aptosConfig: mock.config,
      originMethod: "test",
      path: "transactions",
      params,
    });

    expect(types(rows)).toEqual(allTypes);
    const sent = mock.requests.map((r) => r.params as Params);
    expect(sent.map((p) => p.start)).toEqual([undefined, "cursor-2", "cursor-4", "cursor-6"]);
    for (const p of sent) {
      expect(p.ledger_version).toBe(9);
    }
    expect(params).toEqual({ limit: 2, ledger_version: 9 });
  });

  it("handles limit <= 0, NaN limit, and empty x-aptos-cursor without looping or mis-slicing", async () => {
    const mock = createMockClient();
    expect(await getResources({ aptosConfig: mock.config, accountAddress: "0x1", options: { limit: 0 } })).toEqual([]);
    expect(await getResources({ aptosConfig: mock.config, accountAddress: "0x1", options: { limit: -1 } })).toEqual([]);
    expect(mock.requests).toHaveLength(0);

    // Empty x-aptos-cursor header terminates pagination instead of looping forever.
    mock.enqueue({ data: [{ type: "0x1::m::R0", data: {} }], headers: { "x-aptos-cursor": "" } });
    const rows = await getResources({
      aptosConfig: mock.config,
      accountAddress: "0x1",
      options: { limit: Number.NaN },
    });
    expect(types(rows)).toEqual(["0x1::m::R0"]);
    expect(mock.requests).toHaveLength(1);
    expect((mock.requests[0]?.params as Params | undefined)?.limit).toBeUndefined();
  });
});
