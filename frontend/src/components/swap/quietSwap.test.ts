import { describe, expect, it } from 'vitest';
import { OWN_ROUTE_COPY } from '../../lib/solana/swap/ownPoolRoute';
import { SPLIT_ROUTE_COPY } from '../../lib/solana/swap/splitCopy';
import { quietEnding } from './quietSwap';

const built = (message: string) => quietEnding({ status: 'not-sent', stage: 'build', message });

describe('the endings one line can say', () => {
  it('a split that no longer pays more than one route is a route change: the form comes back and shows the route that does', () => {
    expect(built(SPLIT_ROUTE_COPY.noLongerBetter)).toEqual({ kind: 'route-changed', message: SPLIT_ROUTE_COPY.noLongerBetter });
    expect(built(OWN_ROUTE_COPY.routeMoved)).toEqual({ kind: 'route-changed', message: OWN_ROUTE_COPY.routeMoved });
  });

  it("Jupiter's part not prepared holds the screen: it has a reason to read", () => {
    expect(built(SPLIT_ROUTE_COPY.jupiterUnasked)).toBeNull();
  });
});
