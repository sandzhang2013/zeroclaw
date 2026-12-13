import { useEffect, useLayoutEffect, useState, useRef } from 'react';
import { t } from '@/lib/i18n';
import { collapseChatBlankRuns } from '@/lib/chatDisplay';
import {
  elapsedThinkingSeconds,
  noteThinkingDisclosure,
  shouldFollowThinkingScroll,
  thinkingBodyVisible,
  thinkingBoxCapped,
} from '@/lib/thinkingScroll';
import { thinkingTranscriptClass } from '@/lib/steerTurn.logic';

function useThinkingSeconds(startedAt: number | undefined, frozen: number | undefined): number | undefined {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (frozen != null || startedAt == null) return;
    const id = window.setInterval(() => setNow(Date.now()), 250);
    return () => window.clearInterval(id);
  }, [startedAt, frozen]);
  if (frozen != null) return frozen;
  if (startedAt == null) return undefined;
  return elapsedThinkingSeconds(startedAt, now);
}

function ThinkingSummary({ live, seconds }: { live: boolean; seconds?: number }) {
  const duration = seconds == null
    ? null
    : t('agentchat.thinking_seconds').replace('{n}', String(seconds));
  return (
    <span className="inline-flex items-center gap-1.5 align-middle">
      <span className={live ? 'thinking-live-label' : undefined}>{t('agentchat.thinking')}</span>
      {duration && <span className="tabular-nums">{duration}</span>}
      {live && seconds == null && (
        <span className="thinking-live-dots" aria-hidden="true">
          <span className="bounce-dot" />
          <span className="bounce-dot" />
          <span className="bounce-dot" />
        </span>
      )}
    </span>
  );
}

export function ThinkingTranscript({
  text,
  live = false,
  startedAt,
  seconds,
}: {
  text: string;
  live?: boolean;
  open?: boolean;
  /** Wall clock of the first thinking frame. The live label counts up from here. */
  startedAt?: number;
  /** Frozen whole seconds for a finished turn. Ignored while `live` is set. */
  seconds?: number;
}) {
  // While the turn is live, ignore a frozen snapshot so the label keeps moving.
  const shownSeconds = useThinkingSeconds(live ? startedAt : undefined, live ? undefined : seconds);
  const shownText = collapseChatBlankRuns(text);
  const ref = useRef<HTMLPreElement>(null);
  const followRef = useRef(true);
  // This box played during a live turn, so it keeps its height cap after the
  // answer arrives. A transcript restored from history never sets this.
  const playedLive = useRef(live);
  if (live) playedLive.current = true;
  // The reasoning stays on screen. The button folds and opens it, including
  // while the answer is still streaming.
  const [openedByUser, setOpenedByUser] = useState(true);
  const showBody = thinkingBodyVisible({ openedByUser });
  const capped = thinkingBoxCapped({
    live,
    playedLive: playedLive.current,
    released: false,
  });

  useLayoutEffect(() => {
    if (live) followRef.current = true;
  }, [live]);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || !showBody || !followRef.current) return;
    el.scrollTop = el.scrollHeight;
  }, [shownText, showBody]);

  return (
    <div className="mb-2" data-thinking-transcript="">
      <button
        type="button"
        className="inline cursor-pointer select-none border-0 bg-transparent p-0 text-left text-xs text-pc-text-muted"
        aria-expanded={showBody}
        onClick={() => {
          setOpenedByUser((current) => noteThinkingDisclosure({
            live,
            trusted: true,
            nextOpen: !current,
            openedByUser: current,
          }));
        }}
      >
        <ThinkingSummary live={live} seconds={shownSeconds} />
      </button>
      {showBody ? (
        <pre
          ref={ref}
          data-thinking-body=""
          onScroll={() => {
            const el = ref.current;
            if (!el) return;
            followRef.current = shouldFollowThinkingScroll({
              scrollTop: el.scrollTop,
              clientHeight: el.clientHeight,
              scrollHeight: el.scrollHeight,
            });
          }}
          className={`text-xs mt-1 whitespace-pre-wrap break-words leading-relaxed p-2 rounded-[var(--radius-sm)] text-pc-text-muted bg-pc-code ${capped ? thinkingTranscriptClass(true) : ''}`}
        >
          {shownText}
        </pre>
      ) : null}
    </div>
  );
}
