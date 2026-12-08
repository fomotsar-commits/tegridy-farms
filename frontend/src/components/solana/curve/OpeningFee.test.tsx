import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import { OpeningFeeNow, OpeningFeeTerms, feeGoesTo, feePercent } from './OpeningFee';

const EM_DASH = /\u2014/;

describe('the opening fee, in words', () => {
  it('says a rate as a short percentage', () => {
    expect(feePercent(5_000n)).toBe('50%');
    expect(feePercent(2_550n)).toBe('25.5%');
    expect(feePercent(4_917n)).toBe('49.17%');
    expect(feePercent(182n)).toBe('1.82%');
    expect(feePercent(100n)).toBe('1%');
    expect(feePercent(10n)).toBe('0.1%');
  });

  it('says who gets the money, from the creator share the coin was created with', () => {
    expect(feeGoesTo(5_000n)).toBe("Half goes to the coin's creator, half to the venue.");
    expect(feeGoesTo(4_800n)).toBe("48% of it goes to the coin's creator, 52% to the venue.");
    expect(feeGoesTo(0n)).toBe('All of it goes to the venue.');
    expect(feeGoesTo(10_000n)).toBe("All of it goes to the coin's creator.");
  });

  it('before a launch: a heading, one line, and the details folded away', () => {
    const { container } = render(<OpeningFeeTerms tradeFeeBps={100n} creatorFeeShareBps={5_000n} />);
    expect(screen.getByText('Opening fee: 50%, falling to 1% in a minute')).toBeInTheDocument();
    expect(screen.getByTestId('opening-fee-terms')).toHaveTextContent(
      "Buys in a coin's first minute pay it, the creator's own opening buy included. Half goes to the coin's creator, half to the venue.",
    );
    expect(screen.getByText('How the opening fee works')).toBeInTheDocument();
    expect(container.textContent).toMatch(/Selling never pays it/);
    expect(container.textContent).not.toMatch(EM_DASH);
  });

  it('on a live coin: the rate now while it is above the trade fee, and nothing after', () => {
    const { container, rerender } = render(<OpeningFeeNow nowBps={4_917n} tradeFeeBps={100n} creatorFeeShareBps={5_000n} />);
    expect(screen.getByText('Opening fee: 49.17% right now')).toBeInTheDocument();
    expect(container.textContent).not.toMatch(EM_DASH);
    rerender(<OpeningFeeNow nowBps={100n} tradeFeeBps={100n} creatorFeeShareBps={5_000n} />);
    expect(screen.queryByTestId('opening-fee-now')).not.toBeInTheDocument();
  });
});
