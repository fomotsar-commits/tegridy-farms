import { render } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { FillWord } from './FillWord';

describe('a word that fills', () => {
  it('is one text node at any level, so it reads as the word', () => {
    for (const level of [null, 0, 0.4, 1, 7]) {
      const { container, unmount } = render(<h1><FillWord text="Stake BAYLA." level={level} /></h1>);
      expect(container.querySelector('h1')!.textContent).toBe('Stake BAYLA.');
      unmount();
    }
  });
  it('stands whole when nothing was read: never drawn empty for a failed read', () => {
    for (const level of [null, Number.NaN]) {
      const { container, unmount } = render(<FillWord text="SOY" level={level} />);
      expect(container.querySelector('.fillw')).toBeNull();
      unmount();
    }
    const { container } = render(<FillWord text="SOY" level={0} />);
    expect(container.querySelector('.fillw')!.getAttribute('data-fill')).toBe('empty');
  });
  it('stops at full', () => {
    const { container } = render(<FillWord text="SOY" level={3.2} />);
    const w = container.querySelector<HTMLElement>('.fillw')!;
    expect(w.getAttribute('data-fill')).toBe('full');
    expect(w.style.getPropertyValue('--fill')).toBe('1');
  });
});
