import assert from 'node:assert/strict';
import test from 'node:test';

import { bubbleRests, emptyEntrance, noteRestedMessages } from './chatEntrance.logic.ts';

test('a hydrated transcript does not replay an entrance', () => {
  const loaded = noteRestedMessages(
    emptyEntrance,
    true,
    'session-a',
    [{ id: 'u1' }, { id: 'a1' }],
  );
  assert.equal(bubbleRests(loaded.rested, ['u1'], false), true);
  assert.equal(bubbleRests(loaded.rested, ['a1'], false), true);
  assert.equal(bubbleRests(loaded.rested, ['u2'], false), false);
  assert.equal(bubbleRests(loaded.rested, ['live-1'], true), true);
  const again = noteRestedMessages(loaded, true, 'session-a', [{ id: 'u1' }, { id: 'a1' }, { id: 'u2' }]);
  assert.equal(again, loaded, 'later messages stay out of the snapshot');
  assert.equal(bubbleRests(again.rested, ['u2'], false), false);
});

test('leaving hydration lets the next load rest its own transcript', () => {
  const loaded = noteRestedMessages(emptyEntrance, true, 'session-a', [{ id: 'old' }]);
  const cleared = noteRestedMessages(loaded, false, 'session-a', [{ id: 'old' }]);
  assert.equal(cleared.readySession, null);
  assert.equal(cleared.rested.size, 0);
  assert.equal(noteRestedMessages(cleared, false, 'session-b', []), cleared);
  const next = noteRestedMessages(cleared, true, 'session-b', [{ id: 'fresh' }]);
  assert.equal(bubbleRests(next.rested, ['fresh'], false), true);
  assert.equal(bubbleRests(next.rested, ['old'], false), false);
});

test('an empty hydrated session still animates the first message sent afterwards', () => {
  const ready = noteRestedMessages(emptyEntrance, true, 'session-a', []);
  assert.equal(ready.readySession, 'session-a');
  assert.equal(bubbleRests(ready.rested, ['u1'], false), false);
});
