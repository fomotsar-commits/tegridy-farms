import { within } from '@testing-library/react';
import { expect } from 'vitest';

// What a person reads with every drop-down closed (components/ui/Tell.tsx). A test that checks a
// warning or a number only by the panel's whole text passes with the fact folded away or gone from
// view; these two ask for the line in view first, then for its whole words one press away.

/**
 * A folded line: `short` stands in view with its drop-down closed, and `whole` is in that same
 * drop-down. Returns the drop-down, for what else it holds.
 */
export function expectTold(scope: HTMLElement, short: string | RegExp, whole: string | RegExp): HTMLElement {
  const line = within(scope).getByText(short, { selector: '.tell-short' });
  expect(line).toBeVisible();
  const tell = line.closest<HTMLElement>('.tell')!;
  expect(tell).not.toHaveAttribute('open');
  const full = tell.querySelector<HTMLElement>(':scope > .tell-full');
  expect(full, `"${line.textContent}" has no drop-down`).not.toBeNull();
  expect(full!).not.toBeVisible();
  expect(full!).toHaveTextContent(whole);
  return tell;
}

/** A number in view (`Stat`), as it reads with its drop-down closed: "~0.2058 SOL". */
export function figure(scope: HTMLElement, label: string): string {
  const name = within(scope).getByText(label, { selector: '.fig-label' });
  expect(name).toBeVisible();
  const value = name.parentElement!.querySelector<HTMLElement>('.fig-value')!;
  expect(value).toBeVisible();
  return value.textContent ?? '';
}

/**
 * Every folded line of a block, whole and in order, after checking each one warns with its drop-down
 * closed: a short line of its own in view, in the warning tone.
 */
export function toldWarnings(scope: HTMLElement): string[] {
  return Array.from(scope.querySelectorAll<HTMLElement>('.tell')).map((tell) => {
    expect(tell).toHaveAttribute('data-tone', 'warn');
    const short = tell.querySelector<HTMLElement>('.tell-short')!;
    expect(short).toBeVisible();
    expect(short.textContent?.trim()).not.toBe('');
    return (tell.querySelector('.tell-full') ?? short).textContent ?? '';
  });
}
