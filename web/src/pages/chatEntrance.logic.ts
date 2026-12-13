/** Messages already on screen when a transcript finishes loading do not play
 *  an entrance. Replaying a slide fades the whole thread out and back in. */

export interface EntranceMemory {
  readySession: string | null;
  rested: ReadonlySet<string>;
  /** The previous call saw a hydrated transcript. */
  live: boolean;
}

export const emptyEntrance: EntranceMemory = { readySession: null, rested: new Set(), live: false };

/** Snapshot the ids present whenever a transcript becomes hydrated.
 *  A later message is absent from that snapshot, so only that message enters.
 *  Dropping hydration keeps the snapshot: a reload clears the flag before the
 *  fetch returns, and the bubbles still on screen must not fade out. */
export function noteRestedMessages(
  memory: EntranceMemory,
  hydrated: boolean,
  sessionId: string,
  messages: readonly { id: string }[],
): EntranceMemory {
  if (!hydrated) {
    if (!memory.live) return memory;
    return { readySession: memory.readySession, rested: memory.rested, live: false };
  }
  if (memory.live && memory.readySession === sessionId) return memory;
  return {
    readySession: sessionId,
    rested: new Set(messages.map((row) => row.id)),
    live: true,
  };
}

/** History and the bubble that was already streaming stay put. */
export function bubbleRests(
  rested: ReadonlySet<string>,
  ids: readonly string[],
  pinnedOrLive: boolean,
): boolean {
  return pinnedOrLive || (ids.length > 0 && ids.every((id) => rested.has(id)));
}
