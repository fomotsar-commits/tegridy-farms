import { isRoomDoor } from '../navConfig';
import { readSheet } from '../sheet';

/**
 * The addresses where the team's vault is read as the page loads (AppLayout), before the Add sheet's
 * line asks for it: a room, the pools, and any page with the sheet up. The line is then there when
 * the sheet is drawn, not after it (the independent read, 2026-12-11). Any other page reads nothing:
 * a `sheet` the app would not open is not a sheet (CodeRabbit, 2026-12-11).
 * Here, not in vaultQueue.ts, so the app's first chunk does not carry the reader.
 */
export function readsVaultEarly(pathname: string, search: string): boolean {
  return isRoomDoor(pathname) || /^\/pools(\/|$)/.test(pathname) || readSheet(search) !== null;
}
