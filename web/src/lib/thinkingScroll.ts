/** Keep the live transcript open until the answer has visible text.
 *  A whitespace-only chunk would otherwise snap the panel shut and look frozen. */
export function thinkingPanelOpen(streamedAnswer: string): boolean {
  return streamedAnswer.trim().length === 0;
}

/** Keep a bubble the same height when its thinking body folds.
 *  Dropping that box shrinks the transcript and the browser clamps the
 *  scroll position, so every earlier bubble jumps. The answer fills the
 *  reserved space; a short finished answer then lets the gap close. */
export function holdBubbleHeight(input: {
  holding: boolean;
  release: boolean;
  naturalHeight: number;
  reservedHeight: number;
}): { minHeight: number; reservedHeight: number } {
  if (input.holding) {
    return { minHeight: 0, reservedHeight: Math.max(0, input.naturalHeight) };
  }
  const reserved = input.reservedHeight;
  if (input.release || reserved <= 0 || input.naturalHeight >= reserved) {
    return { minHeight: 0, reservedHeight: 0 };
  }
  return { minHeight: reserved, reservedHeight: reserved };
}

/** The reader keeps the reasoning on screen until they fold it.
 *  Starting the answer must not hide it. */
export function thinkingBodyVisible(input: {
  openedByUser: boolean;
}): boolean {
  return input.openedByUser;
}

/** A box that played live stays height-capped after the turn, so the full
 *  reasoning does not jump into the thread. A transcript that mounted already
 *  finished is not capped. */
export function thinkingBoxCapped(input: {
  live: boolean;
  playedLive: boolean;
  released: boolean;
}): boolean {
  if (input.released) return false;
  return input.live || input.playedLive;
}

/** A disclosure event changes the transcript only when the reader clicked it.
 *  That includes a live turn: folding used to ignore the click, so the label
 *  looked dead once the answer had started. A queued `toggle` is not a click. */
export function noteThinkingDisclosure(input: {
  live: boolean;
  trusted: boolean;
  nextOpen: boolean;
  openedByUser: boolean;
}): boolean {
  if (!input.trusted) return input.openedByUser;
  return input.nextOpen;
}

/** Whole seconds a thinking stream has been open. At least 1 once it has started. */
export function elapsedThinkingSeconds(startedAtMs: number, endedAtMs: number): number {
  const span = Math.max(0, endedAtMs - startedAtMs);
  return Math.max(1, Math.ceil(span / 1000));
}

export interface ThinkingClock {
  startedAt: number | null;
  /** Frozen whole seconds. Absent while the clock is still running. */
  seconds?: number;
}

export const idleThinkingClock: ThinkingClock = { startedAt: null };

/** First thinking frame starts the clock. Later frames leave it alone. */
export function startThinkingClock(clock: ThinkingClock, now: number): ThinkingClock {
  if (clock.startedAt != null) return clock;
  return { startedAt: now };
}

/** Stop when the turn ends. Intermediate answer text must not call this:
 *  a tool round often emits a chunk and then keeps thinking. */
export function freezeThinkingClock(clock: ThinkingClock, now: number): ThinkingClock {
  if (clock.startedAt == null || clock.seconds != null) return clock;
  return {
    startedAt: clock.startedAt,
    seconds: elapsedThinkingSeconds(clock.startedAt, now),
  };
}

export type ThinkingClockEvent = 'thinking' | 'chunk' | 'chunk_reset' | 'stop';

/** Keep counting through answer chunks and later thinking. Freeze only on `stop`. */
export function advanceThinkingClock(
  clock: ThinkingClock,
  event: ThinkingClockEvent,
  now: number,
): ThinkingClock {
  if (event === 'thinking') return startThinkingClock(clock, now);
  if (event === 'stop') return freezeThinkingClock(clock, now);
  return clock;
}

/** Pin to the newest thinking line unless the reader scrolled up. */
export function shouldFollowThinkingScroll(input: {
  scrollTop: number;
  clientHeight: number;
  scrollHeight: number;
  thresholdPx?: number;
}): boolean {
  const threshold = input.thresholdPx ?? 24;
  return input.scrollHeight - input.scrollTop - input.clientHeight <= threshold;
}
