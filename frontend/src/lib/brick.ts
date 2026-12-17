import { useEffect, useSyncExternalStore } from 'react';
import { lastAddAt, useLanded } from './landed';

/** A wallet's brick in one pool's floor (island answer forty): lit while it holds a share there, dark with none. */
export type Brick = 'lit' | 'dark';
type Reader = (owner: string, pool: string) => Promise<Brick>;

// The read carries the Solana code, so it loads only when a line first asks (this module is in the entry chunk).
const chainRead: Reader = (owner, pool) => import('./solana/lp/brickRead').then((m) => m.readBrick(owner, pool));
let reader: Reader = chainRead;

// One answer per wallet, pool, add landed and finished liquidity flow: a page asks once, and again after an add lands
// or any flow ends (a removal records no add). A read that failed stays failed for its key, so a line never re-asks in
// a loop: it says nothing of the brick (law 8).
const answers = new Map<string, Brick | 'reading' | 'unread'>();
let flows = 0;
const listeners = new Set<() => void>();
const announce = () => listeners.forEach((l) => l());
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};

function ask(key: string, owner: string, pool: string): void {
  if (answers.has(key)) return;
  answers.set(key, 'reading');
  reader(owner, pool).then(
    (b) => answers.set(key, b),
    () => answers.set(key, 'unread'),
  ).finally(announce);
}

/** `owner`'s brick in `pool`, once read; null while reading, when the read failed, or with no wallet or pool. */
export function useBrick(owner: string | null, pool: string | null): Brick | null {
  useLanded();
  const flow = useSyncExternalStore(subscribe, () => flows, () => 0);
  const key = owner && pool ? `${owner}|${pool}|${lastAddAt()}|${flow}` : null;
  const value = useSyncExternalStore(subscribe, () => (key ? answers.get(key) ?? null : null), () => null);
  useEffect(() => {
    if (key && owner && pool) ask(key, owner, pool);
  }, [key, owner, pool]);
  return value === 'lit' || value === 'dark' ? value : null;
}

/** A liquidity flow finished (an add, a removal, a claim, an opening: useLpWrites' `finished`): every brick is read again when next asked. */
export function forgetBricks(): void {
  flows += 1;
  answers.clear();
  announce();
}

/** Tests only: another reader, or null for the chain's. */
export function setBrickReaderForTests(r: Reader | null): void {
  reader = r ?? chainRead;
}

/** Tests only: no answer held. */
export function resetBricksForTests(): void {
  answers.clear();
  announce();
}
