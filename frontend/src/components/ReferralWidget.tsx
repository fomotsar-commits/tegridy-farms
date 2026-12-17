import { useState, useRef, useEffect } from 'react';
import { m } from 'framer-motion';
import { isAddress } from 'viem';
import { toFixedCut } from '../lib/formatting';
import { usePublicClient } from 'wagmi';
import { ArtImg } from './ArtImg';
import { Tell } from './ui/Tell';
import { SITE_URL, SITE_HOST, CHAIN_ID } from '../lib/constants';
import { safeGetItem } from '../lib/storage';

// F92: same sessionStorage-free key HomePage stashes a captured ?ref= under, so
// attribution survives navigation (arrive via ref link → click Buy → connect on
// /swap). Kept as a literal string (no shared primitive) on both ends.
const REF_STORAGE_KEY = 'tegridy_ref';

// F46: tegridy.farm is unregistered (DNS-level fail), so every shared referral
// link/tweet dead-ended. Point at the canonical live origin. SITE_URL has no
// scheme-less host for the truncated display, so derive it once here.
// SITE_HOST now lives in constants.ts, derived from SITE_URL — this file used to
// re-declare the same expression, which is one more place to miss on a host move.

interface ReferralWidgetProps {
  address: string;
  referredCount: number;
  referralEarned: number;
  referralPending: number;
  referralPendingBig?: bigint;
  hasReferrer?: boolean;
  /** `referrerOf` did not land, so `hasReferrer` false is not "no referrer".
   *  Optional: absent preserves today's behaviour for callers with nothing to say. */
  referrerUnread?: boolean;
  referrer?: string | null;
  onClaim?: () => void;
  onSetReferrer?: (addr: `0x${string}`) => void;
  isPending?: boolean;
  isConfirming?: boolean;
}

function shorten(addr: string) {
  return `${addr.slice(0, 6)}...${addr.slice(-4)}`;
}

export function ReferralWidget({
  address,
  referredCount,
  referralEarned,
  referralPending,
  referralPendingBig,
  hasReferrer,
  referrerUnread = false,
  referrer,
  onClaim,
  onSetReferrer,
  isPending,
  isConfirming,
}: ReferralWidgetProps) {
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [refInput, setRefInput] = useState('');
  const [refFromUrl, setRefFromUrl] = useState<string | null>(null);
  // R037: EOA verification — a contract address as referrer would either
  // revert on rewardOf reads or quietly capture rewards a wallet can't claim.
  // We probe getCode() before letting the user link, and surface a warning.
  const [refIsContract, setRefIsContract] = useState(false);
  const [refChecking, setRefChecking] = useState(false);
  const publicClient = usePublicClient({ chainId: CHAIN_ID });
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (timerRef.current) clearTimeout(timerRef.current);
    };
  }, []);

  // Detect ?ref=<addr> on mount — prefill the set-referrer input if the user
  // arrived via a referral link and hasn't yet linked a referrer on-chain.
  useEffect(() => {
    if (hasReferrer) return;
    try {
      const params = new URLSearchParams(window.location.search);
      // F92: fall back to the captured ?ref= stash when this route's URL carries
      // none (the visitor arrived on Home, navigated, then connected here). The
      // hasReferrer guard above still wins — never overrides an on-chain referrer.
      const ref = params.get('ref') ?? safeGetItem(REF_STORAGE_KEY);
      if (ref && isAddress(ref) && ref.toLowerCase() !== address.toLowerCase()) {
        setRefInput(ref);
        setRefFromUrl(ref);
      }
    } catch {
      // window.location/storage may be unavailable in SSR/test; non-critical.
    }
  }, [hasReferrer, address]);

  const referralLink = `${SITE_URL}/?ref=${encodeURIComponent(address)}`;
  // HONESTY 2026-07-24: the old copy promised the JOINER "bonus rewards".
  // ReferralSplitter pays the REFERRER only (a cut of the referred user's swap
  // fees) — the joiner gets nothing extra. Do not re-add a joiner-side promise.
  const tweetText = encodeURIComponent(
    "I'm farming on @JungleBayAC \u{1F33F} join me with my referral link"
  );
  const tweetUrl = `https://twitter.com/intent/tweet?text=${tweetText}&url=${encodeURIComponent(referralLink)}`;

  const handleCopy = async (key: string) => {
    try {
      await navigator.clipboard.writeText(referralLink);
    } catch {
      const el = document.createElement('textarea');
      el.value = referralLink;
      Object.assign(el.style, { position: 'fixed', left: '-9999px', opacity: '0' });
      document.body.appendChild(el);
      el.select();
      document.execCommand('copy');
      document.body.removeChild(el);
    }
    setCopiedKey(key);
    if (timerRef.current) clearTimeout(timerRef.current);
    timerRef.current = setTimeout(() => setCopiedKey(null), 2000);
  };

  const truncatedLink = `${SITE_HOST}/?ref=${address.slice(0, 6)}...${address.slice(-4)}`;
  const txBusy = !!isPending || !!isConfirming;
  const hasPending = (referralPendingBig ?? 0n) > 0n || referralPending > 0;
  const refInputValid = isAddress(refInput) && refInput.toLowerCase() !== address.toLowerCase();

  // R037: re-check getCode() whenever the typed referrer becomes a valid
  // distinct address. A non-empty bytecode means a contract — referral
  // payouts to a contract may be unrecoverable, so we surface a warning.
  useEffect(() => {
    if (!refInputValid || !publicClient) {
      setRefIsContract(false);
      setRefChecking(false);
      return;
    }
    let cancelled = false;
    setRefChecking(true);
    publicClient.getCode({ address: refInput as `0x${string}` })
      .then((code) => {
        if (cancelled) return;
        // viem returns undefined or '0x' for EOAs; anything else is bytecode.
        const isContract = !!code && code !== '0x';
        setRefIsContract(isContract);
      })
      .catch(() => {
        if (cancelled) return;
        setRefIsContract(false);
      })
      .finally(() => {
        if (!cancelled) setRefChecking(false);
      });
    return () => { cancelled = true; };
  }, [refInputValid, refInput, publicClient]);

  const handleSetReferrer = () => {
    if (!onSetReferrer || !refInputValid || refIsContract) return;
    onSetReferrer(refInput as `0x${string}`);
  };

  return (
    <m.div
      className="relative overflow-hidden rounded-xl glass-card-animated mb-6"
      style={{ border: '1px solid var(--color-purple-75)' }}
      initial={{ opacity: 0, y: 10 }}
      animate={{ opacity: 1, y: 0 }}
      // FX: the card paints its own art, so the pointer's light goes over it (styles/fx.css
      // [data-fx-surface]); the art settles into frame as the card comes into view (fx-dashboard.css).
      data-fx-surface=""
      data-fx-dashboard-land="" data-fx-reveal=""
    >
      <div className="absolute inset-0">
        <ArtImg pageId="referral-widget" idx={0} alt="" loading="lazy" className="w-full h-full object-cover" />
      </div>
      <div className="relative z-10 p-5">
        <h3 className="text-white text-[15px] font-medium mb-4">Referral Program</h3>

        {/* Referral Link */}
        <div className="mb-5">
          <p className="text-white text-[11px] uppercase tracking-wider label-pill mb-2">Your Referral Link</p>
          <div className="flex items-center gap-2">
            <div className="flex-1 min-w-0 bg-black/40 hover:bg-black/60 rounded-lg px-3 py-2.5 border border-white/20 transition-colors">
              <p className="text-white text-[13px] truncate font-mono">{truncatedLink}</p>
            </div>
            <button
              onClick={() => handleCopy('compact')}
              aria-label="Copy referral link"
              className="flex-shrink-0 btn-primary px-4 py-2.5 text-[12px] min-w-[72px]"
            >
              {copiedKey === 'compact' ? 'Copied!' : 'Copy'}
            </button>
          </div>
        </div>

        {/* HONESTY 2026-07-24: ReferralSplitter only credits a referrer whose own
            stake qualifies — surface the requirement instead of implying anyone
            who shares a link earns. */}
        <p className="text-white/50 text-[11px] mb-4">
          Earn a share of referrals&rsquo; swap fees while holding at least 1,000 TOWELI staking power (boost counts).
        </p>

        {/* Stats */}
        <div className="fx-stagger grid grid-cols-3 gap-3 mb-5">
          <div className="bg-black/40 hover:bg-black/60 rounded-lg p-3 text-center transition-colors">
            <p className="text-white text-[10px] uppercase tracking-wider label-pill mb-1">Referrals</p>
            <p className="stat-value text-[18px] text-white">{referredCount}</p>
          </div>
          <div className="bg-black/40 hover:bg-black/60 rounded-lg p-3 text-center transition-colors">
            <p className="text-white text-[10px] uppercase tracking-wider label-pill mb-1">Earned</p>
            <p className="stat-value text-[18px] text-success">{toFixedCut(referralEarned ?? 0, 4)}</p>
            <p className="text-white text-[9px]">ETH</p>
          </div>
          <div className="bg-black/40 hover:bg-black/60 rounded-lg p-3 text-center transition-colors">
            <p className="text-white text-[10px] uppercase tracking-wider label-pill mb-1">Pending</p>
            <p className="stat-value text-[18px] text-white">{toFixedCut(referralPending ?? 0, 4)}</p>
            <p className="text-white text-[9px]">ETH</p>
          </div>
        </div>

        {/* Claim Pending ETH */}
        {hasPending && onClaim && (
          <div
            className="rounded-lg p-4 mb-5 flex items-center justify-between flex-wrap gap-2"
            style={{ background: 'rgba(16,185,129,0.08)', border: '1px solid rgba(16,185,129,0.22)' }}
          >
            <div>
              <p className="text-emerald-400/70 text-[10px] uppercase tracking-wider mb-0.5">Pending Referral ETH</p>
              <p className="stat-value text-[16px] text-emerald-400">{(referralPending ?? 0).toFixed(6)} ETH</p>
            </div>
            <button
              onClick={onClaim}
              disabled={txBusy}
              className="btn-primary px-5 py-2.5 text-[12px] disabled:opacity-60"
            >
              {isPending ? 'Confirm in Wallet…' : isConfirming ? 'Claiming…' : 'Claim ETH'}
            </button>
          </div>
        )}

        {/* Referred By / Set Referrer */}
        {onSetReferrer && (
          referrerUnread ? (
            /* Neither branch below is true yet: we do not know whether this
               wallet has a referrer. Showing the form would invite a
               setReferrer that reverts AlreadyReferred with the gas spent —
               the hook refuses that write, but a form you cannot submit is a
               worse answer than a sentence saying why. */
            <div className="rounded-lg p-3 mb-5" style={{ background: 'rgba(255,211,124,0.08)', border: '1px solid rgba(255,211,124,0.3)' }}>
              <Tell tone="warn" short="Referrer not read: linking held back">
                Could not read whether you already have a referrer — linking is held back until that answer lands.
              </Tell>
            </div>
          ) : hasReferrer && referrer ? (
            <div className="rounded-lg p-3 mb-5 flex items-center justify-between flex-wrap gap-2"
              style={{ background: 'rgba(139,92,246,0.08)', border: '1px solid rgba(139,92,246,0.22)' }}>
              <p className="text-[12px] text-white/75">
                Referred by <span className="font-mono text-purple-300">{shorten(referrer)}</span>
              </p>
            </div>
          ) : (
            <div className="mb-5">
              <p className="text-white text-[11px] uppercase tracking-wider label-pill mb-2">
                {refFromUrl ? 'Link your referrer' : 'Were you referred?'}
              </p>
              {refFromUrl && (
                <p className="text-[11px] text-purple-300 mb-2">
                  You arrived with a referral link. Link <span className="font-mono">{shorten(refFromUrl)}</span> to credit them on your future rewards.
                </p>
              )}
              <div className="flex items-center gap-2">
                <input
                  type="text"
                  value={refInput}
                  onChange={(e) => setRefInput(e.target.value.trim())}
                  placeholder="0xReferrerAddress"
                  aria-label="Referrer address"
                  className="flex-1 bg-black/40 border border-white/20 rounded-lg px-3 py-2.5 text-white text-[13px] font-mono focus:border-purple-500 outline-none transition-colors"
                />
                <button
                  onClick={handleSetReferrer}
                  disabled={!refInputValid || refIsContract || refChecking || txBusy}
                  className="flex-shrink-0 btn-primary px-4 py-2.5 text-[12px] disabled:opacity-40"
                >
                  {isPending ? 'Confirm…' : isConfirming ? 'Linking…' : 'Link'}
                </button>
              </div>
              {refInput && !refInputValid && (
                <p className="text-[11px] text-warning mt-1">Enter a valid address (not your own).</p>
              )}
              {refInputValid && refChecking && (
                <p className="text-[11px] text-white/55 mt-1">Verifying address...</p>
              )}
              {refInputValid && !refChecking && refIsContract && (
                <div role="alert" className="mt-1">
                  <Tell tone="bad" short="A contract, not a wallet: may forfeit rewards">
                    Referrer must be an EOA (wallet), not a contract. Linking a contract may forfeit rewards.
                  </Tell>
                </div>
              )}
            </div>
          )
        )}

        {/* Share */}
        <div>
          <p className="text-white text-[11px] uppercase tracking-wider label-pill mb-2">Share</p>
          <div className="flex items-center gap-2">
            <a
              href={tweetUrl}
              target="_blank"
              rel="noopener noreferrer"
              aria-label="Tweet referral link (opens in new tab)"
              data-fx-magnet=""
              data-fx-sheen=""
              className="flex items-center gap-2 bg-black/40 hover:bg-black/60 border border-white/20 rounded-lg px-4 py-2.5 text-white hover:text-white text-[12px] transition-colors"
            >
              <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor">
                <path d="M18.244 2.25h3.308l-7.227 8.26 8.502 11.24H16.17l-5.214-6.817L4.99 21.75H1.68l7.73-8.835L1.254 2.25H8.08l4.713 6.231zm-1.161 17.52h1.833L7.084 4.126H5.117z" />
              </svg>
              Tweet
            </a>
            <button
              onClick={() => handleCopy('full')}
              aria-label="Copy referral link"
              data-fx-sheen=""
              className="flex items-center gap-2 bg-black/40 hover:bg-black/60 border border-white/20 rounded-lg px-4 py-2.5 text-white hover:text-white text-[12px] transition-colors"
            >
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                <path d="M10 13a5 5 0 007.54.54l3-3a5 5 0 00-7.07-7.07l-1.72 1.71" />
                <path d="M14 11a5 5 0 00-7.54-.54l-3 3a5 5 0 007.07 7.07l1.71-1.71" />
              </svg>
              {copiedKey === 'full' ? 'Copied!' : 'Copy Link'}
            </button>
          </div>
        </div>
      </div>
    </m.div>
  );
}
