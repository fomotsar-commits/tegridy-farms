import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import { DrainTank } from './DrainTank';

const coins = { a: { symbol: 'SOL' }, b: { symbol: 'BAYLA' } };
const levels = () => ['a', 'b'].map((s) => Number(screen.getByTestId('t').getAttribute(`data-level-${s}`)));

describe('the tank that drains as you pick how much to take out', () => {
  it('stands full with nothing picked, falls by the part picked, and is empty at all of it', () => {
    const { rerender } = render(<DrainTank {...coins} out={0} testId="t" />);
    const [full] = levels();
    expect(full).toBeGreaterThan(0.8);
    rerender(<DrainTank {...coins} out={0.25} testId="t" />);
    expect(levels()).toEqual([expect.closeTo(full! * 0.75, 2), expect.closeTo(full! * 0.75, 2)]);
    rerender(<DrainTank {...coins} out={1} testId="t" />);
    expect(levels()).toEqual([0, 0]);
  });

  it('wears both coins, so each side says whose it is', () => {
    const { container } = render(<DrainTank a={{ symbol: 'SOL', logo: '/tokens/sol.svg' }} b={{ symbol: 'BAYLA', logo: '/tokens/coins/bayla.webp' }} out={0} testId="t" />);
    expect([...container.querySelectorAll('.coin-disc img')].map((i) => i.getAttribute('src'))).toEqual(['/tokens/sol.svg', '/tokens/coins/bayla.webp']);
  });

  it('is a picture only: nothing in it can be pressed or dragged', () => {
    render(<DrainTank {...coins} out={0.5} testId="t" />);
    expect(screen.queryAllByRole('button')).toHaveLength(0);
    expect(screen.queryAllByRole('slider')).toHaveLength(0);
  });
});
