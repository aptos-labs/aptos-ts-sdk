// Copyright © Aptos Foundation
// SPDX-License-Identifier: Apache-2.0

import { AccountAddress, Aptos, AptosConfig, Network } from "../../src/index.js";

describe("ANS owner address normalization", () => {
  const requests: any[] = [];
  const client = {
    provider: async (req: any) => {
      const ok = (data: any) => ({ status: 200, statusText: "OK", headers: {}, data, config: {}, request: {} });
      // The ANS grace period is read with a view function before querying the indexer
      if (req.url.includes("/module/config")) {
        return ok({
          bytecode: "0x",
          abi: {
            address: "0x867ed1f6bf916171b1de3ee92849b8978b7d1b9e0a8cc982a3d19d535dfd9c0c",
            name: "config",
            friends: [],
            structs: [],
            exposed_functions: [
              {
                name: "reregistration_grace_sec",
                visibility: "public",
                is_entry: false,
                is_view: true,
                generic_type_params: [],
                params: [],
                return: ["u64"],
              },
            ],
          },
        });
      }
      if (req.url.includes("/view")) return ok(["86400"]);
      requests.push(req);
      return ok({ data: { current_aptos_names: [], current_aptos_names_aggregate: { aggregate: { count: 0 } } } });
    },
  };
  const aptos = new Aptos(new AptosConfig({ network: Network.MAINNET, client: client as any }));
  const expected = `0x${"ab".repeat(32)}`;
  const lastOwnerFilter = () => requests.at(-1).body.variables.where_condition.owner_address._eq;

  const inputs: Array<[string, any]> = [
    ["an uppercase hex string", `0x${"AB".repeat(32)}`],
    ["a Uint8Array", AccountAddress.from(expected).toUint8Array()],
    ["an AccountAddress", AccountAddress.from(expected)],
  ];

  it.each(inputs)("getAccountNames normalizes %s", async (_label, accountAddress) => {
    await aptos.getAccountNames({ accountAddress });
    expect(lastOwnerFilter()).toEqual(expected);
  });

  it.each(inputs)("getAccountDomains normalizes %s", async (_label, accountAddress) => {
    await aptos.getAccountDomains({ accountAddress });
    expect(lastOwnerFilter()).toEqual(expected);
  });

  it.each(inputs)("getAccountSubdomains normalizes %s", async (_label, accountAddress) => {
    await aptos.getAccountSubdomains({ accountAddress });
    expect(lastOwnerFilter()).toEqual(expected);
  });

  it("pads short addresses to the long form stored by the indexer", async () => {
    await aptos.getAccountNames({ accountAddress: "0x1" });
    expect(lastOwnerFilter()).toEqual(AccountAddress.ONE.toStringLong());
  });
});
