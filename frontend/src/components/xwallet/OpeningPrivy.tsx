import { useEffect, useState } from 'react';
import { PRIVY_DIDNT_LOAD, PRIVY_START_LIMIT_MS } from '../../lib/xWalletExport';

/** The line for a Privy that didn't start: its code failed, it refused, or it never answered. */
export function PrivyDidntLoad() {
  return <p role="alert" className="text-[14px] text-amber-300">{PRIVY_DIDNT_LOAD}</p>;
}

/**
 * "Opening Privy…" while Privy's code loads or Privy starts. Privy's own start-up error
 * (no such app, refused, blocked) turns it into the reload line at once; a Privy that never
 * answers does, PRIVY_START_LIMIT_MS after this shows.
 */
export default function OpeningPrivy({ failed = false }: { failed?: boolean }) {
  const [late, setLate] = useState(false);
  useEffect(() => {
    const timer = window.setTimeout(() => setLate(true), PRIVY_START_LIMIT_MS);
    return () => window.clearTimeout(timer);
  }, []);
  if (failed || late) return <PrivyDidntLoad />;
  return <p role="status" className="text-[14px] text-white/70">Opening Privy…</p>;
}
