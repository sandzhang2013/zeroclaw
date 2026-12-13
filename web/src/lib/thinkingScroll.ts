/** Keep the live transcript open until the answer has visible text.
 *  A whitespace-only chunk would otherwise snap the panel shut and look frozen. */
export function thinkingPanelOpen(streamedAnswer: string): boolean {
  return streamedAnswer.trim().length === 0;
}

/** The live caller owns the body. After the turn, only our own button click
 *  reveals it. The browser's `<details>` toggle is not a source of truth. */
export function thinkingBodyVisible(input: {
  live: boolean;
  panelOpen: boolean;
  openedByUser: boolean;
}): boolean {
  return input.live ? input.panelOpen : input.openedByUser;
}

/** A disclosure event changes the finished transcript only when the reader
 *  clicked it. Live turns ignore the event, and so does a queued `toggle`
 *  that arrives after the turn with `trusted: false`. Honoring that event
 *  used to leave the body mounted, and dropping the live height cap then
 *  spilled the whole reasoning into the thread. */
export function noteThinkingDisclosure(input: {
  live: boolean;
  trusted: boolean;
  nextOpen: boolean;
  openedByUser: boolean;
}): boolean {
  if (input.live || !input.trusted) return input.openedByUser;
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
