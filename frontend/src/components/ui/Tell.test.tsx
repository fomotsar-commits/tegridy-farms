// The site's two short forms. With its drop-down closed, a line still says its fact and a number still
// reads as it was passed; the whole of both is one press away and always in the page.
import { describe, expect, it } from 'vitest';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { Stat, StatGrid, Tell } from './Tell';
import { expectTold, figure } from '../../test/tell';

const WHOLE = 'USDC’s issuer (Circle) can freeze any USDC account, including a pool’s own.';

describe('Tell', () => {
  it('closed: the few words are in view and the whole sentence is in the page, folded; one press shows it', () => {
    render(<Tell testId="line" tone="warn" short="Circle can freeze a pool’s USDC">{WHOLE}</Tell>);
    const tell = expectTold(document.body, 'Circle can freeze a pool’s USDC', WHOLE);
    expect(tell).toBe(screen.getByTestId('line'));
    expect(tell).toHaveAttribute('data-tone', 'warn');
    fireEvent.click(screen.getByText('Circle can freeze a pool’s USDC'));
    expect(screen.getByText(WHOLE)).toBeVisible();
    // The few words stay: opening it never takes the warning away.
    expect(screen.getByText('Circle can freeze a pool’s USDC')).toBeVisible();
  });

  it('with nothing more to say it is the line alone: no drop-down that opens on nothing', () => {
    for (const nothing of [undefined, null, false] as const) {
      const view = render(<Tell testId="line" tone="bad" short="Not sent">{nothing}</Tell>);
      expect(screen.getByText('Not sent')).toBeVisible();
      expect(screen.getByTestId('line')).toHaveAttribute('data-tone', 'bad');
      expect(view.container.querySelector('details')).toBeNull();
      view.unmount();
    }
  });

  it('keeps the id a button is described by, and the mark a review sorts its lines by, folded or not', () => {
    for (const more of [WHOLE, undefined]) {
      const view = render(
        <>
          <Tell id="why" line="fee" short="No priority fee">{more}</Tell>
          <button type="button" aria-describedby="why">Review</button>
        </>,
      );
      expect(document.getElementById('why')).toHaveAttribute('data-review-line', 'fee');
      expect(screen.getByRole('button', { name: 'Review' })).toHaveAccessibleDescription(more ? `No priority fee ${WHOLE}` : 'No priority fee');
      view.unmount();
    }
  });
});

describe('Stat', () => {
  it('a number that was not read says so, as it was passed: never 0, never blank', () => {
    const { container } = render(<Stat label="To open" value="not read"><p>The fee tier was not read.</p></Stat>);
    expect(figure(container, 'To open')).toBe('not read');
    expect(container).not.toHaveTextContent('0');
    expect(container.querySelector('.fig-meter')).toBeNull();
  });

  it('a number reads with its unit, and what it means is one press away', () => {
    const { container } = render(
      <StatGrid testId="figures">
        <Stat label="LPs earn" value="0.84%" unit="of a trade"><p>Paid into the pool.</p></Stat>
        <Stat label="Your share" value={0} unit="%" />
      </StatGrid>,
    );
    expect(figure(container, 'LPs earn')).toBe('0.84% of a trade');
    expect(screen.getByText('Paid into the pool.')).not.toBeVisible();
    fireEvent.click(screen.getByText('LPs earn'));
    expect(screen.getByText('Paid into the pool.')).toBeVisible();
    // A true 0 is a figure like any other, and one with nothing to explain has no drop-down.
    expect(figure(container, 'Your share')).toBe('0 %');
    expect(screen.getByText('Your share').closest('details')).toBeNull();
  });

  it('a press that goes with the number is outside the drop-down’s own press', () => {
    render(<Stat testId="need" label="Needs" value="0.2" unit="SOL" action={<button type="button">Copy</button>}><p>For the fees.</p></Stat>);
    const copy = within(screen.getByTestId('need')).getByRole('button', { name: 'Copy' });
    expect(copy.closest('summary')).toBeNull();
    expect(copy.closest('details')).toBeNull();
    expect(copy).toBeVisible();
  });

  it('draws how much of a need is met, held between none and all, and draws nothing when that is not known', () => {
    for (const [meter, drawn] of [[0.25, '0.25'], [0, '0'], [7, '1'], [-2, '0'], [null, null], [undefined, null]] as const) {
      const { container, unmount } = render(<Stat label="Needs" value="0.2" meter={meter} />);
      expect(container.querySelector<HTMLElement>('.fig-meter')?.style.getPropertyValue('--m') ?? null).toBe(drawn);
      unmount();
    }
  });
});
