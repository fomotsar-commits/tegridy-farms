import { lazy } from 'react';
import { SectionHost } from './SectionHost';
import { EARN_SECTION, earnRoute } from '../lib/navConfig';
import { EARN_PATH } from '../lib/earnRoutes';
import { farmPageCode, pageFrom } from './roomCode';

// Yield routing compares THIRD-PARTY staking and lending venues: the venue deploys nothing,
// every figure is read live from mainnet, and each route deposits straight into that
// protocol's own entry function (lib/yield/venues.ts). A venue that cannot be read says so.
const YieldPage = lazy(() => import('./YieldPage'));
// Copy trading reads the island tape (GeckoTerminal's trades for the resident pools), so it needs
// no key. No wallet carries a profit figure and nothing executes for you; a read that fails is
// named by the page's own ledger. (The trading competitions were deleted 2026-10-15.)
const CopyTradingPage = lazy(() => import('./CopyTradingPage'));
// Merchant checkout: the buyer sees the exact amount and asset before signing, both legs are
// signed in the buyer's wallet to the merchant, and the invoice is an EIP-712 document in the
// link's `#i=` fragment. `021_commerce.sql` gates only the short `?invoice=` form (503 until applied).
const CheckoutPage = lazy(() => import('./CheckoutPage'));
// The pools themselves: staking, locks, LP farming. The earn room's door waits on this same import, and once it
// is here the panel is drawn on the door's own render (roomCode.ts).
const FarmPage = pageFrom(farmPageCode);
// Borrowing against an NFT, and the NFT AMM.
const LendingPage = lazy(() => import('./LendingPage'));
// The two public reward funds anyone can add to, and the wallet's monthly claims (lib/rewardFunds).
const RewardFundsPage = lazy(() => import('./RewardFundsPage'));

/**
 * The Lock section as one page with tabs (the bar's word is Lock; the page is Earn). Each tab
 * keeps its own route, gate and disclosures: they share the visitor's job, not a contract or a
 * counterparty. A tab that is off is left out of the strip (RouteTabs.tsx).
 */
export default function EarnPage() {
  return (
    <SectionHost
      section={EARN_SECTION}
      idPrefix="earn"
      ariaLabel="Earn sections"
      // Staking opens the room's own pool, as the Lock word does (owner, 2026-10-15).
      tabTo={(to) => (to === EARN_PATH ? earnRoute() : to)}
      panels={{
        '/earn': FarmPage,
        '/nft-finance': LendingPage,
        '/rewards': RewardFundsPage,
        '/yield': YieldPage,
        '/copy-trading': CopyTradingPage,
        '/checkout': CheckoutPage,
      }}
    />
  );
}
