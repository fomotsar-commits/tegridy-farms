# indexer/

The Ethereum event indexer: a [Ponder](https://ponder.sh) app that reads our contracts' events
on Ethereum mainnet into its database (Postgres in production) and serves them to the site over
GraphQL.

- **Where it runs:** Railway, behind an nginx service. The site reads it at `VITE_INDEXER_URL`.
  Where that variable is unset, the site's indexed views say "indexer unavailable"; they do not
  show empty data as if it were real.
- **What it holds:** read-only history. It holds no key and can move nothing.

| Piece | Where |
|---|---|
| Subscriptions, ABIs, start blocks | `ponder.config.ts` |
| Tables | `ponder.schema.ts` |
| Event handlers | `src/index.ts` |
| HTTP surface (GraphQL, CORS, query limits) | `src/api/index.ts` |

## Run

Node 24.

```bash
npm ci
npm run dev        # ponder dev, against the RPC named in .env.local
npm run codegen    # regenerate types after a schema or config change
```

Standing up an instance, its environment variables and its hosting are in
[`DEPLOY.md`](DEPLOY.md). The hosting account is the operator's.
