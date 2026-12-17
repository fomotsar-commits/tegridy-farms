import { Link } from 'react-router-dom';
import { ChainIcon } from '../ui/ChainIcon';
import { POOLS_SECTION } from '../../lib/navConfig';
import { VENUE_CHAINS, chainDestination, chainHref, type VenueChain } from '../../lib/sectionChains';

/**
 * Every network the venue has pools on, in one row on every pools page (owner, 2026-12-15: "other chains need
 * work their lps dont even show"). The strip's drop-down holds the same list behind a press; here it is in view,
 * so a visitor on Solana sees that Ethereum, Base and the rest have pools too. Links, so nothing here asks the
 * wallet anything: the page it opens says when the wallet is on another network.
 * A network whose pools are not open has no chip: the menu (navConfig.ts) has no page for it, so a link would be a 404.
 */
export function PoolNetworks({ active }: { active: VenueChain }) {
  const chips = VENUE_CHAINS.flatMap((c) => {
    const to = chainDestination(POOLS_SECTION.items, '/pools', c.id);
    return to ? [{ ...c, href: chainHref(to, c.id) }] : [];
  });
  return (
    <nav className="pool-nets" aria-label="Pools by network" data-testid="pool-networks">
      {chips.map((c) => (
        <Link key={c.id} to={c.href} className="pool-net" aria-current={c.id === active ? 'page' : undefined} data-network={c.id}>
          <ChainIcon chain={c.id} size={18} />
          {c.short}
        </Link>
      ))}
    </nav>
  );
}
