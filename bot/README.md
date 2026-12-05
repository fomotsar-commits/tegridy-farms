# bot/

The venue's Telegram bot: alerts in Telegram, for a wallet its owner has linked from the site's
`/alerts` page. **It is complete and deployed nowhere.** Turning it on is the operator's choice
of hosting, two environment variables and one migration ([`DEPLOY.md`](DEPLOY.md)).

**It holds no key.** A chat is bound to a wallet by that wallet signing in the web app, and
anything that would move value comes back to the user as a link they open and sign themselves.
`frontend/api/__tests__/bot-noncustodial.test.js` fails the build if a change makes this service
able to produce a signature. Read [`SESSION_KEYS.md`](SESSION_KEYS.md) before proposing in-chat
trading.

| Piece | Where |
|---|---|
| Every reply the bot can produce | `src/commands.js` |
| Telegram transport (long polling) | `src/telegram.js` |
| Calls to the venue, HMAC-signed | `src/venueClient.js` |
| Indexed reads | `src/indexerClient.js` |
| Telegram id to `chat_ref` digest | `src/chatRef.js` |
| Seed-phrase and key tripwire | `src/secretGuard.js` |

## Run

Node 24, and no npm dependencies.

```bash
npm run preflight   # reports what is configured and what is missing, then exits
npm start
```

The unit tests sit beside each file (`src/*.test.js`).
