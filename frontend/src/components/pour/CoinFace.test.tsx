import { describe, expect, it } from 'vitest';
import { fireEvent, render } from '@testing-library/react';
import { CoinDisc } from './CoinDisc';
import { PourTank } from './PourTank';

const img = (c: HTMLElement) => c.querySelector('img');

describe('a coin’s disc', () => {
  it('is its picture, sent without this page’s address', () => {
    const { container } = render(<CoinDisc symbol="SOY" logo="/tokens/coins/soy.webp" />);
    expect(img(container)).toHaveAttribute('src', '/tokens/coins/soy.webp');
    expect(img(container)).toHaveAttribute('referrerpolicy', 'no-referrer');
    expect(container).toHaveTextContent(/^$/);
  });

  it('is its letter when the picture does not load, and tries again when it is given another', () => {
    const { container, rerender } = render(<CoinDisc symbol="$brb" logo="https://wsrv.nl/?url=a" />);
    fireEvent.error(img(container)!);
    expect(img(container)).toBeNull();
    expect(container).toHaveTextContent(/^B$/);
    rerender(<CoinDisc symbol="SOY" logo="/tokens/coins/soy.webp" />);
    expect(img(container)).not.toBeNull();
  });

  it('never gives a copy of a known coin a picture: it would be the real one’s', () => {
    const { container } = render(<CoinDisc symbol="fake SOY" logo="https://wsrv.nl/?url=a" />);
    expect(img(container)).toBeNull();
    expect(container).toHaveTextContent(/^F$/);
  });

  it('is the same on the tank’s two taps', () => {
    const side = { level: 0, max: 1, canPour: false, amount: '' };
    const { container } = render(<PourTank a={{ ...side, symbol: 'SOL', logo: '/tokens/sol.svg' }} b={{ ...side, symbol: 'BAYLA', logo: 'https://wsrv.nl/?url=gone' }} gate="shut" testId="t" />);
    const [, second] = [...container.querySelectorAll('img')];
    expect(container.querySelectorAll('img')).toHaveLength(2);
    fireEvent.error(second!);
    expect(container.querySelectorAll('img')).toHaveLength(1);
    expect([...container.querySelectorAll('.pour-face')].map((f) => f.textContent)).toEqual(['', 'B']);
  });
});
