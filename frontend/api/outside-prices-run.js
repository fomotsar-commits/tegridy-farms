// GET /api/outside-prices-run: Vercel's cron only (Authorization: Bearer CRON_SECRET). One
// paced Jupiter loop over every listed token, one run at a time, stored for every visitor's
// GET /api/outside-prices. Its own function for the loop's time (vercel.json maxDuration 90).
import { handleOutsidePricesRun } from "./_lib/outside-prices.js";

export default async function handler(req, res, deps) {
  return handleOutsidePricesRun(req, res, deps);
}
