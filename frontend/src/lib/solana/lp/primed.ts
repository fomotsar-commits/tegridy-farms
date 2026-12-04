/**
 * A read started before anyone asks for it (island answer forty §6 B, the add form's wait):
 * the room's Add sheet starts its pool's search while the venue is still being read, instead
 * of after. The first ask with the same key, within PRIMED_FOR_MS, takes that read; it is
 * taken ONCE, so every later ask (a re-read after an add, Read again) reads the chain anew.
 */
export const PRIMED_FOR_MS = 15_000;

export function primedOnce<T>(nowMs: () => number = Date.now) {
  let slot: { key: string; at: number; read: Promise<T> } | null = null;
  return {
    put(key: string, read: Promise<T>): void {
      // Never an unhandled rejection: whoever takes it sees the same answer.
      read.catch(() => undefined);
      slot = { key, at: nowMs(), read };
    },
    take(key: string): Promise<T> | null {
      if (!slot || slot.key !== key || nowMs() - slot.at >= PRIMED_FOR_MS) return null;
      const { read } = slot;
      slot = null;
      return read;
    },
  };
}
