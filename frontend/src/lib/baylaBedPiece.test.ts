import { describe, it, expect, beforeEach } from 'vitest';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { arrivalVoice, loaderIdentity } from './arrival';
import { pageArt } from './artConfig';
import { SURFACES } from './artSurfaces';
import { BAYLA_ART, BUNGALOW_STORAGE_KEY, bungalowArtContext } from './bungalows';

// The CoppyBoyz ape-in-bed piece. The Jungle Bay curator asked for it out of BAYLA's room
// (2026-11-26) and the owner took it out of her intro film too (2026-11-28). It is known here by
// its BYTES, not by a name, so a renamed or re-dropped copy is caught as well: both copies in her
// pool today (bayla-08.jpg and 7B6AC336-….jpg) are this one file.
const BED_SHA256 = '6d05571fa5376166b8e9324b05df1134347843170b13b18a7a68d9cd814eef4e';

const PUBLIC = resolve(__dirname, '../../public');
const hashes = new Map<string, string>();
function fileSha256(src: string): string {
  let h = hashes.get(src);
  if (!h) {
    h = createHash('sha256').update(readFileSync(resolve(PUBLIC, `.${src}`))).digest('hex');
    hashes.set(src, h);
  }
  return h;
}

describe("the ape-in-bed piece stays out of BAYLA's room", () => {
  beforeEach(() => {
    localStorage.clear();
    localStorage.setItem(BUNGALOW_STORAGE_KEY, 'bayla');
    window.history.replaceState(null, '', '/bayla');
  });

  it('is still in her pool, so the two checks below have something to catch', () => {
    const copies = BAYLA_ART.filter((a) => fileSha256(a.src) === BED_SHA256).map((a) => a.id);
    expect(copies.length, 'no pool file has the bed piece’s bytes: update BED_SHA256 or drop this file').toBeGreaterThan(0);
  });

  it('is in none of the pictures her intro film can show', () => {
    expect(arrivalVoice()).not.toBe('toweli');
    const film = loaderIdentity().gallery;
    expect(film && film.length, 'her room plays the venue film, whose set is her pool').toBeGreaterThan(0);
    expect(film!.filter((p) => fileSha256(p.src) === BED_SHA256).map((p) => p.src)).toEqual([]);
  });

  it('is on none of her room’s art spots', () => {
    const inRoom = SURFACES.filter((s) => bungalowArtContext(s.pageId)?.id === 'bayla');
    expect(inRoom.length, 'the Bayla room must be active for this check').toBeGreaterThan(500);
    const hits = inRoom
      .filter((s) => fileSha256(pageArt(s.pageId, s.idx).src) === BED_SHA256)
      .map((s) => `${s.pageId}:${s.idx}`);
    expect(hits, 'pin these spots in bungalowArtOverrides.ts (her pool grew or a pin moved)').toEqual([]);
  });
});
