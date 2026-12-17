// The price robot's heartbeat (roadmap item 13). POST: the live robot's signed report, once a
// minute. GET: the last one kept, for the scheduled monitor that sends the Telegram alerts.
// Everything it checks and why lives in _lib/keeperHeartbeat.js; this file only wires the store
// and the settings in. Its own function (api/SERVERLESS_BUDGET.md): a server-to-server surface
// with no browser caller, so it sits apart from the catchall's origin gate.

import { createKeeperHeartbeatHandler, upstashStore } from "./_lib/keeperHeartbeat.js";

export default async function handler(req, res) {
  const store = await upstashStore(process.env);
  return createKeeperHeartbeatHandler({ store, env: process.env })(req, res);
}
