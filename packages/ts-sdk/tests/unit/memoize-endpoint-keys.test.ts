// Copyright © Aptos Foundation
// SPDX-License-Identifier: Apache-2.0

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  Account,
  Aptos,
  AptosConfig,
  Network,
  generateTransactionPayload,
  Hex,
  parseTypeTag,
} from "../../src/index.js";
import { clearMemoizeCache, endpointCacheKey } from "../../src/utils/memoize.js";
import { AptosApiType } from "../../src/utils/const.js";

/**
 * The memoize cache is process-wide. These tests check that cached data is keyed on the endpoint it
 * came from, so two configs talking to different nodes never see each other's ledger info, chain id,
 * gas price or module ABIs.
 */

const MODULE_ADDR = "0x000000000000000000000000000000000000000000000000000000000000cafe";

type FakeNode = { chainId: number; gasEstimate: number; moduleName: string; paramType: string };

function makeConfig(settings: Record<string, unknown>, node: FakeNode) {
  const requests: string[] = [];
  const config = new AptosConfig({
    ...settings,
    client: {
      provider: async (req: any) => {
        requests.push(req.url);
        const url: string = req.url;
        let data: any;
        if (/\/v1\/?$/.test(url)) {
          data = {
            chain_id: node.chainId,
            epoch: "1",
            ledger_version: "10",
            oldest_ledger_version: "0",
            ledger_timestamp: "0",
            node_role: "full_node",
            oldest_block_height: "0",
            block_height: "1",
          };
        } else if (url.includes("/module/")) {
          data = {
            bytecode: "0x",
            abi: {
              address: MODULE_ADDR,
              name: node.moduleName,
              friends: [],
              structs: [],
              exposed_functions: [
                {
                  name: "f",
                  visibility: "public",
                  is_entry: true,
                  is_view: false,
                  generic_type_params: [],
                  params: ["&signer", node.paramType],
                  return: [],
                },
              ],
            },
          };
        } else if (url.includes("estimate_gas_price")) {
          data = { gas_estimate: node.gasEstimate };
        } else {
          return { status: 404, statusText: "Not Found", headers: {}, data: {}, config: {}, request: {} } as any;
        }
        return { status: 200, statusText: "OK", headers: {}, data, config: {}, request: {} } as any;
      },
    },
  } as any);
  return { config, aptos: new Aptos(config), requests };
}

const nodeA: FakeNode = { chainId: 11, gasEstimate: 100, moduleName: "module_a", paramType: "u64" };
const nodeB: FakeNode = { chainId: 22, gasEstimate: 200, moduleName: "module_b", paramType: "u8" };

describe("memoize cache keys are scoped to the endpoint", () => {
  beforeEach(() => clearMemoizeCache());
  afterEach(() => clearMemoizeCache());

  it("two CUSTOM configs with different fullnode URLs get their own ledger info", async () => {
    const a = makeConfig({ network: Network.CUSTOM, fullnode: "https://node-a.example/v1" }, nodeA);
    const b = makeConfig({ network: Network.CUSTOM, fullnode: "https://node-b.example/v1" }, nodeB);

    expect((await a.aptos.getLedgerInfo()).chain_id).toBe(11);
    expect((await b.aptos.getLedgerInfo()).chain_id).toBe(22);
    expect(await a.aptos.getChainId()).toBe(11);
    expect(await b.aptos.getChainId()).toBe(22);
  });

  it("a transaction built for node B uses node B's chain id even if node A was queried first", async () => {
    const a = makeConfig({ network: Network.CUSTOM, fullnode: "https://node-a.example/v1" }, nodeA);
    const b = makeConfig({ network: Network.CUSTOM, fullnode: "https://node-b.example/v1" }, nodeB);
    await a.aptos.getLedgerInfo();

    const tx = await b.aptos.transaction.build.simple({
      sender: Account.generate().accountAddress,
      data: {
        function: "0x1::aptos_account::transfer",
        functionArguments: ["0x2", 1],
        abi: { typeParameters: [], parameters: [parseTypeTag("address"), parseTypeTag("u64")] },
      },
      options: { accountSequenceNumber: 0, gasUnitPrice: 100, maxGasAmount: 1000 },
    });
    expect(tx.rawTransaction.chain_id.chainId).toBe(22);
  });

  it("the same config still hits the cache", async () => {
    const a = makeConfig({ network: Network.CUSTOM, fullnode: "https://node-a.example/v1" }, nodeA);
    await a.aptos.getLedgerInfo();
    await a.aptos.getLedgerInfo();
    await a.aptos.getGasPriceEstimation();
    await a.aptos.getGasPriceEstimation();
    await a.aptos.getAccountModule({ accountAddress: MODULE_ADDR, moduleName: "m" });
    await a.aptos.getAccountModule({ accountAddress: MODULE_ADDR, moduleName: "m" });
    expect(a.requests).toHaveLength(3);
  });

  it("separate AptosConfig instances pointing at the same URL share the cache", async () => {
    const a1 = makeConfig({ network: Network.CUSTOM, fullnode: "https://node-a.example/v1" }, nodeA);
    const a2 = makeConfig(
      { network: Network.CUSTOM, fullnode: "https://node-a.example/v1", clientConfig: { API_KEY: "other-key" } },
      nodeA,
    );
    await a1.aptos.getLedgerInfo();
    await a2.aptos.getLedgerInfo();
    expect(a1.requests).toHaveLength(1);
    expect(a2.requests).toHaveLength(0);
  });

  it("gas price estimates are not shared between nodes", async () => {
    const a = makeConfig({ network: Network.CUSTOM, fullnode: "https://node-a.example/v1" }, nodeA);
    const b = makeConfig({ network: Network.CUSTOM, fullnode: "https://node-b.example/v1" }, nodeB);
    expect((await a.aptos.getGasPriceEstimation()).gas_estimate).toBe(100);
    expect((await b.aptos.getGasPriceEstimation()).gas_estimate).toBe(200);
  });

  it("module ABIs are not shared between MAINNET and TESTNET", async () => {
    const m = makeConfig({ network: Network.MAINNET }, nodeA);
    const t = makeConfig({ network: Network.TESTNET }, nodeB);
    const args = { accountAddress: MODULE_ADDR, moduleName: "m" };
    expect((await m.aptos.getAccountModule(args)).abi!.name).toBe("module_a");
    expect((await t.aptos.getAccountModule(args)).abi!.name).toBe("module_b");
  });

  it("a fullnode override on a named network does not share entries with the default endpoint", async () => {
    const def = makeConfig({ network: Network.TESTNET }, nodeA);
    const custom = makeConfig({ network: Network.TESTNET, fullnode: "https://my-testnet-node.example/v1" }, nodeB);
    expect((await def.aptos.getLedgerInfo()).chain_id).toBe(11);
    expect((await custom.aptos.getLedgerInfo()).chain_id).toBe(22);
  });

  it("entry-function ABIs fetched while building a payload are scoped to the node", async () => {
    const a = makeConfig({ network: Network.CUSTOM, fullnode: "https://node-a.example/v1" }, nodeA);
    const b = makeConfig({ network: Network.CUSTOM, fullnode: "https://node-b.example/v1" }, nodeB);
    const fn = `${MODULE_ADDR}::m::f` as const;

    const pa: any = await generateTransactionPayload({ aptosConfig: a.config, function: fn, functionArguments: [7] });
    const pb: any = await generateTransactionPayload({ aptosConfig: b.config, function: fn, functionArguments: [7] });

    // Node A declares the parameter as u64, node B as u8.
    expect(Hex.fromHexInput(pa.entryFunction.args[0].bcsToBytes()).toString()).toBe("0x0700000000000000");
    expect(Hex.fromHexInput(pb.entryFunction.args[0].bcsToBytes()).toString()).toBe("0x07");
  });
});

describe("endpointCacheKey", () => {
  it("includes the resolved endpoint URL", () => {
    const a = new AptosConfig({ network: Network.CUSTOM, fullnode: "https://node-a.example/v1" });
    const b = new AptosConfig({ network: Network.CUSTOM, fullnode: "https://node-b.example/v1" });
    expect(endpointCacheKey("ledger-info", a)).not.toBe(endpointCacheKey("ledger-info", b));
    expect(endpointCacheKey("ledger-info", a)).toContain("https://node-a.example/v1");
  });

  it("is stable for equivalent configs and ignores the API key", () => {
    const a1 = new AptosConfig({ network: Network.MAINNET });
    const a2 = new AptosConfig({ network: Network.MAINNET, clientConfig: { API_KEY: "secret" } });
    expect(endpointCacheKey("coin-mapping", a1, ["0xa"])).toBe(endpointCacheKey("coin-mapping", a2, ["0xa"]));
    expect(endpointCacheKey("coin-mapping", a1, ["0xa"])).not.toContain("secret");
  });

  it("distinguishes networks, extra parts and API types", () => {
    const main = new AptosConfig({ network: Network.MAINNET });
    const test = new AptosConfig({ network: Network.TESTNET });
    expect(endpointCacheKey("module-abi", main, ["0x1", "m"])).not.toBe(
      endpointCacheKey("module-abi", test, ["0x1", "m"]),
    );
    expect(endpointCacheKey("module-abi", main, ["0x1", "m"])).not.toBe(
      endpointCacheKey("module-abi", main, ["0x1", "n"]),
    );
    // Parts containing the separator cannot collide with a different split.
    expect(endpointCacheKey("module-abi", main, ["a-b", "c"])).not.toBe(
      endpointCacheKey("module-abi", main, ["a", "b-c"]),
    );
    expect(endpointCacheKey("some-thing", main, [], AptosApiType.INDEXER)).not.toBe(
      endpointCacheKey("some-thing", main, [], AptosApiType.FULLNODE),
    );
  });
});
