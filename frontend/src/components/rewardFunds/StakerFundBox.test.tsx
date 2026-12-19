// "Send rewards to BOBO stakers" (owner, 2026-12-17): the public staker fund on every Solana ladder
// card. Its address is the fund's, whole, in the copy button and in the QR (read back by a QR
// reader, not by trusting the component); the card's own coin is named by ticker and whole address
// and goes into that pool's rewards (2026-12-18); a pool's own accounts never stand in for the fund;
// and only Solana ladder cards carry it.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { decodeQR } from 'qr/decode.js';
import { FUNDS, LADDER_POOLS } from '../../lib/rewardFunds/constants.js';
import { StakerFundBox, stakerFundLine } from './StakerFundBox';

const FUND = 'DJzJnSdybNQEBmrKJC17zJ4RJ7rHbXoznyrxwrhwDHqk';
const bySymbol = (s: string) => LADDER_POOLS.find((l) => l.symbol === s)!;

/**
 * The QR's modules, rebuilt from what cuer drew: each cell is a rounded square whose path starts
 * at `M <column + 0.5>,<row + 0.1>` (cell 1, inset 0.1); the three finder squares are the
 * standard 7x7 marks cuer draws apart. Then a white border and 4 px a module, for the reader.
 */
function readQr(svg: SVGSVGElement): string {
  const n = Number(svg.getAttribute('viewBox')!.split(' ')[2]);
  const grid = Array.from({ length: n }, () => Array<boolean>(n).fill(false));
  const finder = (r0: number, c0: number) => {
    for (let r = 0; r < 7; r++) for (let c = 0; c < 7; c++) grid[r0 + r]![c0 + c] = r === 0 || r === 6 || c === 0 || c === 6 || (r >= 2 && r <= 4 && c >= 2 && c <= 4);
  };
  finder(0, 0);
  finder(0, n - 7);
  finder(n - 7, 0);
  const cells = [...svg.querySelectorAll('path')].map((p) => p.getAttribute('d') ?? '').sort((a, b) => b.length - a.length)[0]!;
  for (const m of cells.matchAll(/M ([\d.]+),([\d.]+)/g)) grid[Math.round(Number(m[2]) - 0.1)]![Math.round(Number(m[1]) - 0.5)] = true;
  const scale = 4;
  const border = 4;
  const side = (n + 2 * border) * scale;
  const data = new Uint8Array(side * side * 4).fill(255);
  for (let r = 0; r < n; r++)
    for (let c = 0; c < n; c++) {
      if (!grid[r]![c]) continue;
      for (let y = 0; y < scale; y++)
        for (let x = 0; x < scale; x++) {
          const i = (((r + border) * scale + y) * side + (c + border) * scale + x) * 4;
          data[i] = data[i + 1] = data[i + 2] = 0;
        }
    }
  return decodeQR({ width: side, height: side, data });
}

describe('the box', () => {
  it('is the staker fund: vault 1 of the team multisig', () => {
    expect(FUNDS.stakers.address).toBe(FUND);
  });

  it("says the page's own coin goes into this pool's rewards, where the rest go, and that the venue takes no cut", () => {
    expect(stakerFundLine(bySymbol('BAYLA').mint)).toBe('BAYLA sent here is added to this pool’s rewards each month, and most other coins go to BAYLA stakers too. The venue takes no cut.');
    for (const s of ['BOBO', 'SOY', 'BRAINLET', 'RIZZ', 'btrumpet', 'BIG BRAIN']) {
      expect(stakerFundLine(bySymbol(s).mint)).toBe(`${s} sent here is added to this pool’s rewards each month. Most other coins go to BAYLA stakers. The venue takes no cut.`);
    }
    expect(stakerFundLine('')).toBe('Coins sent here go to stakers, most to BAYLA stakers. The venue takes no cut.');
  });

  it('names its own coin in the heading, and by its whole address in view', () => {
    for (const l of LADDER_POOLS) {
      const { unmount } = render(
        <MemoryRouter>
          <StakerFundBox mint={l.mint} />
        </MemoryRouter>,
      );
      const box = screen.getByRole('region', { name: `Send rewards to ${l.symbol} stakers` });
      const coin = within(box).getByTestId('staker-fund-coin');
      expect(coin.textContent).toBe(`${l.symbol} is ${l.mint}. Any other coin called ${l.symbol} is a copy and pays no one.`);
      expect(coin.closest('details')).toBeNull();
      unmount();
    }
  });

  it('with no coin of its own, it names none', () => {
    render(
      <MemoryRouter>
        <StakerFundBox mint="" />
      </MemoryRouter>,
    );
    expect(screen.getByRole('region', { name: 'Send rewards to stakers' })).toBeTruthy();
    expect(screen.queryByTestId('staker-fund-coin')).toBeNull();
  });

  it('shows the whole address, copies exactly it, links to /rewards, and its QR reads back as it', async () => {
    const writeText = vi.fn(async () => {});
    Object.assign(navigator, { clipboard: { writeText } });
    render(
      <MemoryRouter>
        <StakerFundBox mint={bySymbol('SOY').mint} />
      </MemoryRouter>,
    );
    const box = screen.getByRole('region', { name: 'Send rewards to SOY stakers' });
    expect(within(box).getByRole('heading', { level: 3 }).textContent).toBe('Send rewards to SOY stakers');
    expect(within(box).getByTestId('staker-fund-address').textContent).toBe(FUND);
    fireEvent.click(within(box).getByRole('button', { name: "Copy the staker fund's address" }));
    await vi.waitFor(() => expect(writeText).toHaveBeenCalledWith(FUND));
    expect(within(box).getByRole('link', { name: /How it.s paid out/ }).getAttribute('href')).toBe('/rewards');
    const qr = within(box).getByRole('img', { name: "QR code of the staker fund's address" }) as unknown as SVGSVGElement;
    expect(readQr(qr)).toBe(FUND);
    // Why a pool's own coin can wait, in the fine print: too small, or over the 28% line.
    expect(within(box).getByText(/more than 28% a year: it waits until more is staked/).closest('details')).not.toBeNull();
    // The risk line where money goes in stays in view, outside Details.
    expect(within(box).getByText(/check every character before you send/).closest('details')).toBeNull();
  });

  it("never offers a pool's own reward or stake account", () => {
    const { container } = render(
      <MemoryRouter>
        <StakerFundBox mint={bySymbol('btrumpet').mint} />
      </MemoryRouter>,
    );
    const text = container.textContent ?? '';
    for (const l of LADDER_POOLS) {
      expect(text).not.toContain(l.pool);
      expect(text).not.toContain(l.notify.rewardVault);
      expect(text).not.toContain(l.notify.treasuryAccount);
    }
    expect(text).not.toContain('9pEpHZ2DYnH7eACJbZWZW6NYirAGJutzQcAVbFE3CVxi'); // btrumpet's stake vault
    expect([...container.querySelectorAll('[data-fund-qr]')].map((e) => e.getAttribute('data-fund-qr'))).toEqual([FUND]);
  });
});

describe('only Solana staking cards carry it', () => {
  const SRC = join(__dirname, '..', '..');
  const files = (dir: string): string[] =>
    readdirSync(dir).flatMap((f) => {
      const p = join(dir, f);
      return statSync(p).isDirectory() ? files(p) : /\.tsx?$/.test(f) && !/\.test\.tsx?$/.test(f) ? [p] : [];
    });
  const importers = (name: string) =>
    files(SRC)
      .filter((p) => new RegExp(`import \\{[^}]*\\b${name}\\b[^}]*\\} from '[^']*/${name === 'FundQr' ? 'FundQr' : 'StakerFundBox'}'`).test(readFileSync(p, 'utf-8')))
      .map((p) => relative(SRC, p).replace(/\\/g, '/'))
      .sort();

  // Not the Streamflow card (2026-12-18): an old pool closed to new stakes, which a gift to the fund never reaches.
  it('the box: the ladder card only (every Solana room and Call to Arms), nothing on EVM', () => {
    expect(importers('StakerFundBox')).toEqual(['components/bungalow/SolanaLadderPoolLive.tsx']);
  });

  it('the QR: the box and the /rewards page', () => {
    expect(importers('FundQr')).toEqual(['components/rewardFunds/StakerFundBox.tsx', 'pages/RewardFundsPage.tsx']);
  });
});
