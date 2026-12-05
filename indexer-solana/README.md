# indexer-solana/

A small Node service, with no framework, written to run beside the Ethereum indexer against the
same Postgres. Everything it writes is prefixed `solana_`.

**Read this first: it follows the Meteora launch rail, which the venue retired on 2026-08-23.**
It tracks Meteora DBC pools (trades, and the partner fees claimed out of them), not the venue's
own pool program, range-pool program or lock ladder.

| Piece | Where |
|---|---|
| Environment to config, and the "not configured" answer | `src/config.js` |
| Solana JSON-RPC over fetch (no web3.js) | `src/rpc.js` |
| Transaction to facts, or an explicit refusal | `src/classify.js` |
| The walk back to the resume point | `src/pagination.js` |
| The tick, and the failure policy | `src/ingest.js` |
| Tables | `sql/`, applied by `npm run migrate` |

## Run

Node 24. Its one dependency is `pg`.

```bash
npm ci
npm run migrate
npm start
```

The unit tests sit beside each file (`src/*.test.js`). Hosting and the RPC key are the
operator's: [`DEPLOY.md`](DEPLOY.md).
