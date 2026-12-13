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

test('a hydration gap keeps the bubbles on screen still', () => {
  const loaded = noteRestedMessages(emptyEntrance, true, 'session-a', [{ id: 'old' }]);
  const paused = noteRestedMessages(loaded, false, 'session-a', [{ id: 'old' }]);
  assert.equal(bubbleRests(paused.rested, ['old'], false), true);
  assert.equal(noteRestedMessages(paused, false, 'session-a', [{ id: 'old' }]), paused);
  const reloaded = noteRestedMessages(paused, true, 'session-a', [{ id: 'fresh' }]);
  assert.equal(bubbleRests(reloaded.rested, ['fresh'], false), true);
  assert.equal(bubbleRests(reloaded.rested, ['old'], false), false);
  const other = noteRestedMessages(paused, true, 'session-b', [{ id: 'b1' }]);
  assert.equal(bubbleRests(other.rested, ['b1'], false), true);
  assert.equal(bubbleRests(other.rested, ['old'], false), false);
});

test('an empty hydrated session still animates the first message sent afterwards', () => {
  const ready = noteRestedMessages(emptyEntrance, true, 'session-a', []);
  assert.equal(ready.readySession, 'session-a');
  assert.equal(bubbleRests(ready.rested, ['u1'], false), false);
});
