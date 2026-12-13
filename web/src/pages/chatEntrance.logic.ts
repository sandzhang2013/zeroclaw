/** Messages already on screen when a transcript finishes loading do not play
 *  an entrance. Replaying a slide fades the whole thread out and back in. */

export interface EntranceMemory {
  readySession: string | null;
  rested: ReadonlySet<string>;
}

export const emptyEntrance: EntranceMemory = { readySession: null, rested: new Set() };

/** Snapshot the ids present at the moment this session becomes hydrated.
 *  A later message is absent from that snapshot, so only that message enters. */
export function noteRestedMessages(
  memory: EntranceMemory,
  hydrated: boolean,
  sessionId: string,
  messages: readonly { id: string }[],
): EntranceMemory {
  if (!hydrated) {
    if (memory.readySession === null && memory.rested.size === 0) return memory;
    return emptyEntrance;
  }
  if (memory.readySession === sessionId) return memory;
  return {
    readySession: sessionId,
    rested: new Set(messages.map((row) => row.id)),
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
