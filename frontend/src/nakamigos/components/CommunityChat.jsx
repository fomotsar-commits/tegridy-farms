import { useState, useEffect, useRef, useMemo, useCallback } from "react";
import { shortenAddress } from "../api";
import {
  CHAT_ENABLED,
  fetchMessages,
  sendMessage,
  toggleLike,
  toggleReaction,
  REACTION_EMOJIS,
  joinPresence,
  subscribeToMessages,
} from "../lib/supabase";

import { useActiveCollection } from "../contexts/CollectionContext";
import { IpfsImg } from "../../components/IpfsImg";
import { useSiweAuth } from "../hooks/useSiweAuth";
import DirectMessages from "./DirectMessages";
import { fxMorph } from "../../lib/fx";

const MAX_CHARS = 280;
const FEED_TABS = ["All", "Alpha", "Discussion"];

/* ── localStorage helpers (fallback when Supabase is off) ────────── */

function loadMessages(slug = "nakamigos") {
  try {
    const raw = localStorage.getItem(`${slug}_chat`);
    return raw ? JSON.parse(raw) : [];
  } catch {
    return [];
  }
}

function saveMessages(msgs, slug = "nakamigos") {
  try {
    localStorage.setItem(`${slug}_chat`, JSON.stringify(msgs));
  } catch {
    /* quota exceeded - silently fail */
  }
}

/* ── helpers ──────────────────────────────────────────────────────── */

function formatTimeAgo(ts) {
  const diff = Math.floor((Date.now() - ts) / 1000);
  if (diff < 0) return "just now";
  if (diff < 60) return `${diff}s ago`;
  if (diff < 3600) return `${Math.floor(diff / 60)}m ago`;
  if (diff < 86400) return `${Math.floor(diff / 3600)}h ago`;
  return `${Math.floor(diff / 86400)}d ago`;
}

function generateId() {
  if (typeof crypto !== 'undefined' && crypto.randomUUID) {
    return crypto.randomUUID().replace(/-/g, '');
  }
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
}

function detectTag(text) {
  if (/#alpha/i.test(text)) return "Alpha";
  if (/#discussion/i.test(text)) return "Discussion";
  return null;
}

/** Strip HTML tags and dangerous characters from user input. */
function sanitize(str) {
  // Use the browser's HTML parser to reliably strip all tags and decode entities.
  // DOMParser is safer than regex which can miss encoded/malformed tags.
  try {
    const doc = new DOMParser().parseFromString(str, "text/html");
    str = doc.body.textContent || "";
  } catch {
    // Fallback for when DOMParser is unavailable (SSR).
    //
    // Was `str.replace(/<[^>]*>?/g, "")`, which CodeQL flags HIGH as incomplete
    // multi-character sanitization (js/incomplete-multi-character-sanitization).
    //
    // HONEST NOTE ON THE OLD CODE: I could not construct an input that actually
    // defeats it. The usual bypass — `<scr<script>ipt>`, where one pass deletes the
    // inner tag and splices a new one out of the remains — does not work here,
    // because `[^>]*` is greedy and swallows the inner `<` along with it. So this is
    // a fix for a pattern CodeQL cannot prove safe, not for a demonstrated hole.
    //
    // It is still the better code, and worth taking either way: stripping the angle
    // brackets is complete BY CONSTRUCTION rather than by an argument about greedy
    // matching that a future edit could quietly invalidate. There is no second pass
    // to exploit, and no adversarial input that makes it quadratic the way a
    // loop-until-stable version would.
    str = str.replace(/[<>]/g, "");
  }
  // Collapse control chars. The control characters ARE the point here — this is
  // the sanitizer's last step, stripping bytes that would otherwise smuggle
  // terminal escapes or line-break spoofing into rendered chat. `no-control-regex`
  // flags the literal ranges; deleting them to satisfy the rule would remove the
  // sanitization, so the rule is disabled for this line specifically.
  // eslint-disable-next-line no-control-regex
  return str.replace(/[\x00-\x08\x0B\x0C\x0E-\x1F]/g, "");
}

// ═══ Chat Moderation ═══
const SPAM_COOLDOWN_MS = 5000; // 5s between messages
const BLOCKED_PATTERNS = [
  /\b(?:free\s*mint|airdrop\s*claim|connect\s*wallet\s*at)\b/i,
  /https?:\/\/[^\s]*(?:mint|claim|airdrop|metamask)[^\s]*/i,
];
const lastMessageTime = {};

function isSpam(text, author) {
  const now = Date.now();
  if (lastMessageTime[author] && (now - lastMessageTime[author]) < SPAM_COOLDOWN_MS) {
    return "slow-down";
  }
  for (const pattern of BLOCKED_PATTERNS) {
    if (pattern.test(text)) return "blocked-content";
  }
  return false;
}

/* ── styles ─────────────────────────────────────────────────────── */

const styles = {
  container: {
    display: "flex",
    flexDirection: "column",
    height: "100%",
    minHeight: 0,
    background: "var(--bg-card, rgba(20,20,30,0.85))",
    borderRadius: 8,
    border: "1px solid rgba(255,255,255,0.16)",
    overflow: "hidden",
  },
  header: {
    padding: "16px 20px 12px",
    borderBottom: "1px solid rgba(255,255,255,0.09)",
    fontFamily: "var(--heading)",
    fontSize: 13,
    color: "var(--gold)",
    letterSpacing: 1,
    flexShrink: 0,
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
  },
  modeIndicator: (live) => ({
    fontSize: 11,
    fontWeight: 700,
    letterSpacing: 0.5,
    padding: "3px 8px",
    borderRadius: 4,
    background: live ? "rgba(47,217,139,0.12)" : "var(--border)",
    color: live ? "var(--green)" : "var(--text-faint)",
    border: live
      ? "1px solid rgba(47,217,139,0.25)"
      : "1px solid rgba(255,255,255,0.08)",
    fontFamily: "inherit",
  }),
  filterRow: {
    display: "flex",
    gap: 6,
    padding: "10px 20px 6px",
    flexShrink: 0,
  },
  filterTab: (active) => ({
    padding: "5px 14px",
    borderRadius: 8,
    border: "1px solid " + (active ? "var(--gold)" : "rgba(255,255,255,0.16)"),
    background: active
      ? "linear-gradient(135deg, rgba(255,255,255,0.1), rgba(255,255,255,0.07))"
      : "transparent",
    color: active ? "var(--gold)" : "var(--text-faint)",
    fontSize: 12,
    fontWeight: 600,
    cursor: "pointer",
    transition: "all 0.2s",
    letterSpacing: 0.5,
  }),
  messageList: {
    flex: 1,
    overflowY: "auto",
    padding: "12px 16px",
    display: "flex",
    flexDirection: "column",
    gap: 10,
    /* scrollBehavior omitted — smooth scroll causes jank with rapid message arrival */
  },
  bubble: (isOwn) => ({
    maxWidth: "85%",
    alignSelf: isOwn ? "flex-end" : "flex-start",
    background: isOwn
      ? "linear-gradient(135deg, rgba(255,255,255,0.081), rgba(255,255,255,0.042))"
      : "var(--border)",
    border: isOwn
      ? "1px solid rgba(255,255,255,0.1)"
      : "1px solid var(--border)",
    borderRadius: isOwn ? "16px 16px 4px 16px" : "16px 16px 16px 4px",
    padding: "10px 14px",
    transition: "transform 0.15s, box-shadow 0.15s",
  }),
  authorRow: {
    display: "flex",
    alignItems: "center",
    gap: 8,
    marginBottom: 4,
  },
  authorName: {
    fontSize: 12,
    fontWeight: 700,
    color: "var(--gold)",
    letterSpacing: 0.3,
  },
  timestamp: {
    fontSize: 11,
    color: "var(--text-faint)",
  },
  tag: {
    fontSize: 11,
    fontWeight: 700,
    padding: "2px 7px",
    borderRadius: 4,
    letterSpacing: 0.5,
    textTransform: "uppercase",
  },
  messageText: {
    fontSize: 13,
    color: "var(--text)",
    lineHeight: 1.5,
    wordBreak: "break-word",
  },
  likeRow: {
    display: "flex",
    alignItems: "center",
    gap: 4,
    marginTop: 6,
  },
  likeBtn: (liked) => ({
    background: "none",
    border: "none",
    cursor: "pointer",
    fontSize: 14,
    color: liked ? "var(--red)" : "var(--text-faint)",
    transition: "color 0.2s, transform 0.15s",
    padding: "2px 4px",
    lineHeight: 1,
  }),
  likeCount: {
    fontSize: 12,
    color: "var(--text-faint)",
  },
  inputArea: {
    padding: "12px 16px 16px",
    borderTop: "1px solid rgba(255,255,255,0.09)",
    flexShrink: 0,
  },
  textarea: {
    width: "100%",
    minHeight: 56,
    maxHeight: 120,
    resize: "vertical",
    background: "var(--border)",
    border: "1px solid rgba(255,255,255,0.16)",
    borderRadius: 6,
    padding: "10px 14px",
    color: "var(--text)",
    fontSize: 13,
    lineHeight: 1.5,
    outline: "none",
    fontFamily: "inherit",
    boxSizing: "border-box",
    transition: "border-color 0.2s",
  },
  inputFooter: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    marginTop: 8,
  },
  charCount: (over) => ({
    fontSize: 12,
    color: over ? "var(--red)" : "var(--text-faint)",
    transition: "color 0.2s",
  }),
  sendBtn: (disabled) => ({
    padding: "8px 20px",
    borderRadius: 6,
    border: "none",
    background: disabled
      ? "rgba(255,255,255,0.054)"
      : "linear-gradient(135deg, #c6f432, #a08030)",
    color: disabled ? "var(--text-faint)" : "var(--bg)",
    fontWeight: 700,
    fontSize: 13,
    cursor: disabled ? "not-allowed" : "pointer",
    transition: "all 0.2s",
    letterSpacing: 0.5,
  }),
  connectPrompt: {
    textAlign: "center",
    padding: "16px 12px",
    color: "var(--text-muted)",
    fontSize: 13,
  },
  connectLink: {
    color: "var(--gold)",
    cursor: "pointer",
    textDecoration: "underline",
    background: "none",
    border: "none",
    fontSize: 13,
    fontWeight: 600,
  },
  empty: {
    textAlign: "center",
    padding: "40px 20px",
    color: "var(--text-faint)",
    fontSize: 13,
  },
  tokenBadge: {
    fontSize: 11,
    fontWeight: 700,
    color: "rgba(255,255,255,0.62)",
    background: "rgba(255,255,255,0.056)",
    padding: "2px 7px",
    borderRadius: 4,
    marginLeft: "auto",
  },
};

const tagColors = {
  Alpha: { bg: "rgba(47,217,139,0.12)", color: "var(--green)", border: "rgba(47,217,139,0.25)" },
  Discussion: { bg: "rgba(164,139,255,0.12)", color: "var(--purple)", border: "rgba(164,139,255,0.25)" },
};

/* ── component ──────────────────────────────────────────────────── */

/** Detect NFT references like #1234 and render as inline previews */
function renderMessageText(text, metadataBase, pixelated) {
  const parts = text.split(/(#\d{1,5})/g);
  return parts.map((part, i) => {
    const match = part.match(/^#(\d{1,5})$/);
    if (match) {
      const tokenId = match[1];
      return (
        <span key={i} style={{
          display: "inline-flex", alignItems: "center", gap: 3,
          background: "rgba(255,255,255,0.07)", borderRadius: 3,
          padding: "1px 6px", fontSize: 13, color: "var(--gold)",
          verticalAlign: "middle",
        }}>
          {metadataBase && <IpfsImg
            src={`${metadataBase}/${tokenId}.png`}
            alt={`#${tokenId}`}
            style={{ width: 16, height: 16, borderRadius: 3, imageRendering: pixelated ? "pixelated" : "auto" }}
            onExhausted={(img) => { img.style.display = "none"; }}
          />}
          #{tokenId}
        </span>
      );
    }
    // Highlight @mentions
    const mentionParts = part.split(/(@0x[a-fA-F0-9]{4,}|@\w+)/g);
    return mentionParts.map((mp, j) => {
      if (mp.startsWith("@")) {
        return <span key={`${i}-${j}`} style={{ color: "var(--naka-blue)", fontWeight: 600 }}>{mp}</span>;
      }
      return mp;
    });
  });
}

export default function CommunityChat({ tokenId, wallet, onConnect, addToast, holderTier, onOpenTrades, openDmsSignal = 0 }) {
  const collection = useActiveCollection();
  const [chatView, setChatView] = useState("room"); // room | dms

  const { signIn } = useSiweAuth();
  // Chat writes go through the SIWE proxy (lib/supabase.js); an unauthenticated
  // write throws err.needsAuth. Sign in, then retry the action once so a single
  // click → sign prompt → action completes. (F711/F713/F714 auth path — chat
  // had no sign-in affordance before, so every send/like/react silently failed.)
  const runAuthed = useCallback(async (action) => {
    try {
      return await action();
    } catch (err) {
      if (!err?.needsAuth) throw err;
      addToast?.("Sign in to chat — check your wallet to sign.", "info");
      try {
        await signIn();
      } catch {
        addToast?.("Sign-in is required to post in chat.", "info");
        return null;
      }
      try {
        return await action(); // retry once now that the cookie is set
      } catch (e2) {
        if (e2?.needsAuth) return null;
        throw e2;
      }
    }
  }, [signIn, addToast]);

  // Header envelope button (and any future deep link) lands directly on DMs
  useEffect(() => {
    if (openDmsSignal > 0) setChatView("dms");
  }, [openDmsSignal]);
  const [messages, setMessages] = useState(() =>
    CHAT_ENABLED ? [] : loadMessages(collection.slug)
  );
  const [loadFailed, setLoadFailed] = useState(false);
  const [text, setText] = useState("");
  const [onlineCount, setOnlineCount] = useState(0);
  const [pickerFor, setPickerFor] = useState(null); // message id with open reaction picker
  const [muted, setMuted] = useState(() => {
    try { return new Set(JSON.parse(localStorage.getItem("nakamigos_muted_wallets") || "[]")); }
    catch { return new Set(); }
  });
  const [feedFilter, setFeedFilter] = useState("All");
  const listRef = useRef(null);
  const isTokenMode = tokenId != null;

  /* ── Load initial messages (Supabase mode) ─────────────────────── */
  useEffect(() => {
    if (!CHAT_ENABLED) return;
    let cancelled = false;
    fetchMessages({ tokenId: isTokenMode ? tokenId : null, slug: collection.slug })
      .then((msgs) => {
        if (cancelled) return;
        // null = backend unreachable; [] = genuinely no messages
        if (msgs === null) {
          setLoadFailed(true);
        } else {
          setLoadFailed(false);
          setMessages(msgs);
        }
      })
      .catch(() => {
        if (!cancelled) setLoadFailed(true);
      });
    return () => {
      cancelled = true;
    };
  }, [tokenId, isTokenMode, collection.slug]);

  /* ── Real-time subscription (Supabase mode) ────────────────────── */
  useEffect(() => {
    if (!CHAT_ENABLED) return;

    const sub = subscribeToMessages((payload) => {
      if (payload.eventType === "INSERT" && payload.new) {
        setMessages((prev) => {
          // Avoid duplicates (e.g. we already added it optimistically)
          if (prev.some((m) => m.id === payload.new.id)) return prev;
          return [...prev, payload.new];
        });
      } else if (payload.eventType === "UPDATE" && payload.new) {
        setMessages((prev) =>
          prev.map((m) => (m.id === payload.new.id ? payload.new : m))
        );
      } else if (payload.eventType === "DELETE" && payload.old) {
        setMessages((prev) => prev.filter((m) => m.id !== payload.old.id));
      }
    }, { slug: collection.slug });

    return () => sub.unsubscribe();
  }, [collection.slug]);

  /* ── Presence: live online count for this room ─────────────────── */
  useEffect(() => {
    const handle = joinPresence(collection.slug, wallet, setOnlineCount);
    return () => handle.leave();
  }, [collection.slug, wallet]);

  /* ── Mute list (local, reversible via the footer) ──────────────── */
  const toggleMute = useCallback((author) => {
    setMuted((prev) => {
      const next = new Set(prev);
      const a = author.toLowerCase();
      if (next.has(a)) next.delete(a); else next.add(a);
      try { localStorage.setItem("nakamigos_muted_wallets", JSON.stringify([...next])); } catch { /* quota */ }
      return next;
    });
  }, []);

  /* ── Reactions: optimistic toggle + atomic RPC ──────────────────── */
  const handleReaction = useCallback(async (msgId, emoji) => {
    if (!wallet) { addToast?.("Connect wallet to react", "info"); return; }
    setPickerFor(null);
    const updated = await runAuthed(() => toggleReaction({ messageId: msgId, wallet, emoji, slug: collection.slug }));
    if (updated) {
      setMessages((prev) => prev.map((m) => (m.id === updated.id ? updated : m)));
    } else if (CHAT_ENABLED) {
      addToast?.("Reactions aren't enabled yet", "info");
    }
  }, [wallet, addToast, collection.slug, runAuthed]);

  /* ── Sync from localStorage on focus (local mode, other tabs) ─── */
  useEffect(() => {
    if (CHAT_ENABLED) return;
    setMessages(loadMessages(collection.slug));
    const onFocus = () => setMessages(loadMessages(collection.slug));
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [collection.slug]);

  /* ── Scroll to bottom when messages change (only if already near bottom) */
  useEffect(() => {
    const el = listRef.current;
    if (!el) return;
    // Only auto-scroll if user is within 80px of the bottom (not reading history)
    const isNearBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
    if (isNearBottom) {
      requestAnimationFrame(() => {
        el.scrollTop = el.scrollHeight;
      });
    }
  }, [messages]);

  /* ── Visible messages ──────────────────────────────────────────── */
  const visibleMessages = useMemo(() => {
    let list = messages;

    if (isTokenMode) {
      list = list.filter((m) => m.tokenId === tokenId);
    } else {
      list = [...list].sort((a, b) => a.timestamp - b.timestamp);
      if (feedFilter !== "All") {
        list = list.filter((m) => detectTag(m.text) === feedFilter);
      }
    }

    if (muted.size > 0) {
      list = list.filter((m) => !muted.has((m.author || "").toLowerCase()));
    }

    return list;
  }, [messages, tokenId, isTokenMode, feedFilter, muted]);

  // Render cap: realtime INSERTs grow the list unbounded over a long session,
  // and hundreds of message bubbles without virtualization jank mobile scroll.
  const MAX_RENDERED_MESSAGES = 200;
  const renderedMessages = visibleMessages.length > MAX_RENDERED_MESSAGES
    ? visibleMessages.slice(-MAX_RENDERED_MESSAGES)
    : visibleMessages;
  const hiddenCount = visibleMessages.length - renderedMessages.length;

  /* ── Send handler ──────────────────────────────────────────────── */
  const handleSend = useCallback(async () => {
    const trimmed = sanitize(text.trim());
    if (!trimmed || !wallet) return;
    if (trimmed.length > MAX_CHARS) return;

    // Moderation check
    const spamResult = isSpam(trimmed, wallet);
    if (spamResult === "slow-down") {
      if (addToast) addToast("Please wait a few seconds before sending another message", "warning");
      return;
    }
    if (spamResult === "blocked-content") {
      if (addToast) addToast("Message blocked — contains suspicious content", "error");
      return;
    }
    lastMessageTime[wallet] = Date.now();

    if (CHAT_ENABLED) {
      const msg = await runAuthed(() => sendMessage({
        author: wallet,
        text: trimmed,
        tokenId: isTokenMode ? tokenId : null,
        slug: collection.slug,
      }));
      if (msg) {
        // Optimistically add; realtime will deduplicate
        setMessages((prev) =>
          prev.some((m) => m.id === msg.id) ? prev : [...prev, msg]
        );
        setText("");
        if (addToast) addToast("Message sent!", "success");
      } else {
        if (addToast) addToast("Failed to send message. Please check your connection and try again.", "error");
      }
    } else {
      // localStorage fallback
      const msg = {
        id: generateId(),
        tokenId: isTokenMode ? tokenId : null,
        author: wallet,
        text: trimmed,
        timestamp: Date.now(),
        likes: [],
      };
      const next = [...messages, msg];
      setMessages(next);
      saveMessages(next, collection.slug);
      setText("");
      if (addToast) addToast("Message sent!", "success");
    }
  }, [text, wallet, tokenId, isTokenMode, messages, addToast, collection.slug, runAuthed]);

  /* ── Like handler ──────────────────────────────────────────────── */
  const handleLike = useCallback(
    async (msgId) => {
      if (!wallet) {
        if (addToast) addToast("Connect wallet to like messages", "info");
        return;
      }

      if (CHAT_ENABLED) {
        const updated = await runAuthed(() => toggleLike({ messageId: msgId, wallet, slug: collection.slug }));
        if (updated) {
          setMessages((prev) =>
            prev.map((m) => (m.id === updated.id ? updated : m))
          );
        }
      } else {
        setMessages((prev) => {
          const next = prev.map((m) => {
            if (m.id !== msgId) return m;
            const already = m.likes.some((w) => w.toLowerCase() === wallet.toLowerCase());
            return {
              ...m,
              likes: already
                ? m.likes.filter((w) => w.toLowerCase() !== wallet.toLowerCase())
                : [...m.likes, wallet],
            };
          });
          saveMessages(next, collection.slug);
          return next;
        });
      }
    },
    [wallet, addToast, collection.slug, runAuthed]
  );

  const handleKeyDown = (e) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      handleSend();
    }
  };

  const charsLeft = MAX_CHARS - text.length;
  const overLimit = charsLeft < 0;
  const canSend = text.trim().length > 0 && !overLimit && !!wallet;

  return (
    <div style={styles.container}>
      {/* Header */}
      <div style={styles.header}>
        <span style={{ display: "inline-flex", alignItems: "center", gap: 10 }}>
          {isTokenMode ? `# ${collection.name} ${tokenId}` : `${collection.name} Chat`}
          {!isTokenMode && (
            <span style={{ display: "inline-flex", gap: 4 }}>
              {["room", "dms"].map((v) => (
                <button
                  key={v}
                  onClick={() => (chatView === v ? setChatView(v) : fxMorph(() => setChatView(v)))}
                  style={{
                    fontFamily: "var(--mono)", fontSize: 11, letterSpacing: "0.06em",
                    padding: "3px 10px", borderRadius: 4, cursor: "pointer",
                    background: chatView === v ? "rgba(255,255,255,0.054)" : "transparent",
                    border: `1px solid ${chatView === v ? "rgba(255,255,255,0.1)" : "var(--border)"}`,
                    color: chatView === v ? "var(--naka-blue)" : "var(--text-dim)",
                  }}
                >
                  {v === "room" ? "ROOM" : "DMs"}
                </button>
              ))}
            </span>
          )}
        </span>
        <span style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
          {CHAT_ENABLED && onlineCount > 0 && (
            <span
              style={{ fontFamily: "var(--mono)", fontSize: 11, color: "var(--green)", letterSpacing: "0.04em" }}
              title="Wallets and viewers in this room right now"
            >
              {"●"} {onlineCount} online
            </span>
          )}
          <span
            style={styles.modeIndicator(CHAT_ENABLED)}
            title={CHAT_ENABLED
              ? "Connected to the shared community chat"
              : "Chat backend not configured — messages are saved only in this browser and other users can't see them"}
          >
            {CHAT_ENABLED ? "Live" : "Local mode"}
          </span>
        </span>
      </div>

      {/* DM view replaces the room below the shared header */}
      {!isTokenMode && chatView === "dms" ? (
        <div style={{ padding: "12px 2px" }}>
          <DirectMessages wallet={wallet} addToast={addToast} onOpenTrades={onOpenTrades} embedded />
        </div>
      ) : (
      <>
      {/* Filter tabs (general feed only) */}
      {!isTokenMode && (
        <div style={styles.filterRow}>
          {FEED_TABS.map((tab) => (
            <button
              key={tab}
              style={styles.filterTab(feedFilter === tab)}
              onClick={() => (feedFilter === tab ? setFeedFilter(tab) : fxMorph(() => setFeedFilter(tab)))}
            >
              {tab}
            </button>
          ))}
        </div>
      )}

      {/* Message list */}
      <div ref={listRef} style={styles.messageList}>
        {visibleMessages.length === 0 ? (
          loadFailed ? (
            <div className="empty-state" style={{ borderRadius: 6, background: "var(--surface-glass)", border: "1px solid var(--border)" }}>
              <div className="empty-state-icon">{"\uD83D\uDCE1"}</div>
              <div className="empty-state-title">Chat Unreachable</div>
              <div className="empty-state-text">
                Couldn't load messages right now. The history is still there. Try again in a moment.
              </div>
            </div>
          ) : (
          <div className="empty-state" style={{ borderRadius: 6, background: "var(--surface-glass)", border: "1px solid var(--border)" }}>
            <div className="empty-state-icon">{isTokenMode ? "\uD83D\uDCAC" : "\uD83D\uDDE8\uFE0F"}</div>
            <div className="empty-state-title">
              {isTokenMode
                ? "No Comments Yet"
                : feedFilter !== "All"
                ? `No ${feedFilter} Posts`
                : `Welcome to ${collection.name} Chat`}
            </div>
            <div className="empty-state-text">
              {isTokenMode
                ? "Be the first to leave a comment on this NFT."
                : feedFilter !== "All"
                ? `No ${feedFilter.toLowerCase()} posts have been shared yet.`
                : `Be the first to start a conversation in the ${collection.name} community.`}
            </div>
          </div>
          )
        ) : (
          <>
            {hiddenCount > 0 && (
              <div style={{
                textAlign: "center", fontFamily: "var(--mono)", fontSize: 11,
                color: "var(--text-muted)", padding: "4px 0 8px",
              }}>
                Showing the latest {MAX_RENDERED_MESSAGES} messages
              </div>
            )}
            {renderedMessages.map((msg) => {
            const isOwn =
              wallet && msg.author.toLowerCase() === wallet.toLowerCase();
            const liked = wallet && msg.likes.some(l => l.toLowerCase() === wallet.toLowerCase());
            const tag = detectTag(msg.text);

            return (
              <div key={msg.id} className="fx-marketplace-a-msg" style={styles.bubble(isOwn)}>
                <div style={styles.authorRow}>
                  <span style={styles.authorName}>
                    {shortenAddress(msg.author)}
                  </span>
                  <span style={styles.timestamp}>
                    {formatTimeAgo(msg.timestamp)}
                  </span>
                  {tag && (
                    <span
                      style={{
                        ...styles.tag,
                        background: tagColors[tag].bg,
                        color: tagColors[tag].color,
                        border: `1px solid ${tagColors[tag].border}`,
                      }}
                    >
                      {tag}
                    </span>
                  )}
                  {!isTokenMode && msg.tokenId != null && (
                    <span style={styles.tokenBadge}>#{msg.tokenId}</span>
                  )}
                </div>
                <div style={styles.messageText}>{renderMessageText(msg.text, collection.metadataBase, collection.pixelated)}</div>
                <div style={{ ...styles.likeRow, gap: 6 }}>
                  <button
                    style={styles.likeBtn(liked)}
                    onClick={() => handleLike(msg.id)}
                    title={wallet ? (liked ? "Unlike" : "Like") : "Connect wallet to like"}
                    onMouseEnter={(e) => {
                      e.currentTarget.style.transform = "scale(1.2)";
                    }}
                    onMouseLeave={(e) => {
                      e.currentTarget.style.transform = "scale(1)";
                    }}
                  >
                    {liked ? "\u2764\ufe0f" : "\u2661"}
                  </button>
                  {msg.likes.length > 0 && (
                    <span style={styles.likeCount}>{msg.likes.length}</span>
                  )}
                  {/* Emoji reactions (atomic toggle_reaction RPC; local-mode fallback) */}
                  {Object.entries(msg.reactions || {}).map(([emoji, wallets]) => {
                    const mine = wallet && wallets.some((w) => w.toLowerCase() === wallet.toLowerCase());
                    return (
                      <button
                        key={emoji}
                        onClick={() => handleReaction(msg.id, emoji)}
                        title={mine ? "Remove your reaction" : "React"}
                        style={{
                          background: mine ? "rgba(255,255,255,0.054)" : "rgba(255,255,255,0.04)",
                          border: `1px solid ${mine ? "rgba(255,255,255,0.16)" : "var(--border)"}`,
                          borderRadius: 6, padding: "1px 7px", cursor: "pointer",
                          fontSize: 11, color: "var(--text)", fontFamily: "var(--mono)",
                        }}
                      >
                        {emoji} {wallets.length}
                      </button>
                    );
                  })}
                  <button
                    onClick={() => setPickerFor(pickerFor === msg.id ? null : msg.id)}
                    title="Add reaction"
                    style={{
                      background: "none", border: "none", cursor: "pointer",
                      fontSize: 12, color: "rgba(255,255,255,0.25)", padding: "2px 4px",
                    }}
                  >
                    {"☺+"}
                  </button>
                  {pickerFor === msg.id && (
                    <span style={{
                      display: "inline-flex", gap: 4, padding: "2px 6px", borderRadius: 6,
                      background: "rgba(0,0,0,0.5)", border: "1px solid var(--border)",
                    }}>
                      {REACTION_EMOJIS.map((e) => (
                        <button
                          key={e}
                          onClick={() => handleReaction(msg.id, e)}
                          style={{ background: "none", border: "none", cursor: "pointer", fontSize: 13, padding: 0 }}
                          aria-label={`React with ${e}`}
                        >
                          {e}
                        </button>
                      ))}
                    </span>
                  )}
                  {/* Mute author (local, reversible from the footer) */}
                  {!isOwn && (
                    <button
                      onClick={() => toggleMute(msg.author)}
                      title="Mute this wallet (only hides messages for you)"
                      style={{
                        background: "none", border: "none", cursor: "pointer",
                        fontSize: 11, color: "rgba(255,255,255,0.2)", padding: "2px 4px",
                      }}
                    >
                      {"🔇"}
                    </button>
                  )}
                  {/* Reply button */}
                  {wallet && (
                    <button
                      onClick={() => {
                        setText(`@${shortenAddress(msg.author)} `);
                        document.querySelector("textarea")?.focus();
                      }}
                      style={{
                        background: "none", border: "none", cursor: "pointer",
                        fontSize: 12, color: "rgba(255,255,255,0.25)", padding: "2px 4px",
                      }}
                      title="Reply"
                    >
                      {"\u21A9"}
                    </button>
                  )}
                </div>
              </div>
            );
          })}
          </>
        )}
      </div>

      {/* Muted-wallets footer — keeps muting reversible */}
      {muted.size > 0 && (
        <div style={{
          display: "flex", justifyContent: "center", gap: 8, alignItems: "center",
          padding: "4px 0", fontFamily: "var(--mono)", fontSize: 11, color: "var(--text-muted)",
        }}>
          {muted.size} wallet{muted.size !== 1 ? "s" : ""} muted
          <button
            onClick={() => {
              setMuted(new Set());
              try { localStorage.setItem("nakamigos_muted_wallets", "[]"); } catch { /* quota */ }
            }}
            style={{ background: "none", border: "none", cursor: "pointer", fontFamily: "var(--mono)", fontSize: 11, color: "var(--accent)", padding: 0 }}
          >
            unmute all
          </button>
        </div>
      )}

      {/* Input area */}
      <div style={styles.inputArea}>
        {wallet && holderTier ? (
          <>
            <textarea
              style={{
                ...styles.textarea,
                borderColor: overLimit
                  ? "var(--red)"
                  : document.activeElement === document.querySelector("textarea")
                  ? "rgba(198,244,50,0.4)"
                  : "rgba(255,255,255,0.068)",
              }}
              placeholder={
                isTokenMode
                  ? `Comment on this ${collection.name}... Reference NFTs with #1234`
                  : `Share with the ${collection.name} community... Use #alpha, #discussion, or @mention`
              }
              value={text}
              onChange={(e) => setText(e.target.value)}
              onKeyDown={handleKeyDown}
              maxLength={MAX_CHARS + 20}
            />
            <div style={styles.inputFooter}>
              <span style={styles.charCount(overLimit)}>
                {charsLeft} / {MAX_CHARS}
              </span>
              <button
                style={styles.sendBtn(!canSend)}
                disabled={!canSend}
                onClick={handleSend}
                onMouseEnter={(e) => {
                  if (canSend) e.currentTarget.style.opacity = "0.85";
                }}
                onMouseLeave={(e) => {
                  e.currentTarget.style.opacity = "1";
                }}
              >
                Send
              </button>
            </div>
          </>
        ) : wallet && !holderTier ? (
          <div style={{ ...styles.connectPrompt, display: "flex", alignItems: "center", justifyContent: "center", gap: 6 }}>
            <span style={{
              fontSize: 11, fontFamily: "var(--mono)", color: "var(--gold)",
              background: "rgba(255,255,255,0.07)", border: "1px solid rgba(255,255,255,0.16)",
              borderRadius: 3, padding: "2px 8px", letterSpacing: "0.06em",
            }}>HOLDER EXCLUSIVE</span>
            <span style={{ fontSize: 13 }}>Own a {collection.name} to post</span>
          </div>
        ) : (
          <div style={styles.connectPrompt}>
            <button style={styles.connectLink} onClick={onConnect}>
              Connect wallet
            </button>{" "}
            to join the conversation
          </div>
        )}
      </div>
      </>
      )}
    </div>
  );
}
