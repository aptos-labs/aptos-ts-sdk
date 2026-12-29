# Gas station
Example Gas station node server accepting user signed transactions (including post-quantum ML-DSA-44 and SLH-DSA-SHA2-128s authenticators via `@aptos-labs/ts-sdk/ml-dsa-44` and `@aptos-labs/ts-sdk/slh-dsa-sha2-128s`),
signing with fee payer and submitting to Aptos Blockchain.

### Build project
```bash
pnpm run build
```

### Start Server
```bash
pnpm start-server
```

### Start Client
```bash
pnpm start-client
```
