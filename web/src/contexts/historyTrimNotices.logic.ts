/**
 * History-trim notice rendering, extracted from AgentContext so the web
 * rendering boundary is unit-testable without a React/browser harness.
 *
 * The token-rich notice depends only on `tokens_before`/`tokens_after` being
 * available. The configured budget is optional context — recovery trims toward
 * a provider-overflow target, never the configured limit, so the wording must
 * never present the configured budget as the trim target.
 */

import { formatHistoryTrimmedNotice } from '../lib/historyTrimNotice.ts';

const KNOWN_REASONS: Record<string, string> = {
  'context token budget exceeded': 'agent.history_trimmed_reason_budget',
  'context window overflow recovery': 'agent.history_trimmed_reason_recovery',
  'history message limit exceeded': 'agent.history_trimmed_reason_message_limit',
};

function localizedReason(reason: string, t: (key: string) => string): string {
  const key = KNOWN_REASONS[reason];
  if (!key) return reason;
  const translated = t(key);
  return translated === key ? reason : translated;
}

function formatTokenCount(value: number): string {
  return Math.trunc(value).toLocaleString('en-US');
}

export interface HistoryTrimmedNoticeMessage {
  dropped_turns?: number;
  reason?: string;
  dropped_messages?: number;
  kept_turns?: number;
  token_budget?: number;
  tokens_before?: number;
  tokens_after?: number;
  tokens_before_source?: string;
  tokens_after_source?: string;
  unsatisfiable_floor?: boolean;
}

export function buildHistoryTrimmedNotice(
  msg: HistoryTrimmedNoticeMessage,
  t: (key: string) => string,
): string {
  const reason = localizedReason(msg.reason || '', t) || t('agent.history_trimmed_unknown_reason');
  const dropped = String(msg.dropped_turns ?? msg.dropped_messages ?? 0);
  const kept = String(msg.kept_turns ?? 0);
  const hasTokens = msg.tokens_before != null && msg.tokens_after != null;
  // The unsatisfiable newest-turn/schema floor is flagged explicitly by the
  // runtime: the retained request cannot fit the configured budget even though
  // history MAY have been trimmed on the way to that floor. The flag — not
  // `dropped_messages === 0` — is the authoritative signal, so a floor reached
  // after real drops still renders truthfully.
  const atFloor =
    msg.unsatisfiable_floor === true && hasTokens && msg.token_budget != null;
  if (atFloor) {
    return t('agent.history_trimmed_floor')
      .replace('{reason}', reason)
      .replace('{after}', formatTokenCount(msg.tokens_after ?? 0))
      .replace('{budget}', formatTokenCount(msg.token_budget ?? 0));
  }
  if (!hasTokens) {
    return formatHistoryTrimmedNotice({ type: 'history_trimmed', ...msg, reason }, t);
  }
  let content = t(msg.dropped_turns !== undefined ? 'agent.history_trimmed_tokens_turns' : 'agent.history_trimmed_tokens')
    .replace('{reason}', reason)
    .replace('{before}', formatTokenCount(msg.tokens_before ?? 0))
    .replace('{after}', formatTokenCount(msg.tokens_after ?? 0))
    .replace('{dropped}', dropped)
    .replace('{kept}', kept)
    .replace('{dropped_unit}', t(msg.dropped_turns === 1 ? 'agent.history_trimmed_turn_singular' : 'agent.history_trimmed_turn_plural'))
    .replace('{kept_unit}', t(msg.kept_turns === 1 ? 'agent.history_trimmed_turn_singular' : 'agent.history_trimmed_turn_plural'));
  if (msg.token_budget != null) {
    content += t('agent.history_trimmed_tokens_budget_clause').replace(
      '{budget}',
      formatTokenCount(msg.token_budget),
    );
  }
  const sourceLabel = (source?: string) =>
    source === 'provider'
      ? t('agent.history_trimmed_tokens_source_provider')
      : source === 'estimate'
        ? t('agent.history_trimmed_tokens_source_estimate')
        : source === 'calibrated'
          ? t('agent.history_trimmed_tokens_source_calibrated')
          : undefined;
  const beforeLabel = sourceLabel(msg.tokens_before_source);
  const afterLabel = sourceLabel(msg.tokens_after_source);
  if (beforeLabel && afterLabel && beforeLabel !== afterLabel) {
    content +=
      ' ' +
      t('agent.history_trimmed_tokens_sources')
        .replace('{before}', beforeLabel)
        .replace('{after}', afterLabel);
  }
  return content;
}
