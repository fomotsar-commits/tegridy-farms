// GET /api/outside-prices: every listed pool's outside price, answered from the stored copy
// of the list (_lib/outside-prices-store.js). It prices nothing: the loop runs on Vercel's
// cron, in api/outside-prices-run.js.
import { handleOutsidePrices } from "./_lib/outside-prices-store.js";

export default async function handler(req, res, deps) {
  return handleOutsidePrices(req, res, deps);
}
