/** The sheet's zones, left to right. scripts/render-pools-frame.mjs draws the same eight in /pools' first frame. */
const ZONES = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H'] as const;

/**
 * The zone ruler along a sheet's top edge (dwg.css `.dwg-ruler`): letters from data-z, no words. From 48rem.
 * FX (styles/fx-island.css): as the sheet appears a plotter's head runs A to H once in the sheet's ink,
 * each letter catching it as it passes. The class and the eight letters stay as they are
 * (PoolsFrame.test pins both against /pools' first frame): the hook is the data attribute.
 */
export function SheetRuler() {
  return (
    <div className="dwg-ruler" aria-hidden="true" data-fx-island-ruler="">
      {ZONES.map((z) => (
        <i key={z} data-z={z} />
      ))}
    </div>
  );
}
