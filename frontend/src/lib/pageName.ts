// A page view is named by the shape of its address, one way for every page: "/", "/bayla",
// "/swap", "/earn/:id". Anything after the first segment is an id (a coin, a pool, a
// token) and is sent only as ":id". The Add or Buy sheet over a page is named by its
// address too, "/bayla?sheet=buy"; nothing else of the query string is kept.
// A name is at most 24 characters: no route is longer, and every address is (32 and up).

const SEGMENT = /^[a-z0-9-]{1,24}$/;
const SHEETS = ['add', 'buy', 'vwap'] as const;
export type SheetView = (typeof SHEETS)[number];

/** "/" for the home page, "/<first segment>", or "/<first segment>/:id"; "/:other" for a first segment no route could have. */
export function pageNameOf(pathname: string): string {
  const parts = pathname.split('/').filter(Boolean);
  if (parts.length === 0) return '/';
  const first = parts[0]!.toLowerCase();
  if (!SEGMENT.test(first)) return '/:other';
  return parts.length === 1 ? `/${first}` : `/${first}/:id`;
}

/** The sheet the address opens (lib/sheet.ts `?sheet=`), or null. */
export function sheetViewOf(search: string): SheetView | null {
  const v = new URLSearchParams(search).get('sheet');
  return SHEETS.find((s) => s === v) ?? null;
}
