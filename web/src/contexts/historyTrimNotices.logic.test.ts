import assert from 'node:assert/strict';
import test from 'node:test';

import {
  buildHistoryTrimmedNotice,
  type HistoryTrimmedNoticeMessage,
} from './historyTrimNotices.logic.ts';

// English strings mirrored from `@/lib/i18n` so the branch logic is tested
// without a browser/React harness.
const en: Record<string, string> = {
  'agent.history_trimmed':
    'Dropped {dropped} earlier messages and kept the latest {kept} turns. {reason}.',
  'agent.history_trimmed_turns': 'Dropped {dropped} earlier {dropped_unit} and kept the latest {kept} {kept_unit}. {reason}.',
  'agent.history_trimmed_turn_singular': 'turn',
  'agent.history_trimmed_turn_plural': 'turns',
  'agent.history_trimmed_tokens_turns': 'Dropped {dropped} earlier {dropped_unit} and kept the latest {kept} {kept_unit} (about {before} → {after} tokens). {reason}.',
  'agent.history_trimmed_tokens':
    'Dropped {dropped} earlier messages and kept the latest {kept} turns (about {before} → {after} tokens). {reason}.',
  'agent.history_trimmed_floor':
    'The latest turn still needs about {after} tokens, above the budget of {budget}, so it cannot be shortened further. {reason}.',
  'agent.history_trimmed_tokens_budget_clause': ' Budget {budget}.',
  'agent.history_trimmed_tokens_source_provider': 'provider-reported',
  'agent.history_trimmed_tokens_source_estimate': 'estimated',
  'agent.history_trimmed_tokens_source_calibrated': 'provider plus estimate',
  'agent.history_trimmed_tokens_sources': 'Counts: {before} before, {after} after.',
  'agent.history_trimmed_unknown_reason': 'history limit exceeded',
  'agent.history_trimmed_reason_budget': 'Over the context budget',
  'agent.history_trimmed_reason_recovery': 'Recovered after the context window overflowed',
  'agent.history_trimmed_reason_message_limit': 'Over the message limit',
};
const t = (key: string) => en[key] ?? key;

test('combined turn and token accounting preserves units, sources and floor precedence', () => {
  const event: HistoryTrimmedNoticeMessage = {
    dropped_messages: 12, dropped_turns: 1, kept_turns: 2,
    reason: 'context token budget exceeded', token_budget: 10000,
    tokens_before: 20000, tokens_after: 6000,
    tokens_before_source: 'provider', tokens_after_source: 'calibrated',
  };
  const text = buildHistoryTrimmedNotice(event, t);
  assert.match(text, /20,000 → 6,000 tokens/);
  assert.match(text, /Dropped 1 earlier turn and kept the latest 2 turns/);
  assert.ok(text.includes('Counts: provider-reported before, provider plus estimate after.'));
  assert.ok(!text.includes('12 messages'));
  const zero = buildHistoryTrimmedNotice({ ...event, dropped_turns: 0 }, t);
  assert.match(zero, /Dropped 0 earlier turns/);
  const floor = buildHistoryTrimmedNotice({ ...event, tokens_after: 12000, unsatisfiable_floor: true }, t);
  assert.match(floor, /cannot be shortened further/);
  assert.ok(!floor.includes('Dropped'));
});

test('recovery below a large configured budget renders counts with the recovery phrase, not the budget as target', () => {
  const text = buildHistoryTrimmedNotice(
    {
      reason: 'context window overflow recovery',
      dropped_messages: 4,
      kept_turns: 2,
      token_budget: 500000,
      tokens_before: 612000,
      tokens_after: 117000,
    } satisfies HistoryTrimmedNoticeMessage,
    t,
  );
  assert.match(text, /612,000/);
  assert.match(text, /117,000/);
  assert.match(text, /Recovered after the context window overflowed/);
  assert.match(text, /Budget 500,000/);
  assert.ok(!/against a \d+/.test(text), 'must not present the configured limit as the trim target');
});

test('recovery with enforcement disabled still renders valid counts without a budget clause', () => {
  const text = buildHistoryTrimmedNotice(
    {
      reason: 'context window overflow recovery',
      dropped_messages: 4,
      kept_turns: 2,
      token_budget: undefined,
      tokens_before: 612000,
      tokens_after: 117000,
    } satisfies HistoryTrimmedNoticeMessage,
    t,
  );
  assert.match(text, /612,000/);
  assert.match(text, /117,000/);
  assert.match(text, /Recovered after the context window overflowed/);
  assert.ok(!text.includes('Budget'), 'no configured budget means no budget clause');
});

test('configured-budget trim keeps the neutral budget clause and shows the reason', () => {
  const text = buildHistoryTrimmedNotice(
    {
      reason: 'context token budget exceeded',
      dropped_messages: 12,
      kept_turns: 33,
      token_budget: 100000,
      tokens_before: 612000,
      tokens_after: 117000,
    } satisfies HistoryTrimmedNoticeMessage,
    t,
  );
  assert.match(text, /Over the context budget/);
  assert.match(text, /Budget 100,000/);
  assert.ok(!/against a \d+/.test(text));
});

test('message-limit trim without token accounting keeps the count-only fallback', () => {
  const text = buildHistoryTrimmedNotice(
    {
      reason: 'history message limit exceeded',
      dropped_messages: 12,
      kept_turns: 3,
    } satisfies HistoryTrimmedNoticeMessage,
    t,
  );
  assert.match(text, /Over the message limit/);
  assert.match(text, /Dropped 12 earlier messages/);
  assert.match(text, /kept the latest 3 turns/);
});

test('untrimmable newest-turn floor renders a distinct notice that does not claim history was trimmed', () => {
  const text = buildHistoryTrimmedNotice(
    {
      reason: 'context token budget exceeded',
      dropped_messages: 0,
      kept_turns: 1,
      token_budget: 100000,
      tokens_before: 612000,
      tokens_after: 117000,
      unsatisfiable_floor: true,
    } satisfies HistoryTrimmedNoticeMessage,
    t,
  );
  assert.match(text, /cannot be shortened further/);
  assert.match(text, /117,000/);
  assert.match(text, /budget of 100,000/);
  assert.ok(!text.includes('Dropped'), 'the floor must not claim history changed');
  assert.ok(!text.includes('messages'), 'the floor must not claim a trim happened');
});

test('floor reached after real drops reports the unsatisfiable outcome, not a successful trim', () => {
  const text = buildHistoryTrimmedNotice(
    {
      reason: 'context token budget exceeded',
      dropped_messages: 2,
      kept_turns: 1,
      token_budget: 100000,
      tokens_before: 612000,
      tokens_after: 117000,
      unsatisfiable_floor: true,
    } satisfies HistoryTrimmedNoticeMessage,
    t,
  );
  assert.match(text, /cannot be shortened further/);
  assert.ok(!text.includes('Dropped'));
});

test('ordinary trim with dropped messages keeps the trimmed wording even when slightly over budget', () => {
  const text = buildHistoryTrimmedNotice(
    {
      reason: 'context token budget exceeded',
      dropped_messages: 1,
      kept_turns: 1,
      token_budget: 100000,
      tokens_before: 612000,
      tokens_after: 117000,
    } satisfies HistoryTrimmedNoticeMessage,
    t,
  );
  assert.match(text, /Dropped 1 earlier messages/);
  assert.ok(!text.includes('cannot be shortened'));
});

test('the same count source is not repeated on the notice', () => {
  const text = buildHistoryTrimmedNotice(
    {
      dropped_turns: 2,
      kept_turns: 1,
      reason: 'context token budget exceeded',
      token_budget: 32000,
      tokens_before: 40233,
      tokens_after: 31409,
      tokens_before_source: 'calibrated',
      tokens_after_source: 'calibrated',
    } satisfies HistoryTrimmedNoticeMessage,
    t,
  );
  assert.equal(text.includes('Counts:'), false);
  assert.match(text, /Dropped 2 earlier turns and kept the latest 1 turn/);
  assert.match(text, /40,233 → 31,409/);
  assert.match(text, /Over the context budget/);
  assert.match(text, /Budget 32,000/);
});
