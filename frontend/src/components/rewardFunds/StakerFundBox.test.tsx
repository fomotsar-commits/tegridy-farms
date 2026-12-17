// "Send rewards to stakers" (owner, 2026-12-17): the public staker fund on every Solana staking
// card. Its address is the fund's, whole, in the copy button and in the QR (read back by a QR
// reader, not by trusting the component); a pool's own accounts never stand in for it; and only
// Solana cards carry it.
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

  it("says where the page's own coin goes, where the rest go, and that the venue takes no cut", () => {
    expect(stakerFundLine(bySymbol('BAYLA').mint)).toBe('BAYLA sent here goes to BAYLA stakers, and so do most other coins. The venue takes no cut.');
    expect(stakerFundLine(bySymbol('BOBO').mint)).toBe('BOBO sent here goes to BOBO stakers; most other coins go to BAYLA stakers. The venue takes no cut.');
    expect(stakerFundLine(bySymbol('btrumpet').mint)).toBe('btrumpet sent here goes to btrumpet stakers; most other coins go to BAYLA stakers. The venue takes no cut.');
    expect(stakerFundLine('')).toBe('Coins sent here go to stakers, most to BAYLA stakers. The venue takes no cut.');
  });

  it('shows the whole address, copies exactly it, links to /rewards, and its QR reads back as it', async () => {
    const writeText = vi.fn(async () => {});
    Object.assign(navigator, { clipboard: { writeText } });
    render(
      <MemoryRouter>
        <StakerFundBox mint={bySymbol('SOY').mint} />
      </MemoryRouter>,
    );
    const box = screen.getByRole('region', { name: 'Send rewards to stakers' });
    expect(within(box).getByRole('heading', { level: 3 }).textContent).toBe('Send rewards to stakers');
    expect(within(box).getByTestId('staker-fund-address').textContent).toBe(FUND);
    fireEvent.click(within(box).getByRole('button', { name: "Copy the staker fund's address" }));
    await vi.waitFor(() => expect(writeText).toHaveBeenCalledWith(FUND));
    expect(within(box).getByRole('link', { name: /How it.s paid out/ }).getAttribute('href')).toBe('/rewards');
    const qr = within(box).getByRole('img', { name: "QR code of the staker fund's address" }) as unknown as SVGSVGElement;
    expect(readQr(qr)).toBe(FUND);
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
      if (l.notify) {
        expect(text).not.toContain(l.notify.rewardVault);
        expect(text).not.toContain(l.notify.treasuryAccount);
      }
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

  it('the box: the ladder card (every Solana room and Call to Arms) and the Streamflow card, nothing on EVM', () => {
    expect(importers('StakerFundBox')).toEqual(['components/bungalow/LighthousePoolLive.tsx', 'components/bungalow/SolanaLadderPoolLive.tsx']);
  });

  it('the QR: the box and the /rewards page', () => {
    expect(importers('FundQr')).toEqual(['components/rewardFunds/StakerFundBox.tsx', 'pages/RewardFundsPage.tsx']);
  });
});
