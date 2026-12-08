// GET /api/vault-queue: every proposal the team's vault has queued, decoded, with its countdown,
// and the four Solana programs it holds, read from chain once for everyone and kept at the edge
// (roadmap item 20). Read only; see _lib/vault-queue.js.
import { handleVaultQueue } from "./_lib/vault-queue.js";

export default async function handler(req, res, deps) {
  return handleVaultQueue(req, res, deps);
}
