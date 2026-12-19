import { describe, expect, it } from 'vitest';
import { render } from '@testing-library/react';
import { BeforeYouTrade } from './BeforeYouTrade';

const EM_DASH = /\u2014/;

describe('before you trade: the curve fee', () => {
  it('says a buy in the first minute pays the opening fee, not the plain fee', () => {
    const { container } = render(
      <BeforeYouTrade
        curveFeeBps={100n}
        creatorShareBps={5_000n}
        poolFeePpm={null}
        poolProtocolPpm={null}
        poolFundPpm={null}
        poolCreatorPpm={null}
        reserve={null}
      />,
    );
    const text = container.textContent ?? '';
    expect(text).toContain('Curve fee 1.00%, more on a buy in the first minute: 50.00% creator, 50.00% platform');
    expect(text).toContain(
      'On the curve every trade pays a 1.00% fee: 50.00% of it goes to the creator and 50.00% to the platform. A buy in the coin\'s first minute pays the opening fee instead: 50% of the buy at the first second, falling every second to 1.00% at 60 seconds, split the same way.',
    );
    expect(text).not.toMatch(EM_DASH);
  });
});
