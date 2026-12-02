import { useLocation, useNavigate } from 'react-router-dom';

/**
 * A press on the tab already lit (island answer forty §6 D): it goes nowhere new, but takes back a change still
 * on its way, the page on screen being held while the next one's code arrives (PageSuspense.tsx). The address
 * on screen, replaced: no new history entry, and the page does not move (useNewPageKey keys on the path).
 */
export function useStayHere(): () => void {
  const navigate = useNavigate();
  const { pathname, search, hash } = useLocation();
  return () => navigate(`${pathname}${search}${hash}`, { replace: true });
}
