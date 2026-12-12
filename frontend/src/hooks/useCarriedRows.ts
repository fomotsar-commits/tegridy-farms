import { useCallback, useState } from 'react';

/**
 * A list of cards per wallet, where a card with a step still on its way stays through a wallet
 * switch until that step is answered. Without this the card left with the switch, and its wait
 * and its notices with it. The card calls `carry(key, row)` while its step is out and
 * `carry(key, null)` once it is answered; `shown` is the list plus the cards it carries.
 */
export function useCarriedRows<T>(rows: readonly T[], keyOf: (row: T) => string): { shown: T[]; carry: (key: string, row: T | null) => void } {
  const [carried, setCarried] = useState<ReadonlyMap<string, T>>(() => new Map());
  const carry = useCallback((key: string, row: T | null) => {
    setCarried((now) => {
      if (row === null ? !now.has(key) : now.get(key) === row) return now;
      const next = new Map(now);
      if (row === null) next.delete(key);
      else next.set(key, row);
      return next;
    });
  }, []);
  const listed = new Set(rows.map(keyOf));
  return { shown: [...rows, ...[...carried].filter(([key]) => !listed.has(key)).map(([, row]) => row)], carry };
}
